import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { createJob } from '../core/download/state';
import { DEFAULT_SETTINGS } from '../core/settings/settings';
import type { FailedRequest } from '../core/streaming/failure';
import { ext } from '../platform/browser';
import { DownloadManager, START_TIMEOUT_MS, type DownloadDependencies } from './downloads';
import type { StreamCoordinator } from './streams';

function createManager(overrides: Partial<DownloadDependencies> = {}) {
  return new DownloadManager({
    settings: () => DEFAULT_SETTINGS,
    streams: {} as StreamCoordinator,
    now: () => Date.now(),
    recordHistory: () => Promise.resolve(),
    recordInventory: () => Promise.resolve(),
    notifyComplete: () => Promise.resolve(),
    onFailed: () => undefined,
    privateWindowOpen: () => Promise.resolve(true),
    latestAddress: (job) => job.url,
    hasAccess: () => Promise.resolve(true),
    online: () => true,
    ...overrides,
  });
}

function job(saveAs = false) {
  return createJob({
    id: 'job-1',
    kind: 'direct',
    url: 'https://cdn.test/clip.mp4',
    filename: 'MediaGrab/clip.mp4',
    saveAs,
    maxAttempts: 3,
    media: null,
    incognito: false,
    now: Date.now(),
  });
}

const never = () => new Promise<number>(() => undefined);

/** Browser API methods are overloaded (callback and promise forms); tests stub the promise form. */
function stubResolved(method: 'search' | 'erase', value: unknown[]) {
  const implementation = () => Promise.resolve(value);
  return vi.spyOn(ext.downloads, method).mockImplementation(implementation);
}

describe('DownloadManager start watchdog', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    vi.useFakeTimers();
    stubResolved('search', []);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives up on a download the browser never starts so that it is retried', async () => {
    vi.spyOn(ext.downloads, 'download').mockImplementation(never);
    const downloads = createManager();
    downloads.enqueue([job()]);
    await vi.advanceTimersByTimeAsync(START_TIMEOUT_MS + 10);
    expect(downloads.list()[0]).toMatchObject({
      state: 'queued',
      attempts: 1,
      error: 'The browser did not start the download.',
    });
  });

  it('cancels a stalled download that starts after MediaGrab gave up', async () => {
    let startLate: (id: number) => void = () => undefined;
    vi.spyOn(ext.downloads, 'download')
      .mockImplementationOnce(
        () =>
          new Promise<number>((resolve) => {
            startLate = resolve;
          }),
      )
      .mockImplementation(never);
    const cancel = vi.spyOn(ext.downloads, 'cancel').mockResolvedValue(undefined);
    stubResolved('erase', []);
    const downloads = createManager();
    downloads.enqueue([job()]);
    await vi.advanceTimersByTimeAsync(START_TIMEOUT_MS + 10);
    startLate(41);
    await vi.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalledWith(41);
    expect(downloads.list()[0]?.browserDownloadIds).not.toContain(41);
  });

  it('waits as long as needed while the user picks a location for "Download as"', async () => {
    vi.spyOn(ext.downloads, 'download').mockImplementation(never);
    const downloads = createManager();
    downloads.enqueue([job(true)]);
    await vi.advanceTimersByTimeAsync(START_TIMEOUT_MS * 4);
    expect(downloads.list()[0]?.state).toBe('starting');
  });
});

interface BrowserItem {
  id: number;
  url: string;
  state: 'in_progress' | 'interrupted' | 'complete';
  paused: boolean;
  canResume: boolean;
  bytesReceived: number;
  totalBytes: number;
  filename: string;
  mime: string;
  error?: string;
}

