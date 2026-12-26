import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { emptyCandidate, type MediaCandidate } from '../core/media/candidate';
import { classifyCandidate } from '../core/media/classify';
import type { DownloadJob } from '../core/download/types';
import type { StreamAnalysis } from '../core/media/types';
import { DEFAULT_SETTINGS } from '../core/settings/settings';
import { applyStreamAnalysis, applyStreamFailure } from '../core/streaming/apply';
import { analyzeHls, parseHlsPlaylist } from '../core/streaming/hls';
import { ext } from '../platform/browser';
import { buildLibrary, buildTabState, latestAddress, startDownloads } from './requests';
import { MemoryPersistence, TabStore, type PageStart } from './tab-store';

const NOW = 1_750_000_000_000;
let store: TabStore;

beforeEach(() => {
  fakeBrowser.reset();
  Object.assign(ext, { permissions: { contains: () => Promise.resolve(false) } });
  store = new TabStore(new MemoryPersistence(), {
    maxRecordsPerTab: 50,
    maxEarlierPerTab: 100,
    keepEarlier: () => true,
    maxTabs: 9,
    maxStoredBytes: 1_000_000,
    now: () => NOW,
    flushDelayMs: 0,
  });
});

const media = (url: string, overrides: Partial<MediaCandidate> = {}) => {
  const found = classifyCandidate({ ...emptyCandidate(url, 'dom'), ...overrides });
  if (found.kind !== 'media') throw new Error('expected media');
  return found;
};

let documents = 0;
/** Opens a page in a tab, with the files that MediaGrab finds on it. */
async function show(
  url: string,
  files: string[],
  page: Partial<PageStart> & { tab?: number } = {},
) {
  const { tab, ...overrides } = page;
  const tabId = tab ?? (await fakeBrowser.tabs.create({ url })).id ?? 0;
  if (tab != null) await fakeBrowser.tabs.update(tab, { url });
  store.startPage(tabId, {
    documentId: `doc-${++documents}`,
    pageUrl: url,
    pageTitle: new URL(url).pathname.slice(1),
    incognito: false,
    ...overrides,
  });
  store.ingest(
    tabId,
    files.map((file) => media(new URL(file, url).href, { domSource: 'video' })),
    0,
  );
  return tabId;
}
const stateOf = (tabId: number) => buildTabState(tabId, store, DEFAULT_SETTINGS);

describe('buildLibrary', () => {
  it('lists the media of open pages, and of those that their tabs showed before', async () => {
    const tab = await show('https://school.test/one', ['one.mp4']);
    store.updatePage(tab, {
      meta: { siteName: 'School', author: null, publisher: null, license: null, licenseUrl: null },
    });
    await show('https://school.test/two', ['two.mp4'], { tab });
    await show('https://private.test/', ['three.mp4'], { incognito: true });
    expect(buildLibrary(store)).toMatchObject([
      { filename: 'two.mp4', earlier: false, incognito: false, siteName: null },
      { filename: 'one.mp4', earlier: true, incognito: false, siteName: 'School' },
      { filename: 'three.mp4', earlier: false, incognito: true },
    ]);
  });
});

