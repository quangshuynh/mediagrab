// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DetectorAnswer } from '../core/detector-protocol';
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
let answer: (message: Message) => DetectorAnswer | Promise<DetectorAnswer | undefined> | undefined;
let listeners: Listener[] = [];

const types = () => sent.map((message) => message.type.replace('detector/', ''));
const titles = () =>
  sent.flatMap((message) => (message.type === 'detector/left' ? [] : [message.pageTitle]));
const reportedUrls = () =>
  sent.flatMap((message) =>
    message.type === 'detector/report' ? message.items.map((item) => item.url) : [],
  );

function addVideo(url: string): void {
  const video = document.createElement('video');
  video.src = url;
  document.body.append(video);
}

/** Stands in for the browser's own notes about a page: its requests, and changes of route. */
let noted: Record<string, PerformanceEntry[]> = {};
let observers: Array<{ type: string; deliver: (entries: PerformanceEntry[]) => void }> = [];
class BrowserNotes {
  static readonly supportedEntryTypes = ['resource', 'soft-navigation'];

  constructor(private readonly callback: (list: { getEntries(): PerformanceEntry[] }) => void) {}

  observe({ type }: { type: string }): void {
    const deliver = (entries: PerformanceEntry[]) => this.callback({ getEntries: () => entries });
    observers.push({ type, deliver });
    const earlier = noted[type] ?? [];
    if (earlier.length > 0) setTimeout(() => deliver(earlier), 0);
  }

  disconnect(): void {}
}

const requestEntry = (
  name: string,
  startTime = performance.now(),
  initiatorType = 'fetch',
  responseEnd = startTime,
) => ({ name, startTime, initiatorType, responseEnd }) as PerformanceResourceTiming;

/** A script of the page loads something, or the element that is named. */
function request(
  url: string,
  startTime?: number,
  initiatorType?: string,
  responseEnd?: number,
): void {
  const entry = requestEntry(url, startTime, initiatorType, responseEnd);
  for (const { type, deliver } of observers) if (type === 'resource') deliver([entry]);
}

/** Adds a player that streams through Media Source, the way players do. */
function addPlayer(blob: string, title: string): HTMLVideoElement {
  const video = document.createElement('video');
  video.controls = true;
  video.title = title;
  document.body.append(video);
  stream(video, blob);
  return video;
}

function stream(video: HTMLVideoElement, blob: string): void {
  video.src = `blob:https://site.test/${blob}`;
  video.dispatchEvent(Object.assign(new Event('loadstart'), {}));
}

function changeRoute(path: string): void {
  window.history.pushState({}, '', path);
  window.dispatchEvent(new Event('popstate'));
}

type Item = Extract<Message, { type: 'detector/report' }>['items'][number];
const nameOf = (item: Item) => item.title ?? item.url.replace(/^.*\/|\?.*$/g, '');
/** What was reported, and what was said to be gone, by name. */
const reported = () =>
  sent.flatMap((message) => (message.type === 'detector/report' ? message.items : []));
const gone = () =>
  sent.flatMap((message) => (message.type === 'detector/report' ? (message.gone ?? []) : []));
const names = (items: Item[]) => [...new Set(items.map(nameOf))].sort();