/** The browser's side of downloads: files start when the server answers, and are listed until erased. */
function fakeDownloads() {
  const items = new Map<number, BrowserItem>();
  const files = new Set<number>();
  const waiting: Array<{
    url: string;
    saveAs: boolean;
    start(): number;
    refuse(reason: string): void;
  }> = [];
  let nextId = 1;
  vi.spyOn(ext.downloads, 'download').mockImplementation(
    ((options: { url: string; saveAs?: boolean; filename: string }) =>
      new Promise<number>((resolve, reject) => {
        waiting.push({
          url: options.url,
          saveAs: options.saveAs ?? false,
          start: () => {
            const id = nextId++;
            items.set(id, {
              id,
              url: options.url,
              state: 'in_progress',
              paused: false,
              canResume: false,
              bytesReceived: 0,
              totalBytes: 1000,
              filename: options.filename,
              mime: 'video/mp4',
            });
            resolve(id);
            return id;
          },
          refuse: (reason) => reject(new Error(reason)),
        });
      })) as never,
  );
  vi.spyOn(ext.downloads, 'search').mockImplementation((({ id }: { id: number }) =>
    Promise.resolve(items.has(id) ? [{ ...items.get(id) }] : [])) as never);
  vi.spyOn(ext.downloads, 'cancel').mockImplementation((id: number) => {
    const item = items.get(id);
    if (item?.state === 'in_progress') {
      items.set(id, { ...item, state: 'interrupted', error: 'USER_CANCELED' });
    }
    return Promise.resolve();
  });
  vi.spyOn(ext.downloads, 'erase').mockImplementation((({ id }: { id: number }) => {
    items.delete(id);
    return Promise.resolve([id]);
  }) as never);
  vi.spyOn(ext.downloads, 'removeFile').mockImplementation((id: number) => {
    if (!files.delete(id)) return Promise.reject(new Error('Download file already deleted'));
    return Promise.resolve();
  });
  vi.spyOn(ext.downloads, 'pause').mockImplementation(() => Promise.resolve());
  return {
    items,
    /** Completed files on disk. */
    files,
    waiting,
    finish(id: number, answer: Partial<BrowserItem> = {}) {
      const item = { ...items.get(id), ...answer } as BrowserItem;
      if (!items.has(id)) throw new Error(`No download ${id}`);
      items.set(id, { ...item, state: 'complete', bytesReceived: item.totalBytes });
      files.add(id);
    },
  };
}

const settle = () => new Promise((done) => setTimeout(done, 0));

function numbered(count: number, overrides: Partial<Parameters<typeof createJob>[0]> = {}) {
  return Array.from({ length: count }, (_, index) =>
    createJob({
      id: `job-${index + 1}`,
      kind: 'direct',
      url: `https://cdn.test/${index + 1}.mp4`,
      filename: `MediaGrab/${index + 1}.mp4`,
      saveAs: false,
      maxAttempts: 1,
      media: null,
      incognito: false,
      now: index,
      ...overrides,
    }),
  );
}

const states = (manager: DownloadManager) =>
  Object.fromEntries(
    manager
      .list()
      .map((item) => [item.id, item.state] as const)
      .sort(),
  );