describe('buildTabState', () => {
  it('shows nothing of a page that the tab has left', async () => {
    const tab = await show('https://school.test/one', ['one.mp4']);
    expect(await stateOf(tab)).toMatchObject({ scanned: false, records: [{}] });
    store.updatePage(tab, { scanned: true });
    // It is loaded again, or another page follows whose address MediaGrab cannot see.
    store.leavePage(tab, store.get(tab)?.documentId ?? null);
    expect(await stateOf(tab)).toMatchObject({ scanned: false, records: [] });
  });

  it('says whether there is something to save on other pages of the site, or elsewhere', async () => {
    const tab = await show('https://school.test/one', ['one.mp4']);
    expect(await stateOf(tab)).toMatchObject({ elsewhere: null });
    const other = await show('https://films.test/', ['film.mp4']);
    expect(await stateOf(tab)).toMatchObject({ elsewhere: 'other' });
    await show('https://school.test/two', [], { tab });
    expect(await stateOf(tab)).toMatchObject({ elsewhere: 'site' });
    expect(await stateOf(other)).toMatchObject({ elsewhere: 'other' });
  });

  it('does not mention pictures, what the user hid, and private windows', async () => {
    const tab = await show('https://school.test/one', []);
    await show('https://school.test/photos', ['photo.jpg']);
    await show('https://school.test/private', ['private.mp4'], { incognito: true });
    const hidden = await show('https://school.test/hidden', ['hidden.mp4']);
    const ids = store.records(hidden).map((record) => record.id);
    store.setHidden(hidden, ids, true);
    expect(await stateOf(tab)).toMatchObject({ incognito: false, elsewhere: null });
    store.setHidden(hidden, ids, false);
    expect(await stateOf(tab)).toMatchObject({ elsewhere: 'site' });
  });
});

