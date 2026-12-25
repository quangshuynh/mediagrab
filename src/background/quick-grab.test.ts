import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { DownloadStartResponse, ScanResponse } from '../core/api';
import { createJob } from '../core/download/state';
import type { DownloadJob } from '../core/download/types';
import { emptyCandidate, type MediaCandidate } from '../core/media/candidate';
import { classifyCandidate } from '../core/media/classify';
import type { Clicked } from '../core/media/clicked';
import type { MediaRecord, StreamAnalysis } from '../core/media/types';
import { DEFAULT_SETTINGS, type Settings } from '../core/settings/settings';
import { applyStreamAnalysis, applyStreamFailure } from '../core/streaming/apply';
import { ext } from '../platform/browser';
import { SIGNS } from './badge';
import { QuickGrab } from './quick-grab';
import { buildTabState } from './requests';
import { MemoryPersistence, TabStore } from './tab-store';

const PAGE = 'https://school.test/lesson';
const CLIP = 'https://cdn.test/clip.mp4';

let store: TabStore;
let settings: Settings;
let signs: string[];
let started: string[];
let answer: Partial<DownloadStartResponse>;
let scan: () => ScanResponse;
/** What the server says when a stream is read. */
let read: ReturnType<typeof vi.fn<(record: MediaRecord) => MediaRecord>>;
let popup: ReturnType<typeof vi.fn<(tabId: number) => Promise<boolean>>>;
let grab: QuickGrab;
let tabId: number;

beforeEach(async () => {
  vi.useFakeTimers();
  fakeBrowser.reset();
  Object.assign(ext, { permissions: { contains: () => Promise.resolve(true) } });
  store = new TabStore(new MemoryPersistence(), {
    maxRecordsPerTab: 50,
    maxEarlierPerTab: 100,
    keepEarlier: () => true,
    maxTabs: 9,
    maxStoredBytes: 1_000_000,
    now: Date.now,
    flushDelayMs: 0,
  });
  settings = DEFAULT_SETTINGS;
  signs = [];
  started = [];
  answer = {};
  scan = () => ({ ok: true });
  read = vi.fn((record) => record);
  popup = vi.fn(() => Promise.resolve(true));
  grab = new QuickGrab({
    store,
    settings: () => settings,
    badge: {
      show: (_, sign) => void signs.push(sign.text),
      clear: () => void signs.push(''),
    },
    now: Date.now,
    scan: () => Promise.resolve(scan()),
    state: (tab) => buildTabState(tab, store, settings),
    read: (tab, mediaId) => Promise.resolve(store.updateRecord(tab, mediaId, read)),
    start: ({ mediaId }) => {
      started.push(store.find(tabId, mediaId)?.url ?? 'nothing');
      return Promise.resolve({ jobs: [], alreadyQueued: [], errors: [], ...answer });
    },
    openPopup: (tab) => popup(tab),
  });
  tabId = (await fakeBrowser.tabs.create({ url: PAGE })).id ?? 0;
});

afterEach(() => {
  vi.useRealTimers();
});

const openPage = (pageUrl = PAGE) =>
  store.startPage(tabId, {
    documentId: pageUrl,
    pageUrl,
    pageTitle: 'A lesson',
    incognito: false,
  });

/** The page reports a file or player. */
function report(url: string, details: Partial<MediaCandidate> = {}) {
  const found = classifyCandidate({ ...emptyCandidate(url, 'dom'), ...details });
  if (found.kind !== 'media') throw new Error('expected media');
  store.ingest(tabId, [found], 0);
}

/** What a manifest says of a stream with one quality. */
const analysisOf = (duration: number): StreamAnalysis => ({
  protocol: 'hls',
  live: false,
  encrypted: false,
  encryption: null,
  duration,
  video: [
    {
      id: 'v1',
      type: 'video',
      label: '720p',
      uri: 'https://video.test/720p.m3u8',
      width: 1280,
      height: 720,
      bitrate: null,
      codecs: null,
      mime: 'video/mp4',
      language: null,
      hasMuxedAudio: true,
      audioGroupId: null,
      estimatedSize: null,
      isDefault: true,
    },
  ],
  audio: [],
  subtitles: [],
});

const click = (kind: Clicked['kind'], url: string | null, frameUrl: string | null = null) =>
  grab.save(tabId, { kind, url, frameUrl });
/** The same, with all the time it needs. */
async function clickAndWait(...clicked: Parameters<typeof click>) {
  const saved = click(...clicked);
  await vi.advanceTimersByTimeAsync(5000);
  await saved;
}
const note = () => store.get(tabId)?.note;