describe('DownloadManager queue', () => {
  beforeEach(() => fakeBrowser.reset());

  it('uses the address under which a page shows the file now', async () => {
    const browser = fakeDownloads();
    const manager = createManager({
      latestAddress: (job) => `${job.url}?signed=again`,
    });
    const [job] = numbered(1);
    if (!job) throw new Error('one job');
    manager.enqueue([job]);
    await settle();
    expect(browser.waiting.map((file) => file.url)).toEqual([`${job.url}?signed=again`]);
    expect(manager.list()[0]?.url).toBe(`${job.url}?signed=again`);
  });

  it('starts other downloads while one waits for a slow server', async () => {
    const browser = fakeDownloads();
    const manager = createManager();
    manager.enqueue(numbered(2));
    await settle();
    expect(browser.waiting.map((request) => request.url)).toEqual([
      'https://cdn.test/1.mp4',
      'https://cdn.test/2.mp4',
    ]);
    browser.waiting[1]?.start();
    await settle();
    expect(states(manager)).toEqual({ 'job-1': 'starting', 'job-2': 'downloading' });
  });

  it('never runs more downloads at once than allowed', async () => {
    const browser = fakeDownloads();
    const manager = createManager();
    manager.enqueue(numbered(5));
    await settle();
    expect(browser.waiting).toHaveLength(3);
    const id = browser.waiting[0]?.start() ?? 0;
    await settle();
    expect(browser.waiting).toHaveLength(3);
    browser.finish(id);
    await manager.onBrowserDownloadChanged({ id, state: { current: 'complete' } });
    await settle();
    expect(browser.waiting).toHaveLength(4);
  });

  it('goes on with the queue when the browser refuses downloads', async () => {
    const browser = fakeDownloads();
    const manager = createManager();
    manager.enqueue(numbered(4));
    await settle();
    for (const request of browser.waiting.splice(0)) request.refuse('Invalid URL');
    await settle();
    expect(browser.waiting.map((request) => request.url)).toEqual(['https://cdn.test/4.mp4']);
    expect(manager.list().find((item) => item.id === 'job-1')).toMatchObject({
      state: 'failed',
      error: 'The browser refused the download: Invalid URL',
    });
  });

  it('starts the next download when one is paused', async () => {
    const browser = fakeDownloads();
    const manager = createManager();
    manager.enqueue(numbered(4));
    await settle();
    browser.waiting[0]?.start();
    await settle();
    expect(browser.waiting).toHaveLength(3);
    await manager.action('job-1', 'pause');
    await settle();
    expect(browser.waiting).toHaveLength(4);
  });

  it('counts a dismissed save dialog as cancelled, not as a failure', async () => {
    // The browser answers with an id first and asks for the location then.
    const browser = fakeDownloads();
    const manager = createManager();
    manager.enqueue(numbered(1, { saveAs: true }));
    await settle();
    const id = browser.waiting[0]?.start() ?? 0;
    await settle();
    await manager.onBrowserDownloadChanged({
      id,
      state: { current: 'interrupted' },
      error: { current: 'USER_CANCELED' },
    });
    expect(manager.list()[0]).toMatchObject({ state: 'cancelled', error: null });
  });

  it('starts at once when the user retries a download that was waiting to try again', async () => {
    const browser = fakeDownloads();
    const manager = createManager();
    manager.enqueue(numbered(1, { maxAttempts: 3 }));
    await settle();
    const id = browser.waiting[0]?.start() ?? 0;
    await settle();
    await manager.onBrowserDownloadChanged({
      id,
      state: { current: 'interrupted' },
      error: { current: 'NETWORK_FAILED' },
    });
    await manager.action('job-1', 'cancel');
    await manager.action('job-1', 'retry');
    await settle();
    expect(states(manager)).toEqual({ 'job-1': 'starting' });
  });

  it('ends a download the browser no longer knows', async () => {
    const browser = fakeDownloads();
    const manager = createManager();
    manager.enqueue(numbered(1));
    await settle();
    const id = browser.waiting[0]?.start() ?? 0;
    await settle();
    expect(states(manager)).toEqual({ 'job-1': 'downloading' });
    await new Promise((done) => setTimeout(done, 200)); // The queue is saved.

    // The worker sleeps; meanwhile the record disappears (the user cleared the list).
    browser.items.delete(id);
    const restarted = createManager();
    await restarted.load();
    expect(restarted.list()[0]).toMatchObject({
      state: 'failed',
      error: 'The browser no longer lists this download, so its result is unknown.',
    });
  });
});