describe('startDownloads', () => {
  const PAGE = 'https://school.test/lesson';
  const STREAM = 'https://video.test/lesson.m3u8';
  const analysis: StreamAnalysis = {
    ...analyzeHls(
      parseHlsPlaylist(
        '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=9000,RESOLUTION=1280x720\nhigh.m3u8\n' +
          '#EXT-X-STREAM-INF:BANDWIDTH=2000,RESOLUTION=640x360\nlow.m3u8',
        STREAM,
      ),
    ),
    duration: 60,
  };
  let queued: DownloadJob[];
  let started: string[];
  let read: (tabId: number, mediaId: string) => Promise<unknown>;

  beforeEach(() => {
    queued = [];
    started = [];
    read = (tabId, mediaId) => {
      started.push(mediaId);
      store.updateRecord(tabId, mediaId, (record) => applyStreamAnalysis(record, analysis));
      return Promise.resolve();
    };
  });

  const start = (
    tabId: number,
    files: string[],
    choice: { videoId?: string; saveAs?: boolean } = {},
  ) =>
    startDownloads(
      files.map((file) => ({
        tabId,
        mediaId: store.records(tabId).find((record) => record.url.endsWith(file))?.id ?? file,
        variantUrl: null,
        stream: choice.videoId
          ? { videoId: choice.videoId, audioId: null, subtitleId: null }
          : null,
      })),
      choice.saveAs ?? false,
      {
        store,
        settings: DEFAULT_SETTINGS,
        now: () => NOW,
        newId: () => crypto.randomUUID(),
        language: 'en',
        read: (...stream) => read(...stream),
        jobs: () => queued,
        enqueue: (jobs) => queued.push(...jobs),
      },
    );

  it('reads a stream that nobody has looked at yet, and then downloads it', async () => {
    const tab = await show(PAGE, [STREAM]);
    const { jobs, errors } = await start(tab, [STREAM]);
    expect(errors).toEqual([]);
    expect(jobs).toMatchObject([
      { kind: 'stream', stream: { videoUri: 'https://video.test/high.m3u8' } },
    ]);
    expect(queued).toEqual(jobs);
    // What is known is not asked for again.
    await start(tab, [STREAM], { videoId: analysis.video[1]?.id ?? '' });
    expect(started).toHaveLength(1);
    expect(queued[1]?.stream?.videoUri).toBe('https://video.test/low.m3u8');
  });

  it('lets nothing wait for a stream that takes long to read', async () => {
    const tab = await show(PAGE, [
      STREAM,
      'https://video.test/slow.m3u8',
      'https://cdn.test/a.mp4',
    ]);
    let answer: () => void = () => undefined;
    const { read: quick } = { read };
    read = (tabId, mediaId) =>
      store.find(tabId, mediaId)?.url.includes('slow')
        ? new Promise<void>((done) => (answer = done)).then(() => quick(tabId, mediaId))
        : quick(tabId, mediaId);
    const all = start(tab, ['slow.m3u8', 'lesson.m3u8', 'a.mp4']);
    await new Promise((done) => setTimeout(done, 0));
    expect(queued.map((job) => job.url)).toEqual(['https://cdn.test/a.mp4', STREAM]);
    answer();
    expect((await all).jobs).toHaveLength(3);
  });

  it('says why a stream could not be read', async () => {
    const tab = await show(PAGE, [STREAM]);
    read = (tabId, mediaId) => {
      const failure = {
        reason: 'refused' as const,
        status: 403,
        origin: 'https://video.test',
        access: true,
        at: NOW,
      };
      store.updateRecord(tabId, mediaId, (record) => applyStreamFailure(record, failure, ''));
      return Promise.resolve();
    };
    const { jobs, errors } = await start(tab, [STREAM]);
    expect(jobs).toEqual([]);
    expect(errors[0]?.message).toContain('video.test refused the request (HTTP 403)');
  });

  it('gives files of one name different ones, also when some start later', async () => {
    const tab = await show(PAGE, ['https://a.test/clip.mp4', 'https://b.test/clip.mp4', STREAM]);
    store
      .records(tab)
      .forEach(({ id }) =>
        store.updateRecord(tab, id, (record) => ({ ...record, title: 'Welcome' })),
      );
    const { jobs } = await start(tab, ['a.test/clip.mp4', 'b.test/clip.mp4', STREAM]);
    expect(new Set(jobs.map((job) => job.filename)).size).toBe(3);
  });

  it('does not fetch the same thing twice at once', async () => {
    const tab = await show(PAGE, [STREAM, 'https://cdn.test/a.mp4', 'https://cdn.test/b.mp4']);
    await start(tab, ['a.mp4', STREAM]);
    expect(queued).toHaveLength(2);
    const again = await start(tab, ['a.mp4', 'b.mp4', STREAM]);
    expect(again.jobs.map((job) => job.url)).toEqual(['https://cdn.test/b.mp4']);
    expect(again.alreadyQueued).toHaveLength(2);
    expect(again.errors).toEqual([]);
    // Another quality is another file, and the user may want a second copy somewhere else.
    await start(tab, [STREAM], { videoId: analysis.video[1]?.id ?? '' });
    await start(tab, ['a.mp4'], { saveAs: true });
    expect(queued).toHaveLength(5);
  });

  it('downloads again what has finished or failed', async () => {
    const tab = await show(PAGE, ['https://cdn.test/a.mp4', 'https://cdn.test/b.mp4']);
    await start(tab, ['a.mp4', 'b.mp4']);
    queued = queued.map((job, index) => ({ ...job, state: index ? 'failed' : 'completed' }));
    const { jobs, alreadyQueued } = await start(tab, ['a.mp4', 'b.mp4']);
    expect(jobs).toHaveLength(2);
    expect(alreadyQueued).toEqual([]);
  });

  it('knows the address that a page has shown the media under since', async () => {
    const signed = (expires: number, file = 'one.mp4') =>
      `https://cdn.test/${file}?expires=${expires}&signature=x${expires}`;
    const tab = await show(PAGE, [signed(1_760_000_000), signed(1_760_000_000, 'two.mp4')]);
    const { jobs } = await start(tab, ['x1760000000']);
    const [job] = jobs;
    if (!job) throw new Error('expected a job');
    expect(latestAddress(job, store)).toBe(signed(1_760_000_000));
    await show(PAGE, [signed(1_770_000_000)], { tab });
    expect(latestAddress(job, store)).toBe(signed(1_770_000_000));
    // Another size of a picture is a file of its own.
    const other = { ...job, url: 'https://cdn.test/one-small.mp4' };
    expect(latestAddress(other, store)).toBe(other.url);
    store.removeTab(tab);
    expect(latestAddress(job, store)).toBe(job.url);
  });
});