describe('QuickGrab', () => {
  it('downloads what was clicked, and says so on the button', async () => {
    openPage();
    report(CLIP, { domSource: 'video' });
    await click('video', CLIP);
    expect(started).toEqual([CLIP]);
    expect(signs).toEqual([SIGNS.working.text, SIGNS.done.text]);
    expect(note()).toBeFalsy();
    // The browser shows the download itself.
    expect(popup).not.toHaveBeenCalled();
  });

  it('scans a page first that MediaGrab has not looked at', async () => {
    scan = () => {
      openPage();
      setTimeout(() => report('https://cdn.test/other.mp4', { domSource: 'video' }), 50);
      setTimeout(() => report(CLIP, { domSource: 'video' }), 100);
      return { ok: true };
    };
    const saved = click('video', CLIP);
    await vi.advanceTimersByTimeAsync(99);
    expect(started).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await saved;
    expect(started).toEqual([CLIP]);
  });

  it('waits for the name that the page gives a file', async () => {
    scan = () => {
      openPage();
      report(CLIP, { method: 'resource-timing' });
      setTimeout(() => report(CLIP, { domSource: 'video', title: 'Welcome' }), 100);
      return { ok: true };
    };
    const saved = click('video', CLIP);
    await vi.advanceTimersByTimeAsync(99);
    expect(started).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await saved;
    expect(started).toEqual([CLIP]);
    expect(store.records(tabId)).toMatchObject([{ title: 'Welcome' }]);
  });

  it('does not wait for that name forever', async () => {
    openPage();
    report(CLIP, { method: 'resource-timing' });
    await clickAndWait('video', CLIP);
    expect(started).toEqual([CLIP]);
  });

  it('does not take the media of the page before for that of this one', async () => {
    openPage('https://school.test/lesson-before');
    report('blob:https://school.test/1', {
      domSource: 'video',
      elementKey: 'm1',
      player: { started: true, encrypted: false, mediaSource: true, audio: false },
    });
    report('https://video.test/before.m3u8', { method: 'resource-timing' });
    await clickAndWait('video', null);
    expect(started).toEqual([]);
    expect(signs.at(-1)).toBe('!');
  });

  it('shows the popup while it reads and saves a stream', async () => {
    openPage();
    report('https://video.test/lesson.m3u8', { domSource: 'video' });
    popup.mockImplementation(() => {
      expect(started).toEqual([]);
      return Promise.resolve(true);
    });
    await click('video', 'https://video.test/lesson.m3u8');
    expect(popup).toHaveBeenCalledTimes(1);
    expect(started).toEqual(['https://video.test/lesson.m3u8']);
  });

  describe('a stream that seems to be what a player shows', () => {
    const [LESSON_1, LESSON_2] = [1, 2].map((n) => `https://video.test/lesson-${n}.m3u8`) as [
      string,
      string,
    ];
    const PLAYER = 'blob:https://school.test/two';
    const failure = { reason: 'refused', status: 403, origin: null, access: true, at: 0 } as const;

    beforeEach(() => {
      openPage();
      // The page still names the stream of the lesson before in its player.
      report(PLAYER, {
        domSource: 'video',
        elementKey: 'm1',
        play: 1,
        title: 'Lesson 2',
        duration: 845,
        player: { started: true, encrypted: false, mediaSource: true, audio: false },
      });
      report(LESSON_1, { domSource: 'source', elementKey: 'm1', play: 1 });
      report(LESSON_2, { method: 'resource-timing' });
    });

    it('is saved only if its length agrees', async () => {
      read.mockImplementation((record) =>
        applyStreamAnalysis(record, analysisOf(record.url === LESSON_1 ? 600 : 845)),
      );
      await click('video', PLAYER);
      expect(started).toEqual([LESSON_2]);
      expect(read).toHaveBeenCalledTimes(2);
      expect(popup).toHaveBeenCalledTimes(1);
    });

    it('is asked for once, also when the server refuses it', async () => {
      read.mockImplementation((record) => applyStreamFailure(record, failure, ''));
      await click('video', PLAYER);
      expect(started).toEqual([]);
      expect(read).toHaveBeenCalledTimes(1);
      expect(note()?.message).toMatch(/HTTP 403/);
    });
  });

  it('saves a file that the page does not report, for example from a frame', async () => {
    openPage();
    await clickAndWait('image', 'https://cdn.test/photo.jpg', 'https://frame.test/');
    expect(started).toEqual(['https://cdn.test/photo.jpg']);
    expect(store.records(tabId)).toMatchObject([
      { url: 'https://cdn.test/photo.jpg', category: 'image', frameUrl: 'https://frame.test/' },
    ]);
  });

  it.each([
    ['blob:https://school.test/7', 'video', /could not find out what this player plays/],
    ['blob:https://school.test/8', 'image', /no file to download/],
    ['https://rr1.googlevideo.com/videoplayback?id=1&mime=video/mp4', 'video', /YouTube|platform/],
  ] as const)('says why it cannot save %s', async (url, kind, reason) => {
    openPage();
    await clickAndWait(kind, url);
    expect(started).toEqual([]);
    expect(note()).toMatchObject({
      tone: 'problem',
      message: expect.stringMatching(reason) as string,
    });
    expect(popup).toHaveBeenCalledWith(tabId);
  });

  it('says what the page offers instead when the platform does not want downloads', async () => {
    openPage();
    report('https://www.youtube.com/embed/dQw4w9WgXcQ', {
      domSource: 'iframe',
      player: { started: null, encrypted: false, mediaSource: false, audio: false },
    });
    const frame = 'https://www.youtube.com/embed/dQw4w9WgXcQ';
    await clickAndWait('video', 'blob:https://www.youtube.com/1', frame);
    expect(started).toEqual([]);
    expect(note()?.message).toMatch(/YouTube/);
  });

  it('keeps away from sites that the user excluded, also in frames', async () => {
    settings = {
      ...settings,
      detection: { ...settings.detection, blocklist: ['private.test'] },
    };
    openPage();
    report(CLIP, { domSource: 'video' });
    await click('video', CLIP, 'https://private.test/player');
    expect(started).toEqual([]);
    expect(note()?.message).toBe('This site is excluded in your settings.');
    await fakeBrowser.tabs.update(tabId, { url: 'https://private.test/' });
    await click('video', CLIP);
    expect(started).toEqual([]);
    // Nothing is stored about that page, so only the button says it.
    expect(signs.at(-1)).toBe('!');
  });

  it('says why a page cannot be read', async () => {
    const message = 'MediaGrab does not have access to this page.';
    scan = () => ({ ok: false, reason: 'no-access', message });
    await click('video', CLIP);
    expect(started).toEqual([]);
    expect(signs).toEqual([SIGNS.working.text, '!']);
  });

  it('passes on why a download could not start', async () => {
    openPage();
    report('https://video.test/lesson.m3u8', { domSource: 'video' });
    answer = { errors: [{ mediaId: 'x', message: 'video.test refused the request (HTTP 403).' }] };
    await click('video', 'https://video.test/lesson.m3u8');
    expect(note()).toMatchObject({ tone: 'problem', message: answer.errors?.[0]?.message });
    expect(signs.at(-1)).toBe('');
  });

  it('does not download again what is on its way', async () => {
    openPage();
    report(CLIP, { domSource: 'video' });
    answer = { alreadyQueued: ['x'] };
    await click('link', CLIP);
    expect(note()).toMatchObject({
      tone: 'info',
      message: 'This is already in the download queue.',
    });
    expect(popup).toHaveBeenCalledTimes(1);
  });

  it('keeps quiet about a page that the user has left in the meantime', async () => {
    openPage();
    scan = () => {
      setTimeout(() => void fakeBrowser.tabs.update(tabId, { url: 'https://school.test/2' }), 10);
      return { ok: true };
    };
    await clickAndWait('video', null);
    expect(note()).toBeFalsy();
    expect(popup).not.toHaveBeenCalled();
    fakeBrowser.reset();
    await click('video', CLIP);
    expect(started).toEqual([]);
  });
});

describe('a download from the menu that fails later', () => {
  const failedJob = (overrides: Partial<DownloadJob> = {}): DownloadJob => ({
    ...createJob({
      id: 'job',
      kind: 'direct',
      url: CLIP,
      filename: 'clip.mp4',
      saveAs: false,
      maxAttempts: 1,
      media: {
        mediaId: store.records(tabId)[0]?.id ?? null,
        tabId,
        title: 'A lesson',
      } as DownloadJob['media'],
      incognito: false,
      now: 0,
    }),
    state: 'failed',
    error: 'The server refused the request (HTTP 403).',
    fromMenu: true,
    ...overrides,
  });

  beforeEach(() => {
    openPage();
    report(CLIP, { domSource: 'video' });
  });

  it('is reported on its page', () => {
    grab.failed(failedJob());
    expect(note()).toMatchObject({
      tone: 'problem',
      message: '“A lesson” was not saved. The server refused the request (HTTP 403).',
    });
  });

  it('is not reported on another page, or when it came from the popup', () => {
    grab.failed(failedJob({ fromMenu: undefined }));
    expect(note()).toBeFalsy();
    const job = failedJob();
    openPage('https://school.test/2');
    grab.failed(job);
    expect(note()).toBeFalsy();
  });
});