describe('answers that are not the file', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    // MediaGrab may not look at the file on the server itself, unless a test says so.
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
  });

  /** Downloads one file, for which the server sends the given answer. */
  async function downloaded(
    category: 'video' | 'audio' | 'subtitle' | 'image',
    answer: Partial<BrowserItem>,
    width: number | null = null,
  ) {
    const browser = fakeDownloads();
    const manager = createManager();
    manager.enqueue(numbered(1, { media: { category, width } as never, maxAttempts: 3 }));
    await settle();
    const id = browser.waiting[0]?.start() ?? 0;
    await settle();
    browser.finish(id, answer);
    await manager.onBrowserDownloadChanged({ id, state: { current: 'complete' } });
    await settle();
    return { browser, job: manager.list()[0] };
  }

  it.each(['text/html', 'text/html; charset=utf-8', 'application/json'])(
    'does not pass off a short answer of the type %s as a video',
    async (mime) => {
      const { browser, job } = await downloaded('video', { mime, totalBytes: 20_000 });
      expect(job).toMatchObject({ state: 'failed', attempts: 1 });
      expect(job?.error).toContain('web page');
      expect([...browser.files]).toEqual([]);
      expect(browser.items.size).toBe(0);
    },
  );

  it('keeps a short sound that the server calls a web page', async () => {
    const mp3 = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0, 0xff, 0xfb, 0x90, 0x64]);
    vi.mocked(fetch).mockResolvedValue(new Response(mp3));
    const { browser, job } = await downloaded('audio', { mime: 'text/html', totalBytes: 300_000 });
    expect(job?.state).toBe('completed');
    expect(browser.files.size).toBe(1);
  });

  it.each([
    '<!doctype html><title>Sign in</title>',
    '\n{"error":"Zugriff verweigert – abgelaufen"}',
  ])('does not keep what the server really answers with a text: %s', async (text) => {
    vi.mocked(fetch).mockResolvedValue(new Response(text));
    const { browser, job } = await downloaded('audio', { mime: 'text/html', totalBytes: 50 });
    expect(job?.state).toBe('failed');
    expect(browser.files.size).toBe(0);
  });

  it('keeps files that servers send with a wrong type', async () => {
    const large = await downloaded('video', { mime: 'text/html', totalBytes: 5_000_000 });
    expect(large.job?.state).toBe('completed');
    const captions = await downloaded('subtitle', { mime: 'text/html', totalBytes: 2000 });
    expect(captions.job?.state).toBe('completed');
    const picture = await downloaded('image', { mime: 'text/html', totalBytes: 20_000 }, 800);
    expect(picture.job?.state).toBe('completed');
    const unknown = await downloaded('audio', { mime: 'text/plain', totalBytes: 2000 });
    expect(unknown.job?.state).toBe('completed');
  });

  it('does not keep the page to which a link leads that ends like a picture', async () => {
    // No page has shown the picture, so its size is not known.
    const { browser, job } = await downloaded('image', { mime: 'text/html', totalBytes: 90_000 });
    expect(job?.state).toBe('failed');
    expect(browser.files.size).toBe(0);
    const drawing = await downloaded('image', { mime: 'image/svg+xml', totalBytes: 900 });
    expect(drawing.job?.state).toBe('completed');
  });
});

describe('a download that fails', () => {
  beforeEach(() => fakeBrowser.reset());

  it('is reported once, when it is not tried again', async () => {
    const browser = fakeDownloads();
    const onFailed = vi.fn();
    const manager = createManager({ onFailed });
    manager.enqueue(numbered(1, { maxAttempts: 3 }));
    await settle();
    const interrupt = async (attempt: number, reason: string) => {
      const id = browser.waiting[attempt]?.start() ?? 0;
      await settle();
      const error = { current: reason };
      await manager.onBrowserDownloadChanged({ id, state: { current: 'interrupted' }, error });
    };
    await interrupt(0, 'NETWORK_FAILED');
    expect(onFailed).not.toHaveBeenCalled();
    await manager.action('job-1', 'cancel');
    expect(onFailed).not.toHaveBeenCalled();
    await manager.action('job-1', 'retry');
    await settle();
    await interrupt(1, 'SERVER_FORBIDDEN');
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(onFailed.mock.calls[0]?.[0]).toMatchObject({ id: 'job-1', state: 'failed' });
  });
});

describe('a download whose connection breaks', () => {
  beforeEach(() => fakeBrowser.reset());

  /** Breaks after a while, and the user tries again. By then the page shows the `latest` address. */
  async function broken(latest?: string) {
    const browser = fakeDownloads();
    const resume = vi.spyOn(ext.downloads, 'resume').mockImplementation(() => Promise.resolve());
    let isLater = false;
    const manager = createManager({
      latestAddress: ({ url }) => (isLater && latest ? latest : url),
    });
    manager.enqueue(numbered(1, { url: 'https://cdn.test/1.mp4?signature=one' }));
    await settle();
    const id = browser.waiting[0]?.start() ?? 0;
    await settle();
    const item = browser.items.get(id);
    if (!item) throw new Error('one download');
    browser.items.set(id, { ...item, state: 'interrupted', canResume: true });
    const error = { current: 'NETWORK_FAILED' };
    await manager.onBrowserDownloadChanged({ id, state: { current: 'interrupted' }, error });
    expect(states(manager)).toEqual({ 'job-1': 'failed' });
    isLater = true;
    await manager.action('job-1', 'retry');
    await settle();
    return { browser, resume, id };
  }

  it('goes on where it stopped', async () => {
    const { browser, resume, id } = await broken();
    expect(resume).toHaveBeenCalledWith(id);
    expect(browser.waiting).toHaveLength(1);
  });

  it('starts anew when the page shows the file under another address by now', async () => {
    const latest = 'https://cdn.test/1.mp4?signature=two';
    const { browser, resume, id } = await broken(latest);
    expect(browser.waiting.map(({ url }) => url)).toEqual([expect.anything(), latest]);
    // The browser knows only the old address, and would ask for the rest of the file there.
    expect(resume).not.toHaveBeenCalled();
    expect(browser.items.has(id)).toBe(false);
  });
});

