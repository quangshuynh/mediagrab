// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DetectorMessageInput } from '../core/messages';
import { ext } from '../platform/browser';
import { startDetector } from './detector';

/**
 * The detector's side of the agreement with the background: it watches a page
 * only while MediaGrab says it may.
 */

type Message = DetectorMessageInput;
type Listener = (message: unknown, sender: { id?: string }) => void;

let sent: Message[] = [];
let answer: (message: Message) => { active: boolean } | undefined;
let listeners: Listener[] = [];

const types = () => sent.map((message) => message.type.replace('detector/', ''));
const reportedUrls = () =>
  sent.flatMap((message) =>
    message.type === 'detector/report' ? message.items.map((item) => item.url) : [],
  );

function addVideo(url: string): void {
  const video = document.createElement('video');
  video.src = url;
  document.body.append(video);
}

/** Lets debounced scans and reports run. */
const settle = () => vi.advanceTimersByTimeAsync(3000);

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  listeners = [];
  answer = () => ({ active: true });
  document.body.innerHTML = '';
  vi.spyOn(ext.runtime, 'sendMessage').mockImplementation(((message: Message) => {
    sent.push(structuredClone(message));
    return Promise.resolve(answer(message));
  }) as never);
  vi.spyOn(ext.runtime.onMessage, 'addListener').mockImplementation(((listener: Listener) => {
    listeners.push(listener);
  }) as never);
  vi.spyOn(ext.runtime.onMessage, 'removeListener').mockImplementation(((listener: Listener) => {
    listeners = listeners.filter((known) => known !== listener);
  }) as never);
});

afterEach(() => {
  const scope = globalThis as { __mediagrabDetector?: { stop(): void } };
  scope.__mediagrabDetector?.stop();
  vi.useRealTimers();
});

describe('detector', () => {
  it('reports the media of a page it may watch, including media added later', async () => {
    addVideo('https://cdn.test/first.mp4');
    startDetector();
    await settle();
    addVideo('https://cdn.test/second.mp4');
    await settle();
    expect(reportedUrls()).toEqual(['https://cdn.test/first.mp4', 'https://cdn.test/second.mp4']);
  });

  it('tells the size of an image once it has loaded, whatever it turns out to be', async () => {
    const image = document.createElement('img');
    image.src = 'https://stats.test/visit?id=7';
    Object.defineProperty(image, 'complete', { value: false, configurable: true });
    document.body.append(image);
    startDetector();
    await settle();
    Object.defineProperties(image, {
      complete: { value: true },
      naturalWidth: { value: 1 },
      naturalHeight: { value: 1 },
    });
    image.dispatchEvent(new Event('load'));
    await settle();
    const sizes = sent.flatMap((message) =>
      message.type === 'detector/report'
        ? message.items.map((item) => [item.width, item.height])
        : [],
    );
    expect(sizes).toEqual([
      [null, null],
      [1, 1],
    ]);
  });

  it('stops watching as soon as MediaGrab may no longer read the page', async () => {
    startDetector();
    await settle();
    answer = () => ({ active: false });
    addVideo('https://cdn.test/refused.mp4');
    await settle();
    // The report is refused, asking again is refused as well: it has stopped.
    expect(types().slice(-2)).toEqual(['report', 'hello']);
    const messages = sent.length;
    addVideo('https://cdn.test/unseen.mp4');
    await settle();
    expect(sent).toHaveLength(messages);
  });

  it('stops when MediaGrab tells it to', async () => {
    startDetector();
    await settle();
    expect(listeners).toHaveLength(1);
    for (const listener of [...listeners]) listener({ type: 'something/else' }, {});
    addVideo('https://cdn.test/before.mp4');
    await settle();
    for (const listener of [...listeners]) listener({ type: 'detector/stop' }, {});
    const messages = sent.length;
    addVideo('https://cdn.test/unseen.mp4');
    await settle();
    expect(reportedUrls()).toEqual(['https://cdn.test/before.mp4']);
    expect(sent).toHaveLength(messages);
    expect(listeners).toHaveLength(0);
  });

  it('introduces itself again after the list was cleared, and loses nothing', async () => {
    startDetector();
    await settle();
    let known = false;
    answer = (message) => {
      if (message.type === 'detector/hello') known = true;
      return { active: known };
    };
    sent = [];
    addVideo('https://cdn.test/new.mp4');
    await settle();
    expect(types()).toEqual(['report', 'hello', 'report']);
    expect(reportedUrls()).toEqual(['https://cdn.test/new.mp4', 'https://cdn.test/new.mp4']);
  });

  it('finds requests again that were made earlier when the user rescans', async () => {
    startDetector();
    await settle();
    const request = (name: string, startTime: number) =>
      ({ name, startTime, initiatorType: 'xmlhttprequest' }) as PerformanceResourceTiming;
    // A single-page app moved on to the next lesson in the meantime.
    const firstLesson = performance.now();
    window.history.pushState({}, '', '/lesson-2');
    window.dispatchEvent(new Event('popstate'));
    await settle();
    sent = [];
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
      request('https://cdn.test/lesson-1/master.m3u8', firstLesson - 1),
      request('https://cdn.test/lesson-2/master.m3u8', performance.now()),
    ]);
    // What the popup does: mark the scan as asked for, then run the detector's file again.
    (globalThis as { __mediagrabManualScan?: number }).__mediagrabManualScan = Date.now();
    startDetector();
    await settle();
    expect(sent.find((message) => message.type === 'detector/hello')).toMatchObject({
      manual: true,
    });
    expect(reportedUrls()).toEqual(['https://cdn.test/lesson-2/master.m3u8']);
  });

  it('tells the title of a page that sets it after its address, and its players with it', async () => {
    document.title = 'First video';
    const player = document.createElement('video');
    player.src = 'blob:https://site.test/1';
    document.body.append(player);
    addVideo('https://cdn.test/clip.mp4');
    startDetector();
    await settle();
    window.history.pushState({}, '', '/second-video');
    window.dispatchEvent(new Event('popstate'));
    await settle();
    sent = [];
    document.title = 'Second video';
    await settle();
    expect(types()).toEqual(['hello', 'report']);
    expect(sent.map((message) => message.pageTitle)).toEqual(['Second video', 'Second video']);
    // The names of files do not depend on the page's title.
    expect(reportedUrls()).toEqual(['blob:https://site.test/1']);
  });

  it('does not follow a title that never rests', async () => {
    startDetector();
    await settle();
    sent = [];
    for (let second = 0; second < 60; second++) {
      document.title = `00:${second} left`;
      await settle();
    }
    expect(sent.length).toBeLessThanOrEqual(10);
    // The next page of a single-page app is followed again.
    window.history.pushState({}, '', '/next');
    window.dispatchEvent(new Event('popstate'));
    await settle();
    sent = [];
    document.title = 'Next page';
    await settle();
    expect(sent.map((message) => message.pageTitle)).toEqual(['Next page']);
  });

  it('leaves a page alone until the user sees it', async () => {
    addVideo('https://cdn.test/first.mp4');
    const page = document as Document & { prerendering?: boolean };
    page.prerendering = true;
    startDetector();
    await settle();
    expect(sent).toEqual([]);
    page.prerendering = false;
    document.dispatchEvent(new Event('prerenderingchange'));
    await settle();
    expect(reportedUrls()).toEqual(['https://cdn.test/first.mp4']);
    delete page.prerendering;
  });
});