/** Lets debounced scans and reports run. */
const settle = () => vi.advanceTimersByTimeAsync(3000);

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  listeners = [];
  noted = {};
  observers = [];
  vi.stubGlobal('PerformanceObserver', BrowserNotes);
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
  vi.unstubAllGlobals();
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

  it('reads the players of a page before its scripts can take them apart', async () => {
    document.body.innerHTML = `
      <img src="https://cdn.test/photo.jpg" width="300" height="300">
      <video controls>
        <source src="https://cdn.test/talk.webm">
        <track src="https://cdn.test/talk.vtt" srclang="en">
      </video>`;
    startDetector();
    // MediaGrab's answer arrives. The page is still busy, so there is no idle moment yet.
    await vi.advanceTimersByTimeAsync(0);
    document.querySelector('video')?.remove();
    await settle();
    expect(reportedUrls()).toEqual([
      'https://cdn.test/talk.webm',
      'https://cdn.test/talk.vtt',
      'https://cdn.test/photo.jpg',
    ]);
  });

  it('still notices videos and streams on a page that has loaded thousands of things', async () => {
    startDetector();
    for (let index = 0; index < 3200; index += 1) request(`https://cdn.test/piece-${index}.m4a`);
    await settle();
    document.body.innerHTML = Array.from(
      { length: 200 },
      (_, index) => `<img src="https://cdn.test/${index}.jpg" width="300" height="300">`,
    ).join('');
    await settle();
    addVideo('https://cdn.test/next.mp4');
    request('https://cdn.test/next/master.m3u8');
    await settle();
    const urls = reportedUrls();
    expect(urls.length).toBeLessThan(3100);
    expect(urls).toContain('https://cdn.test/next.mp4');
    expect(urls).toContain('https://cdn.test/next/master.m3u8');
  });

  it('finds what a page adds along with thousands of other things', async () => {
    document.body.innerHTML = '<img src="/logo.png"><main></main>';
    startDetector();
    await settle();
    sent = [];
    changeRoute('/long-list');
    await vi.advanceTimersByTimeAsync(50);
    const rows = Array.from({ length: 6000 }, () => document.createElement('p'));
    const photo = Object.assign(document.createElement('img'), { src: '/photo.png' });
    rows.at(-1)?.append(photo);
    rows.at(-2)?.append(Object.assign(document.createElement('video'), { src: '/clip.mp4' }));
    document.querySelector('main')?.append(...rows);
    await vi.advanceTimersByTimeAsync(50);
    // Loaded before the page was looked through.
    photo.dispatchEvent(new Event('load'));
    await settle();
    // The logo was there before the address changed, the others were not.
    const latest = Object.fromEntries(reported().map((item) => [nameOf(item), item.inherited]));
    expect(latest).toEqual({ 'clip.mp4': false, 'photo.png': false, 'logo.png': true });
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

  it('tells of a player once, also when the browser notes the request for its file', async () => {
    const url = 'https://cdn.test/talk.mp4';
    addVideo(url);
    startDetector();
    await settle();
    request(url);
    await settle();
    document.querySelector('video')?.dispatchEvent(new Event('loadedmetadata'));
    request(url);
    await settle();
    expect(reported().map(({ source }) => source)).toEqual(['video', 'resource']);
  });

  it('finds requests again that were made earlier when the user rescans', async () => {
    startDetector();
    await settle();
    // A single-page app moved on to the next lesson in the meantime.
    const firstLesson = performance.now();
    window.history.pushState({}, '', '/lesson-2');
    window.dispatchEvent(new Event('popstate'));
    await settle();
    sent = [];
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
      requestEntry('https://cdn.test/lesson-1/master.m3u8', firstLesson - 1),
      requestEntry('https://cdn.test/lesson-2/master.m3u8', performance.now()),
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
    expect(titles()).toEqual(['Second video', 'Second video']);
    // The names of files do not depend on the page's title.
    expect(reportedUrls()).toEqual(['blob:https://site.test/1']);
  });

  it('tells when a route began: with the click that led to it', async () => {
    startDetector();
    await settle();
    expect(sent[0]).toMatchObject({ type: 'detector/hello', routeStartedAt: null });
    sent = [];
    const clickedAt = Date.now();
    const click = new MouseEvent('click', { bubbles: true });
    Object.defineProperties(click, {
      isTrusted: { value: true },
      timeStamp: { value: performance.now() },
    });
    document.body.dispatchEvent(click);
    await vi.advanceTimersByTimeAsync(400);
    changeRoute('/lesson-2');
    await settle();
    // The video ends, and the page goes on by itself.
    const changedAt = Date.now();
    changeRoute('/lesson-3');
    const told = sent.filter((message) => message.type === 'detector/hello');
    expect(told.map((message) => message.routeStartedAt)).toEqual([clickedAt, changedAt]);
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
    expect(titles()).toEqual(['Next page']);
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

describe('a page that is left', () => {
  it('says so, and is watched again when the browser brings it back', async () => {
    addVideo('https://cdn.test/first.mp4');
    startDetector();
    await settle();
    sent = [];
    // Nobody is there any more to receive an answer.
    vi.mocked(ext.runtime.sendMessage).mockImplementationOnce(((message: Message) => {
      sent.push(message);
      return Promise.reject(new Error('The message port closed before a response was received.'));
    }) as never);
    window.dispatchEvent(new Event('pagehide'));
    await settle();
    expect(types()).toEqual(['left']);

    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    await settle();
    expect(types()).toEqual(['left', 'hello', 'report']);
    expect(reportedUrls()).toContain('https://cdn.test/first.mp4');
  });
});

describe('players and their streams', () => {
  const LESSON_1 = 'https://stream.test/b7Kq02mZxW9sLessonOne.m3u8?token=';
  const LESSON_2 = 'https://stream.test/d4Lp91cYtV5rLessonTwo.m3u8?token=';

  describe('while the page takes a moment to show the next lesson', () => {
    const QUALITY = 'https://manifest.test/v1/c7Qq/rendition.m3u8?signature=1';
    const isQuality = (item: Item) => item.url === QUALITY;
    beforeEach(async () => {
      changeRoute('/lesson-1');
      startDetector();
      await settle();
    });

    it.each([
      ['asks for after that', 200, 250],
      ['asked for before, and was told only then', -50, 150],
    ])('leaves out a quality that the player before %s', async (_, asked, answered) => {
      const video = addPlayer('1', 'Lesson 1');
      request(`${LESSON_1}1`);
      await settle();
      sent = [];
      changeRoute('/lesson-2');
      const changedAt = performance.now();
      await vi.advanceTimersByTimeAsync(answered);
      request(QUALITY, changedAt + asked, 'fetch', changedAt + answered);
      await vi.advanceTimersByTimeAsync(400);
      video.remove();
      addPlayer('2', 'Lesson 2');
      request(`${LESSON_2}2`);
      await settle();
      expect(reported().filter(isQuality)).toEqual([]);
      // The background has seen the request as well, but knows nothing of the players.
      expect(gone().filter(isQuality)).toHaveLength(1);
      expect(names(reported())).toContain('Lesson 2');
    });

    it('lists the quality while nothing else is known of what the player shows', async () => {
      const video = addPlayer('1', 'Lesson 1');
      await settle();
      sent = [];
      // Only the comments are shown: the video plays on.
      changeRoute('/lesson-1/comments');
      await vi.advanceTimersByTimeAsync(200);
      request(QUALITY);
      await settle();
      expect(reported().filter(isQuality)).toMatchObject([{ inherited: true }]);
      expect(gone()).toEqual([]);
      video.remove();
      await settle();
      expect(gone().filter(isQuality)).toHaveLength(1);
    });
  });

  it('says so from inside a frame too: often only the player of a page may be read', async () => {
    vi.spyOn(window, 'top', 'get').mockReturnValue({} as WindowProxy);
    startDetector();
    await settle();
    expect(sent[0]).toMatchObject({ type: 'detector/hello', isTop: false });
    sent = [];
    window.dispatchEvent(new Event('pagehide'));
    expect(types()).toEqual(['left']);
  });

  it('says which player a playlist was loaded for', async () => {
    startDetector();
    await settle();
    addPlayer('1', 'Lesson 1');
    request(`${LESSON_1}a`);
    await settle();
    const [player, stream] = [reported()[0], reported().find((item) => item.url.includes('m3u8'))];
    expect(player).toMatchObject({ title: 'Lesson 1', play: 1, player: { mediaSource: true } });
    expect(stream).toMatchObject({ element: player?.element, play: 1, inherited: false });
  });

  it('no longer takes a player for an advertisement once that is over', async () => {
    const mark = () => reported().at(-1)?.ad;
    startDetector();
    await settle();
    const around = document.createElement('div');
    around.className = 'player ad-playing';
    document.body.append(around);
    const video = addPlayer('1', 'Lesson 1');
    around.append(video);
    await settle();
    expect(mark()).toBe(true);
    sent = [];
    around.className = 'player';
    // It says that it goes on loading.
    video.dispatchEvent(new Event('progress'));
    await settle();
    expect(mark()).toBe(false);
    // In a scan too, everything is looked at anew.
    sent = [];
    around.className = 'player ad-playing';
    startDetector();
    await settle();
    expect(mark()).toBe(true);
  });

  it('rules out a player that has all of its video as the one that asked', async () => {
    const buffered = (...ranges: Array<[number, number]>) => ({
      length: ranges.length,
      start: (index: number) => ranges[index]![0],
      end: (index: number) => ranges[index]![1],
    });
    const load = (video: HTMLVideoElement, upTo: number) => {
      Object.defineProperty(video, 'duration', { value: 5, configurable: true });
      const loaded = buffered([0.17, upTo]);
      Object.defineProperty(video, 'buffered', { value: loaded, configurable: true });
      video.dispatchEvent(new Event('progress'));
    };
    const quality = (name: string) => `https://manifest.test/v1/${name}7wLpaGk2mQ8x/rendition.m3u8`;
    const last = (name: string) =>
      reported()
        .filter((item) => item.url.includes(name))
        .at(-1);
    startDetector();
    await settle();
    const clip = addPlayer('0', 'Clip');
    const lesson = addPlayer('1', 'Lesson 1');
    load(clip, 3);
    await vi.advanceTimersByTimeAsync(10);
    request(quality('early'));
    await settle();
    // Both were loading.
    expect(last('early')).toMatchObject({ element: null, notFor: [] });
    load(clip, 5);
    await vi.advanceTimersByTimeAsync(5000);
    request(quality('later'));
    await settle();
    const { element } = reported().find((item) => item.title === 'Clip') ?? {};
    expect(last('later')).toMatchObject({ element: null, notFor: [{ element, play: 1 }] });
    // The next one begins right away: only that can have asked.
    stream(lesson, '2');
    request(quality('after'));
    await settle();
    expect(last('after')).toMatchObject({ play: 2, notFor: [] });
  });

  it.each([
    ['frame', '<iframe src="https://video.test/player" allow="autoplay; fullscreen"></iframe>'],
    ['video', '<video src="https://cdn.test/lesson.mp4"></video>'],
  ])('takes note when the page gives a %s another name', async (kind, player) => {
    document.body.innerHTML = player;
    document.body.firstElementChild?.setAttribute('title', 'Lesson 1');
    startDetector();
    await settle();
    expect(reported().map(({ title }) => title)).toEqual(['Lesson 1']);
    changeRoute(`/another-name-for-a-${kind}`);
    await settle();
    sent = [];
    document.body.firstElementChild?.setAttribute('title', 'Lesson 2');
    await settle();
    // The player is still the one that was there before.
    expect(reported()).toMatchObject([{ title: 'Lesson 2', inherited: true }]);
  });

  it('counts the videos of a player that goes on to the next', async () => {
    startDetector();
    await settle();
    const video = addPlayer('1', 'Lesson 1');
    request(`${LESSON_1}a`);
    await settle();
    sent = [];
    video.title = 'Lesson 2';
    stream(video, '2');
    request(`${LESSON_2}a`);
    await settle();
    expect(reported().map((item) => [nameOf(item), item.play])).toEqual([
      ['Lesson 2', 2],
      ['d4Lp91cYtV5rLessonTwo.m3u8', 2],
    ]);
  });

  describe('whose page still names the video before', () => {
    const FILE = 'https://cdn.test/lesson-1.mp4';
    const STREAM = 'https://cdn.test/lesson-1/master.m3u8';
    const NEXT = 'https://cdn.test/lesson-2/master.m3u8';
    const played = () =>
      reported().map((item) => [item.url.replace(/^.*\.test\//, ''), item.source, item.play]);
    /** A script gives the element something else to play. Its sources stay in the markup. */
    const give = (url: string) => {
      const video = document.querySelector('video')!;
      video.setAttribute('src', url);
      video.dispatchEvent(new Event('loadstart'));
    };

    it('plays only the file that a script has given it', async () => {
      document.body.innerHTML = `<video controls><source src="${FILE}"></video>`;
      startDetector();
      await settle();
      expect(played()).toEqual([['lesson-1.mp4', 'video', 1]]);
      sent = [];
      give('https://cdn.test/lesson-2.mp4');
      await settle();
      expect(played()).toEqual([['lesson-2.mp4', 'video', 2]]);
      // Nor is the video before one of the next page.
      sent = [];
      changeRoute('/lesson-3');
      give('https://cdn.test/lesson-3.mp4');
      await settle();
      expect(played()).toEqual([['lesson-3.mp4', 'video', 3]]);
    });

    describe('and the browser turns to that once a script lets go', () => {
      const QUALITY = 'https://manifest.cdn.test/v1/c7Qq/rendition.m3u8';
      const LATER = 'https://manifest.cdn.test/v1/d8Rr/rendition.m3u8';
      /** The browser plays by itself what the page still names. */
      const turnBack = async (quality: string, pause: number) => {
        const video = document.querySelector('video')!;
        video.removeAttribute('src');
        Object.defineProperty(video, 'currentSrc', { value: STREAM, configurable: true });
        video.dispatchEvent(new Event('loadstart'));
        await vi.advanceTimersByTimeAsync(5);
        for (const url of [STREAM, quality]) request(url, performance.now(), 'video');
        await vi.advanceTimersByTimeAsync(pause);
        Reflect.deleteProperty(video, 'currentSrc');
      };
      const goOn = async (lesson: number) => {
        document.querySelector('video')!.title = `Lesson ${lesson}`;
        give(`blob:https://site.test/${lesson}`);
        request(`https://cdn.test/lesson-${lesson}/master.m3u8`);
        await settle();
      };
      /** What was reported since, and has not gone again. */
      const kept = () => {
        const left = gone().map(({ url }) => url);
        return reported().flatMap(({ url, play }) =>
          left.includes(url) ? [] : [[url.replace(/^.*\.test\//, ''), play]],
        );
      };
      const open = async () => {
        document.body.innerHTML = `<video controls title="Lesson 1"><source src="${STREAM}"></video>`;
        startDetector();
        await settle();
        give('blob:https://site.test/1');
        request(STREAM);
        await settle();
        sent = [];
      };

      it.each([10, 3000])('has nothing of it on the next page, %i ms later', async (pause) => {
        await open();
        changeRoute(`/left-over-2-${pause}`);
        await turnBack(QUALITY, pause);
        await goOn(2);
        const second = [
          ['2', 2],
          ['lesson-2/master.m3u8', 2],
        ];
        expect(kept()).toEqual(second);
        // The background has seen the request, too, and cannot tell what it was for.
        expect(gone().map(({ url }) => url)).toContain(QUALITY);
        sent = [];
        changeRoute(`/left-over-3-${pause}`);
        await turnBack(LATER, pause);
        await goOn(3);
        expect(kept().filter(([url]) => url !== '2')).toEqual([
          ['3', 4],
          ['lesson-3/master.m3u8', 4],
        ]);
        // That goes for the stream itself, too, although a script had asked for it once.
        expect(gone().map(({ url }) => url)).toEqual(expect.arrayContaining([STREAM, LATER]));
      });

      it('leaves the stream alone that the same page has played before', async () => {
        await open();
        await turnBack(QUALITY, 10);
        await goOn(2);
        await turnBack(LATER, 10);
        await goOn(3);
        const streams = kept().filter(([url]) => String(url).endsWith('master.m3u8'));
        expect(streams.filter(([, play]) => play !== 1)).toEqual([
          ['lesson-2/master.m3u8', 2],
          ['lesson-3/master.m3u8', 4],
        ]);
        expect(gone().map(({ url }) => url)).toEqual([LATER]);
      });
    });

    describe('and goes back to that after an advertisement', () => {
      const AD = 'https://ads.test/a1/master.m3u8';
      /** The advertisement takes the element before the film has played. */
      const open = async (attributes = '') => {
        document.body.innerHTML = `<video controls title="The Film" ${attributes}><source src="${FILE}"></video>`;
        startDetector();
        await settle();
        give('blob:https://site.test/ad');
        request(AD);
        await settle();
        sent = [];
        return document.querySelector('video')!;
      };
      /** The script lets go of the element, and the browser turns to the file of the page. */
      const letGo = (video: HTMLVideoElement) => {
        video.removeAttribute('src');
        Object.defineProperty(video, 'currentSrc', { value: FILE, configurable: true });
        Object.defineProperty(video, 'duration', { value: 5400, configurable: true });
        video.dispatchEvent(new Event('loadstart'));
      };
      const film = ['lesson-1.mp4', 'video', 3];

      it('shows it at once when a script has it played', async () => {
        const video = await open();
        letGo(video);
        await video.play();
        video.dispatchEvent(new Event('loadedmetadata'));
        await settle();
        expect(played()).toEqual([film]);
        expect(reported()).toMatchObject([{ title: 'The Film', duration: 5400 }]);
      });

      it('shows it at once when a script gives the element its address', async () => {
        await open();
        give(FILE);
        await settle();
        expect(played()).toEqual([film]);
      });

      it.each(['', 'autoplay'])('shows it when it stays there (%s)', async (attributes) => {
        const video = await open(attributes);
        letGo(video);
        // The browser itself starts what is to play automatically: that says nothing yet.
        if (attributes) await video.play();
        await vi.advanceTimersByTimeAsync(3000);
        expect(played()).toEqual([]);
        await vi.advanceTimersByTimeAsync(6000);
        expect(played()).toEqual([film]);
      });
    });

    it('is tied to the stream that the page names, and then to the next one', async () => {
      document.body.innerHTML = `<video controls title="Lesson 1"><source src="${STREAM}"></video>`;
      startDetector();
      await settle();
      // The browser was to play it, until the page's player takes over.
      give('blob:https://site.test/one');
      request(STREAM);
      await settle();
      const tied = reported().filter((item) => item.play === 1);
      expect(new Set(tied.map((item) => item.element)).size).toBe(1);
      expect(played()).toContainEqual(['one', 'video', 1]);
      expect(played()).toContainEqual(['lesson-1/master.m3u8', 'source', 1]);
      sent = [];
      document.querySelector('video')!.title = 'Lesson 2';
      give('blob:https://site.test/two');
      request(NEXT);
      await settle();
      expect(played()).toEqual([
        ['two', 'video', 2],
        ['lesson-2/master.m3u8', 'resource', 2],
      ]);
    });
  });

  it('reports one playlist under its latest address, however often it is loaded', async () => {
    startDetector();
    await settle();
    addPlayer('1', 'Lesson 1');
    for (const token of ['a', 'b', 'c']) request(LESSON_1 + token);
    await settle();
    expect(reported().filter((item) => item.url.includes('m3u8'))).toMatchObject([
      { url: `${LESSON_1}c` },
    ]);
  });

  it('says when a playlist was first asked for on this route', async () => {
    const asked = (name: string) =>
      reported()
        .filter((item) => item.url.includes(name))
        .at(-1)?.at;
    startDetector();
    await settle();
    addPlayer('1', 'Lesson 1');
    const first = Date.now();
    request(`${LESSON_1}a`);
    await vi.advanceTimersByTimeAsync(5000);
    request(`${LESSON_1}b`);
    await settle();
    expect(asked('LessonOne')).toBe(first);
    await vi.advanceTimersByTimeAsync(20_000);
    changeRoute('/asked-again');
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked('LessonOne')).toBe(first);
    const again = Date.now();
    request(`${LESSON_1}c`);
    await settle();
    expect(asked('LessonOne')).toBe(again);
  });

  it('keeps what the next page loaded before its address changed', async () => {
    startDetector();
    await settle();
    const first = addPlayer('1', 'Lesson 1');
    request(`${LESSON_1}a`);
    await vi.advanceTimersByTimeAsync(20_000);
    first.remove();
    addPlayer('2', 'Lesson 2');
    request(`${LESSON_2}a`);
    await vi.advanceTimersByTimeAsync(400);
    sent = [];
    changeRoute('/early-lesson-2');
    await settle();
    expect(names(reported())).toEqual(['Lesson 2', 'd4Lp91cYtV5rLessonTwo.m3u8']);
    expect(reported().every((item) => item.element === reported()[0]?.element)).toBe(true);
  });

  it('says what left the page after its route changed', async () => {
    document.body.innerHTML = '<img src="https://cdn.test/logo.png">';
    startDetector();
    await settle();
    const first = addPlayer('1', 'Lesson 1');
    const attachment = document.createElement('a');
    attachment.href = 'https://cdn.test/lesson-1-notes.mp3';
    document.body.append(attachment);
    request(`${LESSON_1}a`);
    await vi.advanceTimersByTimeAsync(20_000);
    sent = [];
    // The address changes first, as in most apps. The page follows a moment later.
    changeRoute('/lesson-2');
    await vi.advanceTimersByTimeAsync(1000);
    const before = ['Lesson 1', 'b7Kq02mZxW9sLessonOne.m3u8', 'lesson-1-notes.mp3', 'logo.png'];
    expect(names(reported().filter((item) => item.inherited))).toEqual(before);
    first.remove();
    attachment.remove();
    addPlayer('2', 'Lesson 2');
    request(`${LESSON_2}a`);
    await settle();
    expect(names(gone())).toEqual(['Lesson 1', 'b7Kq02mZxW9sLessonOne.m3u8', 'lesson-1-notes.mp3']);
    const current = reported().filter((item) => !item.inherited);
    expect(names(current)).toEqual(['Lesson 2', 'd4Lp91cYtV5rLessonTwo.m3u8']);
  });

  describe('in a frame that stays while the page around it goes on', () => {
    const lesson = (number: number) => `https://stream.test/lesson-${number}/master.m3u8`;
    const video = () => document.querySelector('video')!;
    const play = async (number: number) => {
      stream(video(), String(number));
      request(lesson(number));
      await vi.advanceTimersByTimeAsync(20_000);
    };
    /** The popup is opened: the background tells when the page changed its route. */
    const scan = async (routeStartedAt?: number) => {
      answer = () => ({ active: true, ...(routeStartedAt == null ? {} : { routeStartedAt }) });
      sent = [];
      (globalThis as { __mediagrabManualScan?: number }).__mediagrabManualScan = Date.now();
      startDetector();
      await settle();
    };
    const listed = () => reported().map(({ url, inherited }) => [url, inherited]);

    beforeEach(async () => {
      vi.spyOn(window, 'top', 'get').mockReturnValue({} as WindowProxy);
      document.body.innerHTML = '<video controls></video>';
      startDetector();
      await settle();
      await play(1);
    });

    it('leaves out what it played for the pages before', async () => {
      const next = Date.now();
      await vi.advanceTimersByTimeAsync(300);
      await play(2);
      await scan();
      expect(listed().map(([url]) => url)).toEqual([
        'blob:https://site.test/2',
        lesson(1),
        lesson(2),
      ]);
      await scan(next);
      expect(listed()).toEqual([
        ['blob:https://site.test/2', false],
        [lesson(2), false],
      ]);
      // It had told of the first lesson when the page was on the second one already.
      expect(gone().map(({ url }) => url)).toEqual([lesson(1)]);
    });

    it('says when a lesson was asked for first, and when it was shown once more', async () => {
      const times = () => reported().map(({ url, at, againAt }) => [url, at, againAt]);
      const [, first] = times().find(([url]) => url === lesson(1)) ?? [];
      expect(times()).toContainEqual([lesson(1), expect.any(Number), null]);
      await play(2);
      sent = [];
      const again = Date.now();
      await play(1);
      expect(times()).toContainEqual([lesson(1), first, again]);
    });

    it('reports nothing between its question and the answer', async () => {
      const next = Date.now();
      await vi.advanceTimersByTimeAsync(300);
      stream(video(), '2');
      request(lesson(2));
      await vi.advanceTimersByTimeAsync(100);
      sent = [];
      answer = async ({ type }) => {
        if (type !== 'detector/hello') return { active: true };
        await new Promise((resolve) => setTimeout(resolve, 5000));
        return { active: true, routeStartedAt: next };
      };
      (globalThis as { __mediagrabManualScan?: number }).__mediagrabManualScan = Date.now();
      startDetector();
      await vi.advanceTimersByTimeAsync(4900);
      expect(sent.map(({ type }) => type)).toEqual(['detector/hello']);
      await vi.advanceTimersByTimeAsync(2000);
      expect(listed()).toEqual([
        ['blob:https://site.test/2', false],
        [lesson(2), false],
      ]);
    });

    it('tells which files it no longer plays', async () => {
      const player = video();
      player.src = 'https://cdn.test/lesson-1.mp4';
      await vi.advanceTimersByTimeAsync(2000);
      sent = [];
      player.src = 'https://cdn.test/lesson-2.mp4';
      await vi.advanceTimersByTimeAsync(2000);
      expect(listed()).toContainEqual(['https://cdn.test/lesson-2.mp4', false]);
      expect(gone().map(({ url }) => url)).toEqual(['https://cdn.test/lesson-1.mp4']);
      sent = [];
      player.remove();
      await vi.advanceTimersByTimeAsync(2000);
      expect(gone().map(({ url }) => url)).toEqual([
        'blob:https://site.test/1',
        'https://cdn.test/lesson-2.mp4',
      ]);
    });

    it('takes a page for the same one, though clocks are rounded', async () => {
      const next = Date.now();
      await vi.advanceTimersByTimeAsync(300);
      await play(2);
      await scan(next);
      const before = listed();
      // Nobody knows for what it was loaded: at first on the page before, and now again.
      const notes = 'https://stream.test/notes/index.m3u8';
      request(notes, performance.now() - 30_000);
      request(notes);
      const now = Date.now.bind(Date);
      vi.spyOn(Date, 'now').mockImplementation(() => now() - 1);
      await scan(next);
      expect(listed()).toEqual(before);
    });

    it('says what it only goes on with, and when that ends', async () => {
      await scan(Date.now() - 5000);
      const before = [
        ['blob:https://site.test/1', true],
        [lesson(1), true],
      ];
      expect(listed()).toEqual(before);
      // On this page it was told already.
      await scan(Date.now() - 15_000);
      expect(listed()).toEqual(before);
      sent = [];
      await play(2);
      expect(gone().map(({ url }) => url)).toEqual([lesson(1)]);
      expect(listed()).toEqual([
        ['blob:https://site.test/2', false],
        [lesson(2), false],
      ]);
    });
  });

  describe('whose head names a video', () => {
    const tag = (lesson: number) =>
      `<meta property="og:title" content="Lesson ${lesson}">
       <meta property="og:video" content="https://cdn.test/lesson-${lesson}.mp4">
       <meta property="og:url" content="${window.location.origin}/lesson-${lesson}">`;
    beforeEach(() => window.history.replaceState({}, '', '/lesson-1'));
    afterEach(() => {
      document.head.innerHTML = '';
    });

    it('leaves out what it says of the page before, until that is shown again', async () => {
      document.head.innerHTML = tag(1);
      startDetector();
      await settle();
      expect(names(reported())).toEqual(['Lesson 1']);
      sent = [];
      changeRoute('/lesson-2');
      await settle();
      expect(names(reported())).toEqual([]);
      changeRoute('/lesson-1');
      await settle();
      expect(names(reported())).toEqual(['Lesson 1']);
    });

    it('notices when the page brings it up to date', async () => {
      document.head.innerHTML = tag(1);
      startDetector();
      await settle();
      sent = [];
      changeRoute('/lesson-2');
      await vi.advanceTimersByTimeAsync(700);
      document.head.innerHTML = tag(2);
      await settle();
      expect(names(reported())).toEqual(['Lesson 2']);
      sent = [];
      changeRoute('/lesson-3');
      await vi.advanceTimersByTimeAsync(700);
      const setTo = (property: string, content: string) =>
        document.querySelector(`meta[property="${property}"]`)?.setAttribute('content', content);
      setTo('og:title', 'Lesson 3');
      setTo('og:video', 'https://cdn.test/lesson-3.mp4');
      await settle();
      expect(names(reported())).toEqual(['Lesson 3']);
    });

    it('also when that comes just before the address', async () => {
      document.head.innerHTML = tag(1);
      startDetector();
      await settle();
      sent = [];
      document.head.innerHTML = tag(2);
      await vi.advanceTimersByTimeAsync(20);
      changeRoute('/lesson-2');
      await settle();
      expect(names(reported())).toEqual(['Lesson 2']);
      expect(gone()).toEqual([]);
    });

    it('goes by the address in it when the scan starts late', async () => {
      const loaded = `${window.location.origin}/lesson-1`;
      vi.spyOn(performance, 'getEntriesByType').mockImplementation((type) =>
        type === 'navigation' ? [{ name: loaded } as PerformanceEntry] : [],
      );
      window.history.pushState({}, '', '/lesson-2');
      document.head.innerHTML = tag(1);
      startDetector();
      await settle();
      expect(names(reported())).toEqual([]);
      document.head.innerHTML = tag(2);
      await settle();
      expect(names(reported())).toEqual(['Lesson 2']);
    });
  });

  it('says so too when the player stays and shows the next video', async () => {
    startDetector();
    await settle();
    const video = addPlayer('1', 'Lesson 1');
    request(`${LESSON_1}a`);
    await vi.advanceTimersByTimeAsync(20_000);
    changeRoute('/same-player');
    await vi.advanceTimersByTimeAsync(1000);
    sent = [];
    video.title = 'Lesson 2';
    stream(video, '2');
    request(`${LESSON_2}a`);
    await settle();
    expect(names(gone())).toEqual(['b7Kq02mZxW9sLessonOne.m3u8']);
    expect(names(reported())).toEqual(['Lesson 2', 'd4Lp91cYtV5rLessonTwo.m3u8']);
  });

  it('keeps the media of a page whose address changes while it plays on', async () => {
    startDetector();
    await settle();
    addPlayer('1', 'Lesson 1');
    request(`${LESSON_1}a`);
    await vi.advanceTimersByTimeAsync(20_000);
    sent = [];
    changeRoute('/playing?tab=comments');
    await settle();
    expect(names(reported())).toEqual(['Lesson 1', 'b7Kq02mZxW9sLessonOne.m3u8']);
    expect(gone()).toEqual([]);
  });

  it('does not take leftovers for those of a player that has a stream of its own', async () => {
    startDetector();
    await settle();
    // Two players begin at the same time, and only the one that stays can be told by its stream.
    const preview = addPlayer('0', 'Preview');
    preview.dataset.playbackId = 'd4Lp91cYtV5rLessonTwo';
    const first = addPlayer('1', 'Lesson 1');
    request(`${LESSON_2}a`);
    request('https://manifest-east.video.test/v1/aGk2mQ8xZ1rT7wLp/rendition.m3u8?signature=a');
    await vi.advanceTimersByTimeAsync(20_000);
    sent = [];
    changeRoute('/lesson-next');
    first.remove();
    await settle();
    expect(names(reported())).toEqual(['Preview', 'd4Lp91cYtV5rLessonTwo.m3u8']);
  });

  it('keeps the stream of a player that stays, even if only a quality is certainly of it', async () => {
    startDetector();
    await settle();
    const began = performance.now();
    addPlayer('0', 'Live');
    request('https://cdn.test/live/master.m3u8', began, 'fetch', began + 250);
    await vi.advanceTimersByTimeAsync(300);
    // The next player begins just when the first has its stream, and may have waited for that.
    const first = addPlayer('1', 'Lesson 1');
    request('https://cdn.test/live/rendition.m3u8', began + 252, 'fetch', began + 280);
    request(`${LESSON_1}a`, began + 300, 'fetch', began + 550);
    await vi.advanceTimersByTimeAsync(20_000);
    sent = [];
    changeRoute('/the-live-stream-goes-on');
    first.remove();
    await settle();
    expect(names(reported())).toEqual(['Live', 'master.m3u8', 'rendition.m3u8']);
    expect(names(gone())).not.toContain('master.m3u8');
  });

  it('knows at once that a player was replaced by another that loads the same stream', async () => {
    startDetector();
    await settle();
    const load = async () => {
      await vi.advanceTimersByTimeAsync(8);
      const now = performance.now();
      request('https://cdn.test/film/master.m3u8', now, 'fetch', now + 120);
      request('https://cdn.test/film/720p.m3u8', now + 122, 'fetch', now + 242);
      await vi.advanceTimersByTimeAsync(292);
    };
    const first = addPlayer('0', 'The film');
    await load();
    // The page makes its player anew before it has calmed down.
    first.remove();
    addPlayer('1', 'The film');
    await load();
    await vi.advanceTimersByTimeAsync(2000);
    sent = [];
    changeRoute('/the-film-by-its-name');
    await settle();
    expect(names(reported())).toEqual(['720p.m3u8', 'The film', 'master.m3u8']);
    expect(gone()).toEqual([]);
  });

  it('does not take a player for gone that the page only moved', async () => {
    startDetector();
    await settle();
    const video = addPlayer('0', 'The film');
    await vi.advanceTimersByTimeAsync(8);
    request('https://cdn.test/film/master.m3u8', performance.now());
    await vi.advanceTimersByTimeAsync(2000);
    sent = [];
    video.remove();
    await vi.advanceTimersByTimeAsync(100);
    document.body.append(video);
    await vi.advanceTimersByTimeAsync(2000);
    request('https://cdn.test/film/720p.m3u8', performance.now());
    await settle();
    expect(gone()).toEqual([]);
    changeRoute('/the-film-in-another-place');
    await settle();
    expect(names(reported())).toContain('master.m3u8');
  });

  it('knows when a player came to the page that had begun to load before', async () => {
    startDetector();
    await settle();
    addPlayer('0', 'Another video');
    request('https://cdn.test/other/master.m3u8', performance.now());
    await vi.advanceTimersByTimeAsync(20_000);
    sent = [];
    const video = document.createElement('video');
    video.controls = true;
    video.title = 'The film';
    const asked = performance.now();
    stream(video, '1');
    await vi.advanceTimersByTimeAsync(5);
    document.body.append(video);
    request('https://cdn.test/film/master.m3u8', asked, 'fetch', asked + 60);
    request('https://cdn.test/film/720p.m3u8', asked + 62, 'fetch', asked + 122);
    // Only this event is heard: the element was not on the page when it began.
    await vi.advanceTimersByTimeAsync(250);
    video.dispatchEvent(new Event('loadedmetadata'));
    await settle();
    const film = reported().filter(({ url }) => url.startsWith('https://cdn.test/film/'));
    const player = reported().find(({ title }) => title === 'The film')?.element;
    expect(player).toBeTruthy();
    expect(film.map(({ element }) => element)).toEqual([player, player]);
  });

  it('keeps a stream whose manifest took long, though the address changed meanwhile', async () => {
    startDetector();
    await settle();
    const asked = performance.now();
    await vi.advanceTimersByTimeAsync(300);
    changeRoute('/while-the-manifest-loads');
    await vi.advanceTimersByTimeAsync(3000);
    request('https://cdn.test/film/manifest.mpd', asked, 'fetch', performance.now());
    // As dash.js does, the player takes hold of its element only then.
    addPlayer('1', 'The film');
    await settle();
    expect(names(reported())).toEqual(['The film', 'manifest.mpd']);
  });

  it('does not list a stream of the page before that is loaded once more', async () => {
    startDetector();
    await settle();
    const first = addPlayer('1', 'Lesson 1');
    request(`${LESSON_1}a`);
    await vi.advanceTimersByTimeAsync(20_000);
    changeRoute('/lesson-after');
    first.remove();
    addPlayer('2', 'Lesson 2');
    request(`${LESSON_2}a`);
    await settle();
    sent = [];
    request(`${LESSON_1}b`);
    await settle();
    expect(names(reported())).toEqual([]);
  });

  it('leaves out requests of earlier routes when it starts late', async () => {
    await vi.advanceTimersByTimeAsync(9000);
    addPlayer('2', 'Lesson 2');
    noted = {
      'soft-navigation': [{ startTime: 5000, name: '/lesson-2' } as PerformanceEntry],
      resource: [
        requestEntry(`${LESSON_1}a`, 1000),
        requestEntry('https://cdn.test/old-recording.mp3', 1100),
        requestEntry(`${LESSON_2}a`, 5100),
      ],
    };
    startDetector();
    await settle();
    expect(names(reported())).toEqual(['Lesson 2', 'd4Lp91cYtV5rLessonTwo.m3u8']);
  });

  it('keeps an earlier request when the player on the page can only have it from there', async () => {
    await vi.advanceTimersByTimeAsync(9000);
    addPlayer('1', 'Lesson 1');
    noted = {
      // A click that opened the comments: the video plays on.
      'soft-navigation': [{ startTime: 5000, name: '/?tab=comments' } as PerformanceEntry],
      resource: [requestEntry(`${LESSON_1}a`, 1000)],
    };
    startDetector();
    await settle();
    expect(names(reported())).toEqual(['Lesson 1', 'b7Kq02mZxW9sLessonOne.m3u8']);
  });

  it('learns the length of a stream that grows, without asking all the time', async () => {
    startDetector();
    await settle();
    const video = addPlayer('1', 'Lesson 1');
    await settle();
    sent = [];
    for (let second = 1; second <= 120; second += 1) {
      Object.defineProperty(video, 'duration', { value: second, configurable: true });
      video.dispatchEvent(new Event('durationchange'));
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(sent.length).toBeLessThanOrEqual(8);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(reported().at(-1)?.duration).toBe(120);
  });
});