describe('DownloadManager cancellation', () => {
  beforeEach(() => fakeBrowser.reset());

  it('stops a download that was cancelled before the server answered', async () => {
    const browser = fakeDownloads();
    const manager = createManager();
    manager.enqueue(numbered(1));
    await settle();
    await manager.action('job-1', 'cancel');
    browser.waiting[0]?.start();
    await settle();
    expect(states(manager)).toEqual({ 'job-1': 'cancelled' });
    expect(browser.items.size).toBe(0);
  });

  it('leaves no file behind when a cancelled download finished at once', async () => {
    const browser = fakeDownloads();
    const manager = createManager();
    manager.enqueue(numbered(1));
    await settle();
    await manager.action('job-1', 'remove');
    browser.finish(browser.waiting[0]?.start() ?? 0);
    await settle();
    expect(manager.list()).toEqual([]);
    expect([...browser.files]).toEqual([]);
    expect(browser.items.size).toBe(0);
  });

  it('drops the partial file of a download cancelled while it waits to try again', async () => {
    const browser = fakeDownloads();
    const manager = createManager();
    manager.enqueue(numbered(1, { maxAttempts: 3 }));
    await settle();
    const id = browser.waiting[0]?.start() ?? 0;
    await settle();
    const item = browser.items.get(id);
    if (!item) throw new Error('no browser download');
    browser.items.set(id, {
      ...item,
      state: 'interrupted',
      canResume: true,
      error: 'NETWORK_FAILED',
    });
    await manager.onBrowserDownloadChanged({
      id,
      state: { current: 'interrupted' },
      error: { current: 'NETWORK_FAILED' },
    });
    expect(states(manager)).toEqual({ 'job-1': 'queued' });
    await manager.action('job-1', 'cancel');
    expect(states(manager)).toEqual({ 'job-1': 'cancelled' });
    // The browser keeps the partial file for as long as it lists the download.
    expect(browser.items.has(id)).toBe(false);
  });

  it('keeps the file of a finished download that is removed from the list', async () => {
    const browser = fakeDownloads();
    const manager = createManager();
    manager.enqueue(numbered(1));
    await settle();
    const id = browser.waiting[0]?.start() ?? 0;
    await settle();
    browser.finish(id);
    await manager.onBrowserDownloadChanged({ id, state: { current: 'complete' } });
    expect(states(manager)).toEqual({ 'job-1': 'completed' });
    await manager.action('job-1', 'remove');
    expect(manager.list()).toEqual([]);
    expect([...browser.files]).toEqual([id]);
    expect(browser.items.has(id)).toBe(true);
  });

  it('keeps the new attempt when a cancelled download is retried while still starting', async () => {
    const browser = fakeDownloads();
    const manager = createManager();
    manager.enqueue(numbered(1));
    await settle();
    await manager.action('job-1', 'cancel');
    await manager.action('job-1', 'retry');
    await settle();
    expect(browser.waiting).toHaveLength(2);
    const cancelled = browser.waiting[0]?.start();
    await settle();
    const wanted = browser.waiting[1]?.start();
    await settle();
    expect(manager.list()[0]).toMatchObject({ state: 'downloading', browserDownloadIds: [wanted] });
    expect(browser.items.has(cancelled ?? 0)).toBe(false);
    expect(browser.items.get(wanted ?? 0)?.state).toBe('in_progress');
  });
});

describe('DownloadManager stream files', () => {
  beforeEach(() => fakeBrowser.reset());

  function streamManager(overrides: Partial<DownloadDependencies> = {}) {
    const streams = {
      start: vi.fn(() => Promise.resolve()),
      release: vi.fn(() => Promise.resolve()),
      isActive: () => Promise.resolve(true),
    };
    const manager = createManager({
      streams: streams as unknown as StreamCoordinator,
      ...overrides,
    });
    const [job] = numbered(1, { kind: 'stream', maxAttempts: 3 });
    if (!job) throw new Error('one job');
    job.stream = {
      protocol: 'hls',
      manifestUrl: job.url,
      videoUri: 'v',
      audioUri: 'a',
      subtitleUri: null,
      videoId: 'v',
      audioId: 'a',
      subtitleId: null,
      segmentsDone: 0,
      segmentsTotal: 0,
      phase: 'planning',
      outputs: [],
    };
    manager.enqueue([job]);
    return { manager, streams };
  }

  const ready = {
    target: 'background' as const,
    type: 'stream/ready' as const,
    jobId: 'job-1',
    outputs: [
      {
        role: 'video' as const,
        blobUrl: 'blob:video',
        extension: 'webm',
        mime: 'video/webm',
        bytes: 9,
      },
      {
        role: 'audio' as const,
        blobUrl: 'blob:audio',
        extension: 'webm',
        mime: 'audio/webm',
        bytes: 3,
      },
    ],
  };

  it('asks for the stream under the address that its page shows now', async () => {
    const latest = 'https://video.test/lesson.m3u8?token=new';
    const { streams } = streamManager({ latestAddress: () => latest });
    await settle();
    expect(streams.start).toHaveBeenCalledWith(
      expect.objectContaining({
        url: latest,
        stream: expect.objectContaining({ manifestUrl: latest }) as unknown,
      }),
    );
  });

  describe('that cannot be read', () => {
    const PIECES = 'https://pieces.test';
    const failed = (request: FailedRequest | null, code = 'network') => ({
      target: 'background' as const,
      type: 'stream/failed' as const,
      jobId: 'job-1',
      error: 'Could not load a segment.',
      code,
      request,
    });
    const unanswered = failed({ url: `${PIECES}/1.ts?token=x`, status: null });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** MediaGrab may read the servers that `allow()` was called for. */
    function setup(maxRetries = DEFAULT_SETTINGS.downloads.maxRetries) {
      fakeDownloads();
      const allowed = new Set<string>();
      const { manager, streams } = streamManager({
        hasAccess: (url) => Promise.resolve(allowed.has(new URL(url).origin)),
        settings: () => ({
          ...DEFAULT_SETTINGS,
          downloads: { ...DEFAULT_SETTINGS.downloads, maxRetries },
        }),
      });
      const allow = (origin: string) => {
        allowed.add(origin);
        return manager.accessChanged();
      };
      return { manager, streams, allow, job: () => manager.list()[0] };
    }

    it('asks for access to the server of its pieces, and goes on once it has it', async () => {
      vi.useFakeTimers();
      const { manager, streams, allow, job } = setup();
      await vi.advanceTimersByTimeAsync(0);
      // A connection that broke once looks just the same.
      await manager.onStreamEvent(unanswered);
      expect(job()).toMatchObject({ state: 'queued', missingAccess: null });
      expect(job()?.error).toBe('Could not load a segment.');
      await vi.advanceTimersByTimeAsync(1000);
      expect(streams.start).toHaveBeenCalledTimes(2);
      await manager.onStreamEvent(unanswered);
      expect(job()).toMatchObject({ state: 'failed', attempts: 2, missingAccess: PIECES });
      expect(job()?.error).toBe('MediaGrab needs access to pieces.test to read this stream.');

      await allow('https://another.test');
      expect(job()?.state).toBe('failed');
      await allow(PIECES);
      await vi.advanceTimersByTimeAsync(0);
      expect(job()).toMatchObject({ state: 'downloading', missingAccess: null, error: null });
      expect(streams.start).toHaveBeenCalledTimes(3);
    });

    it('asks for access at once when the user wants no further attempts', async () => {
      const { manager, job } = setup(0);
      await settle();
      await manager.onStreamEvent(unanswered);
      expect(job()).toMatchObject({ state: 'failed', attempts: 1, missingAccess: PIECES });
    });

    it('asks for access to a server that refuses who is not signed in', async () => {
      const { manager, job } = setup();
      await settle();
      await manager.onStreamEvent(failed({ url: `${PIECES}/1.ts`, status: 403 }, 'invalid'));
      expect(job()).toMatchObject({ state: 'failed', missingAccess: PIECES });
      expect(job()?.error).toMatch(/refused the request \(HTTP 403\).*no access to this site/);
    });

    it('tries again by itself where access is not what is missing', async () => {
      const { manager, allow, job } = setup();
      await settle();
      await manager.onStreamEvent(failed({ ...unanswered.request!, readable: true }));
      expect(job()).toMatchObject({ state: 'queued', error: 'Could not load a segment.' });
      await manager.action('job-1', 'cancel');
      await manager.action('job-1', 'retry');
      await allow(PIECES);
      await settle();
      await manager.onStreamEvent(unanswered);
      expect(job()).toMatchObject({ state: 'queued', error: 'Could not load a segment.' });
    });

    it('leaves alone what the user has cancelled or started again meanwhile', async () => {
      let answer: (access: boolean) => void = () => undefined;
      fakeDownloads();
      const { manager } = streamManager({
        hasAccess: () => new Promise((resolve) => (answer = resolve)),
      });
      await settle();
      const failing = manager.onStreamEvent(unanswered);
      await manager.action('job-1', 'cancel');
      await manager.action('job-1', 'retry');
      await settle();
      answer(false);
      await failing;
      expect(manager.list()[0]).toMatchObject({ state: 'downloading', error: null });
    });
  });

  it('completes when every file of the stream is saved', async () => {
    const browser = fakeDownloads();
    const { manager } = streamManager();
    await settle();
    const saving = manager.onStreamEvent(ready);
    await settle();
    const video = browser.waiting[0]?.start() ?? 0;
    await settle();
    const audio = browser.waiting[1]?.start() ?? 0;
    await saving;
    for (const id of [video, audio]) {
      expect(states(manager)).toEqual({ 'job-1': 'downloading' });
      browser.finish(id);
      await manager.onBrowserDownloadChanged({ id, state: { current: 'complete' } });
    }
    expect(states(manager)).toEqual({ 'job-1': 'completed' });
  });

  it('does not take away the work of a stream that was started again', async () => {
    fakeDownloads();
    let recorded: () => void = () => undefined;
    const { manager, streams } = streamManager({
      recordHistory: () => new Promise<void>((done) => (recorded = done)),
    });
    await settle();
    await manager.action('job-1', 'cancel');
    await manager.action('job-1', 'retry');
    await settle();
    expect(streams.start).toHaveBeenCalledTimes(2);
    const released = streams.release.mock.calls.length;
    recorded(); // Only now is the first attempt filed away.
    await settle();
    expect(streams.release).toHaveBeenCalledTimes(released);
    expect(states(manager)).toEqual({ 'job-1': 'downloading' });
  });

  it('keeps a finished file when the user stops another one in the browser', async () => {
    const browser = fakeDownloads();
    const { manager } = streamManager();
    await settle();
    const saving = manager.onStreamEvent(ready);
    await settle();
    const video = browser.waiting[0]?.start() ?? 0;
    browser.finish(video);
    await settle();
    const audio = browser.waiting[1]?.start() ?? 0;
    await saving;
    await manager.onBrowserDownloadChanged({
      id: audio,
      state: { current: 'interrupted' },
      error: { current: 'USER_CANCELED' },
    });
    expect(states(manager)).toEqual({ 'job-1': 'cancelled' });
    expect([...browser.files]).toEqual([video]);
  });

  it('starts afresh when the worker stopped before every file was saved', async () => {
    const browser = fakeDownloads();
    const { manager } = streamManager();
    await settle();
    void manager.onStreamEvent(ready);
    await settle();
    browser.finish(browser.waiting[0]?.start() ?? 0);
    await settle();
    await new Promise((done) => setTimeout(done, 200)); // The queue is saved.

    const restarted = createManager({
      streams: { isActive: () => Promise.resolve(false) } as unknown as StreamCoordinator,
    });
    await restarted.load();
    expect(restarted.list()[0]).toMatchObject({
      state: 'queued',
      error: 'The stream download was interrupted.',
    });
  });

  it('keeps no part of a stream that is cancelled while its files are saved', async () => {
    const browser = fakeDownloads();
    const { manager, streams } = streamManager();
    await settle();
    const saving = manager.onStreamEvent(ready);
    await settle();
    const video = browser.waiting[0]?.start() ?? 0;
    browser.finish(video);
    await settle();
    expect(browser.waiting).toHaveLength(2);
    await manager.action('job-1', 'cancel');
    browser.waiting[1]?.start();
    await saving;
    await settle();
    expect(states(manager)).toEqual({ 'job-1': 'cancelled' });
    expect([...browser.files]).toEqual([]);
    expect(browser.items.size).toBe(0);
    expect(streams.release).toHaveBeenCalledWith('job-1');
  });
});

describe('downloads from private windows', () => {
  beforeEach(() => fakeBrowser.reset());

  /** Private windows are open until `close()`. */
  function privateDownloads(count = 1) {
    const browser = fakeDownloads();
    let open = true;
    const records = {
      recordHistory: vi.fn(() => Promise.resolve()),
      recordInventory: vi.fn(() => Promise.resolve()),
      notifyComplete: vi.fn(() => Promise.resolve()),
    };
    const manager = createManager({
      settings: () => ({
        ...DEFAULT_SETTINGS,
        downloads: { ...DEFAULT_SETTINGS.downloads, notifyOnComplete: true },
      }),
      privateWindowOpen: () => Promise.resolve(open),
      ...records,
    });
    manager.enqueue(numbered(count, { incognito: true }));
    const finish = async (id: number) => {
      browser.finish(id);
      await manager.onBrowserDownloadChanged({ id, state: { current: 'complete' } });
      await settle();
    };
    const closeWindows = async () => {
      open = false;
      await manager.forgetPrivate();
    };
    return { browser, manager, records, finish, closeWindows };
  }

  it('keeps the file, but no trace of the download outside the list of the private window', async () => {
    const { browser, manager, records, finish } = privateDownloads();
    await settle();
    const id = browser.waiting[0]?.start() ?? 0;
    await settle();
    await finish(id);
    expect(browser.files.has(id)).toBe(true);
    expect([...browser.items.values()]).toEqual([]);
    expect(records.recordHistory).not.toHaveBeenCalled();
    expect(records.recordInventory).not.toHaveBeenCalled();
    expect(records.notifyComplete).not.toHaveBeenCalled();
    // The browser can no longer show a file it does not list.
    expect(manager.list()).toMatchObject([{ state: 'completed', browserDownloadIds: [] }]);
  });

  it('takes failed attempts off the list of the browser as well', async () => {
    const { browser, manager } = privateDownloads();
    await settle();
    const id = browser.waiting[0]?.start() ?? 0;
    await settle();
    await manager.onBrowserDownloadChanged({
      id,
      state: { current: 'interrupted' },
      error: { current: 'SERVER_FORBIDDEN' },
    });
    await settle();
    expect(states(manager)).toEqual({ 'job-1': 'failed' });
    expect([...browser.items.values()]).toEqual([]);
  });

  it('forgets downloads with the last private window, running ones when they are done', async () => {
    const { browser, manager, finish, closeWindows } = privateDownloads(2);
    manager.enqueue(numbered(1, { id: 'ordinary' }));
    await settle();
    const [first = 0, second = 0] = browser.waiting.map((request) => request.start());
    await settle();
    await finish(first);
    expect(Object.keys(states(manager))).toEqual(['job-1', 'job-2', 'ordinary']);
    await closeWindows();
    expect(states(manager)).toEqual({ 'job-2': 'downloading', ordinary: 'downloading' });
    await finish(second);
    expect(states(manager)).toEqual({ ordinary: 'downloading' });
    expect(browser.files.has(second)).toBe(true);
  });
});
