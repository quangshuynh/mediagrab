import { describe, expect, it, vi } from 'vitest';
import { groupAssets } from '../core/media/assets';
import { emptyCandidate, type MediaCandidate } from '../core/media/candidate';
import {
  classifyCandidate,
  type ClassifiedMedia,
  type ClassifyOptions,
} from '../core/media/classify';
import { recordId } from '../core/media/records';
import type { MediaRecord, StreamAnalysis } from '../core/media/types';
import { applyStreamAnalysis } from '../core/streaming/apply';
import { MemoryPersistence, TabStore, type PageStart, type TabStoreOptions } from './tab-store';

function classified(
  url: string,
  overrides: Partial<MediaCandidate> = {},
  options: ClassifyOptions = {},
): ClassifiedMedia {
  const result = classifyCandidate({ ...emptyCandidate(url, 'dom'), ...overrides }, options);
  if (result.kind !== 'media') throw new Error('expected media');
  return result;
}

function createStore(
  persistence = new MemoryPersistence(),
  clock = { now: 1000 },
  options: Partial<TabStoreOptions> = {},
) {
  const store = new TabStore(persistence, {
    maxRecordsPerTab: 5,
    maxEarlierPerTab: 3,
    maxTabs: 3,
    maxStoredBytes: 1_000_000,
    keepEarlier: () => true,
    now: () => clock.now,
    flushDelayMs: 0,
    ...options,
  });
  return { store, persistence, clock };
}

const page = (tabId: number, documentId = `doc-${tabId}`) => ({
  documentId,
  pageUrl: `https://site${tabId}.test/`,
  pageTitle: `Site ${tabId}`,
  incognito: false,
});

function streamAnalysis(uris: string[]): StreamAnalysis {
  return {
    protocol: 'hls',
    live: false,
    encrypted: false,
    encryption: null,
    duration: 3,
    video: uris.map((uri, index) => ({
      id: `v${index}`,
      type: 'video',
      label: `${index}`,
      uri,
      width: null,
      height: null,
      bitrate: null,
      codecs: null,
      mime: null,
      language: null,
      hasMuxedAudio: true,
      audioGroupId: null,
      estimatedSize: null,
      isDefault: index === 0,
    })),
    audio: [],
    subtitles: [],
  };
}

describe('TabStore', () => {
  it('keeps media isolated per tab', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.startPage(2, page(2));
    store.ingest(1, [classified('https://cdn.test/a.mp4')], 0);
    store.ingest(2, [classified('https://cdn.test/b.mp4')], 0);
    expect(store.records(1).map((r) => r.url)).toEqual(['https://cdn.test/a.mp4']);
    expect(store.records(2).map((r) => r.url)).toEqual(['https://cdn.test/b.mp4']);
    expect(store.records(1)[0]?.id).not.toBe(store.records(2)[0]?.id);
  });

  it('deduplicates repeated detections of the same media', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.ingest(
      1,
      [classified('https://cdn.test/a.mp4'), classified('https://cdn.test/a.mp4#t=5')],
      0,
    );
    store.ingest(1, [classified('https://cdn.test/a.mp4', { method: 'network' })], 0);
    expect(store.records(1)).toHaveLength(1);
    expect(store.records(1)[0]?.methods).toEqual(['dom', 'network']);
  });

  it('clears records when the tab navigates to a new document', () => {
    const { store } = createStore();
    store.startPage(1, page(1, 'doc-a'));
    store.ingest(1, [classified('https://cdn.test/old.mp4')], 0);
    store.startPage(1, { ...page(1, 'doc-b'), pageUrl: 'https://site1.test/next' });
    expect(store.records(1)).toEqual([]);
    expect(store.get(1)?.pageUrl).toBe('https://site1.test/next');
  });

  it('keeps records when the same document reports again', () => {
    const { store } = createStore();
    store.startPage(1, page(1, 'doc-a'));
    store.ingest(1, [classified('https://cdn.test/a.mp4')], 0);
    store.startPage(1, page(1, 'doc-a'));
    expect(store.records(1)).toHaveLength(1);
  });

  it('ignores late network responses for the previous route after an SPA navigation', () => {
    const { store, clock } = createStore();
    store.startPage(1, page(1, 'doc-a'));
    store.ingest(1, [classified('https://cdn.test/old.mp4')], 0);
    store.startPage(
      1,
      { ...page(1, 'doc-a'), pageUrl: 'https://site1.test/route-2' },
      { force: true },
    );
    clock.now += 500;
    store.ingest(1, [classified('https://cdn.test/old.mp4', { method: 'network' })], 0, {
      fromNetwork: true,
    });
    expect(store.records(1)).toEqual([]);
  });

  it('accepts media of the previous route again when the page itself shows it', () => {
    const { store, clock } = createStore();
    store.startPage(1, page(1, 'doc-a'));
    store.ingest(1, [classified('https://cdn.test/old.mp4')], 0);
    store.startPage(
      1,
      { ...page(1, 'doc-a'), pageUrl: 'https://site1.test/route-2' },
      { force: true },
    );
    clock.now += 500;
    store.ingest(1, [classified('https://cdn.test/old.mp4')], 0);
    expect(store.records(1)).toHaveLength(1);
  });

  it('accepts network detections of the previous route once the grace period has passed', () => {
    const { store, clock } = createStore();
    store.startPage(1, page(1, 'doc-a'));
    store.ingest(1, [classified('https://cdn.test/old.mp4')], 0);
    store.startPage(
      1,
      { ...page(1, 'doc-a'), pageUrl: 'https://site1.test/route-2' },
      { force: true },
    );
    clock.now += 10_000;
    store.ingest(1, [classified('https://cdn.test/old.mp4', { method: 'network' })], 0, {
      fromNetwork: true,
    });
    expect(store.records(1)).toHaveLength(1);
  });

  it('clears records on same-document (SPA) navigation when asked to', () => {
    const { store } = createStore();
    store.startPage(1, page(1, 'doc-a'));
    store.ingest(1, [classified('https://cdn.test/a.mp4')], 0);
    store.startPage(
      1,
      { ...page(1, 'doc-a'), pageUrl: 'https://site1.test/route-2' },
      { force: true },
    );
    expect(store.records(1)).toEqual([]);
  });

  it('bounds the number of records per tab, evicting the least recently seen', () => {
    const { store, clock } = createStore();
    store.startPage(1, page(1));
    for (let index = 0; index < 7; index++) {
      clock.now += 10;
      store.ingest(1, [classified(`https://cdn.test/${index}.jpg`)], 0);
    }
    const urls = store.records(1).map((r) => r.url);
    expect(urls).toHaveLength(5);
    expect(urls).not.toContain('https://cdn.test/0.jpg');
    expect(urls).toContain('https://cdn.test/6.jpg');
  });

  it('bounds the number of tracked tabs', () => {
    const { store, clock } = createStore();
    for (const tabId of [1, 2, 3, 4]) {
      clock.now += 10;
      store.startPage(tabId, page(tabId));
    }
    expect(store.tabIds().sort()).toEqual([2, 3, 4]);
  });

  it('removes a tab and its records when the tab closes', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.ingest(1, [classified('https://cdn.test/a.mp4')], 0);
    store.removeTab(1);
    expect(store.get(1)).toBeUndefined();
    expect(store.records(1)).toEqual([]);
  });

  it('expires records that have not been seen for longer than the retention period', () => {
    const { store, clock } = createStore();
    store.startPage(1, page(1));
    store.ingest(1, [classified('https://cdn.test/old.mp4')], 0);
    clock.now += 60_000;
    store.ingest(1, [classified('https://cdn.test/new.mp4')], 0);
    store.prune(30_000);
    expect(store.records(1).map((r) => r.url)).toEqual(['https://cdn.test/new.mp4']);
  });

  it('links an image thumbnail to the larger media it points to', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.ingest(
      1,
      [
        classified('https://cdn.test/full.jpg', { domSource: 'link' }),
        classified('https://cdn.test/thumb.jpg', {
          domSource: 'img',
          thumbnailOf: 'https://cdn.test/full.jpg',
        }),
      ],
      0,
    );
    const full = store.records(1).find((r) => r.url === 'https://cdn.test/full.jpg');
    expect(full?.thumbnailUrl).toBe('https://cdn.test/thumb.jpg');
  });

  it('takes an image off the list once it turns out to be a tracking pixel', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    const image = (url: string, width: number | null, height: number | null) =>
      classified(url, { domSource: 'img', width, height });
    // While images load, their size is not known.
    const pixel = 'https://stats.test/visit?id=7';
    const line = 'https://site1.test/line.png';
    store.ingest(1, [image(pixel, null, null), image(line, null, null)], 0);
    expect(store.records(1)).toHaveLength(2);
    store.ingest(1, [image(pixel, 1, 1), image(line, 1, 600)], 0);
    expect(store.records(1).map((record) => record.url)).toEqual([line]);
    // It does not come back when the page is scanned again.
    store.ingest(1, [image(pixel, 1, 1)], 0);
    expect(store.records(1)).toHaveLength(1);
    expect(store.get(1)?.diagnostics?.rejected).toEqual({ 'tracking-pixel': 2 });
  });

  it('represents segmented playback without a manifest as one unsupported item', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.ingest(1, [], 40);
    const records = store.records(1);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      capability: 'none',
      unsupported: { code: 'segmented-playback' },
    });
    store.ingest(1, [classified('https://cdn.test/master.m3u8')], 3);
    expect(store.records(1).map((r) => r.category)).toEqual(['stream']);
    expect(store.get(1)?.segmentCount).toBe(43);
  });

  it('restores state after a service worker restart', async () => {
    const persistence = new MemoryPersistence();
    const first = createStore(persistence).store;
    first.startPage(1, page(1));
    first.ingest(1, [classified('https://cdn.test/a.mp4')], 0);
    first.setHidden(1, [first.records(1)[0]?.id ?? ''], true);
    await first.flush();

    const restarted = createStore(persistence).store;
    await restarted.load();
    expect(restarted.records(1)).toHaveLength(1);
    expect(restarted.records(1)[0]?.hidden).toBe(true);
    expect(restarted.get(1)?.pageUrl).toBe('https://site1.test/');
  });

  it('drops persisted state for tabs that no longer exist', async () => {
    const persistence = new MemoryPersistence();
    const first = createStore(persistence).store;
    first.startPage(1, page(1));
    first.startPage(2, page(2));
    await first.flush();
    const restarted = createStore(persistence).store;
    await restarted.load(new Set([2]));
    expect(restarted.tabIds()).toEqual([2]);
  });

  it('notifies subscribers about the tab that changed', () => {
    const { store } = createStore();
    const changes: number[] = [];
    store.subscribe((tabId) => changes.push(tabId));
    store.startPage(4, page(4));
    store.ingest(4, [classified('https://cdn.test/a.mp4')], 0);
    expect(changes).toEqual([4, 4]);
  });
});

describe('TabStore storage', () => {
  const many = (name: string, count: number) =>
    Array.from({ length: count }, (_, index) =>
      classified(`https://cdn.test/${name}-${index}.mp4`),
    );
  const visit = (store: TabStore, tabId: number, name: string, count: number) => {
    const documentId = `${tabId}-${name}`;
    store.startPage(tabId, { ...page(tabId), documentId, pageUrl: `https://${name}.test/` });
    store.ingest(tabId, many(name, count), 0);
  };
  const stored = async (persistence: MemoryPersistence) =>
    Object.keys(await persistence.getAll()).sort();

  it('keeps within what the browser stores: earlier pages make room first, then old tabs', async () => {
    const { store, persistence, clock } = createStore(undefined, undefined, {
      maxRecordsPerTab: 50,
      maxEarlierPerTab: 50,
      maxStoredBytes: 50_000,
    });
    for (const tabId of [1, 2, 3]) {
      visit(store, tabId, 'before', 12);
      visit(store, tabId, 'now', 12);
      clock.now += 1000;
    }
    await store.flush();
    // The page before is gone from the tab that was used first, but not yet from the last.
    expect(store.earlier(1)).toEqual([]);
    expect(store.earlier(3)).toHaveLength(12);
    expect([1, 2, 3].map((tabId) => store.records(tabId).length)).toEqual([12, 12, 12]);

    visit(store, 3, 'now', 45);
    visit(store, 3, 'next', 45);
    await store.flush();
    expect(store.tabIds()).toEqual([2, 3]);
    expect(store.earlier(3)).toEqual([]);
    expect(store.records(3)).toHaveLength(45);
    expect(await stored(persistence)).toEqual(['tab:2', 'tab:3']);
  });

  it('writes again what could not be stored', async () => {
    const { store, persistence } = createStore();
    const set = vi.spyOn(persistence, 'set').mockRejectedValueOnce(new Error('full'));
    visit(store, 1, 'one', 1);
    await expect(store.flush()).rejects.toThrow('full');
    visit(store, 2, 'two', 1);
    await store.flush();
    expect(set).toHaveBeenCalledTimes(2);
    expect(await stored(persistence)).toEqual(['tab:1', 'tab:2']);
  });

  it('reads a stream again whose check ended with the service worker', async () => {
    const { store, persistence } = createStore();
    const check = (tabId: number, state: 'analyzing' | 'failed') => {
      const [{ id }] = store.records(tabId) as [MediaRecord];
      store.updateRecord(tabId, id, (record) => ({
        ...record,
        stream: record.stream && { ...record.stream, state },
      }));
    };
    const stream = [classified('https://cdn.test/master.m3u8')];
    for (const tabId of [1, 2, 3]) {
      store.startPage(tabId, page(tabId));
      store.ingest(tabId, stream, 0);
      check(tabId, tabId === 2 ? 'failed' : 'analyzing');
    }
    store.startPage(3, { ...page(3, 'next'), pageUrl: 'https://site3.test/next' });
    await store.flush();
    const { store: restarted } = createStore(persistence);
    await restarted.load();
    const states = (records: MediaRecord[]) => records.map((record) => record.stream?.state);
    expect(states(restarted.records(1))).toEqual(['pending']);
    expect(states(restarted.records(2))).toEqual(['failed']);
    expect(states(restarted.earlier(3))).toEqual(['pending']);
  });

  it('ignores what it cannot read', async () => {
    const persistence = new MemoryPersistence();
    await persistence.set({ 'tab:1': '{', 'tab:2': 'null', 'tab:3': '{"tabId":3}' });
    const { store } = createStore(persistence);
    await store.load();
    expect(store.tabIds()).toEqual([]);
    expect(await stored(persistence)).toEqual([]);
  });

  it('keeps only so much of the files that are written into a page', () => {
    const { store } = createStore(undefined, undefined, { maxRecordsPerTab: 50 });
    const picture = (index: number) =>
      classified(`data:image/png;base64,${String(index).repeat(200_000)}`, { domSource: 'img' });
    store.startPage(1, page(1));
    store.ingest(1, [classified('https://cdn.test/a.mp4')], 0);
    for (let index = 0; index < 9; index += 1) {
      store.ingest(1, [picture(index), picture(index + 10)], 0);
    }
    const size = store.records(1).reduce((sum, record) => sum + record.url.length, 0);
    expect(size).toBeLessThan(2.1 * 1024 * 1024);
    expect(size).toBeGreaterThan(1.5 * 1024 * 1024);
    expect(store.records(1).some((record) => record.category === 'video')).toBe(true);
  });

  it('gives up what is written into the page, not the files beside it', () => {
    const { store } = createStore(undefined, undefined, { maxRecordsPerTab: 50 });
    const written = (letter: string, length: number) =>
      `data:image/png;base64,${letter.repeat(length)}`;
    const names = () => store.records(1).map((record) => record.filename);
    store.startPage(1, page(1));
    const files = ['one.mp4', 'two.mp4', 'three.mp4', 'talk.mp3', 'photo.jpg'];
    // Posters that the page has made itself, of which two fit.
    const posters = [written('A', 900_000), written('B', 950_000), written('C', 700_000)];
    store.ingest(
      1,
      files.map((name, index) =>
        classified(`https://cdn.test/${name}`, { thumbnailUrl: posters[index] ?? null }),
      ),
      0,
    );
    expect(names()).toEqual(files);
    expect(store.records(1).map((record) => record.thumbnailUrl?.length ?? 0)).toEqual([
      posters[0]?.length,
      0,
      posters[2]?.length,
      0,
      0,
    ]);

    // Pictures that are written into it make room among themselves, the longest first.
    const pictures = [written('D', 200_000), written('E', 250_000), written('F', 230_000)];
    store.ingest(
      1,
      pictures.map((url) => classified(url, { domSource: 'img', width: 300, height: 200 })),
      0,
    );
    expect(names().slice(0, files.length)).toEqual(files);
    expect(store.records(1).filter((record) => record.thumbnailUrl)).toHaveLength(1);
    expect(names()).toHaveLength(files.length + pictures.length);
    store.ingest(
      1,
      ['G', 'H', 'I', 'J', 'K', 'L', 'M'].map((letter, index) =>
        classified(written(letter, 240_000 + index), { domSource: 'img', width: 300, height: 200 }),
      ),
      0,
    );
    expect(names().slice(0, files.length)).toEqual(files);
    expect(store.records(1).some((record) => record.url === pictures[0])).toBe(true);
    expect(store.records(1).some((record) => record.url === pictures[1])).toBe(false);
  });
});

describe('TabStore players', () => {
  it('replaces a player with the media file its element loads', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.ingest(
      1,
      [
        classified('https://site.test/lesson', {
          domSource: 'video',
          elementKey: 'm1',
          player: { started: false, encrypted: false, mediaSource: false, audio: false },
        }),
      ],
      0,
    );
    expect(store.records(1).map((record) => record.player?.kind)).toEqual(['element']);
    store.ingest(
      1,
      [classified('https://cdn.site.test/lesson.mp4', { domSource: 'video', elementKey: 'm1' })],
      0,
    );
    expect(store.records(1).map((record) => [record.url, record.player])).toEqual([
      ['https://cdn.site.test/lesson.mp4', null],
    ]);
  });
});

describe('TabStore players that are fed by a script', () => {
  it('stay beside the stream that their page names for them', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    const player = classified('blob:https://site1.test/one', {
      domSource: 'video',
      elementKey: 'm1',
      play: 1,
      title: 'Lesson 1',
      player: { started: true, encrypted: false, mediaSource: true, audio: false },
    });
    const named = classified('https://cdn.test/lesson-1/master.m3u8', {
      domSource: 'source',
      elementKey: 'm1',
      play: 1,
    });
    // The two are not always reported together.
    store.ingest(1, [player, named], 0);
    store.ingest(1, [named], 0);
    const [first, second] = store.records(1);
    expect(store.records(1)).toHaveLength(2);
    expect(second).toMatchObject({ title: 'Lesson 1', shownBy: { by: 'page' } });
    expect(second?.shownBy?.players).toEqual([first?.id]);
  });
});

describe('TabStore embedded players', () => {
  const address = 'https://player.video.test/embed/1';
  /** What the page around a player knows about it. */
  const embed = (title: string | null, url = address) =>
    classified(url, {
      domSource: 'iframe',
      title,
      player: { started: null, encrypted: false, mediaSource: false, audio: false },
    });
  /** What the player's own frame reports. */
  const inside = (overrides: Partial<MediaCandidate> = {}, documentTitle = '') => {
    const frameUrl = overrides.frameUrl ?? address;
    return classified(
      'blob:https://player.video.test/0b9c1f2e',
      {
        domSource: 'video',
        elementKey: 'm1',
        frameUrl,
        width: 640,
        height: 360,
        duration: 61,
        player: { started: true, encrypted: false, mediaSource: true, audio: false },
        ...overrides,
      },
      { documentUrl: frameUrl, documentTitle },
    );
  };
  const stream = () =>
    classified('https://cdn.video.test/hls/master.m3u8', { method: 'network', frameUrl: address });
  /** The records after the reports have arrived one by one, in this order. */
  const after = (...reports: ClassifiedMedia[]) => {
    const { store } = createStore();
    store.startPage(1, page(1));
    for (const report of reports) store.ingest(1, [report], 0);
    return store.records(1);
  };

  it('lists a player once when its own frame reports it as well', () => {
    const lesson = embed('Lesson 1: Welcome');
    for (const reports of [
      [lesson, inside()],
      [inside(), lesson],
      [lesson, inside({ duration: null }), lesson, inside()],
    ]) {
      expect(after(...reports)).toMatchObject([
        {
          url: address,
          title: 'Lesson 1: Welcome',
          width: 640,
          height: 360,
          duration: 61,
          player: { kind: 'embed', started: true, mediaSource: true },
        },
      ]);
    }
  });

  it('shows the title that the provider gives the video', () => {
    // The address changes when the player starts by itself: the video is the same.
    const frameUrl = 'https://www.youtube-nocookie.com/embed/jNQXAC9IVRw?autoplay=1';
    const outer = embed('YouTube video player', 'https://www.youtube.com/embed/jNQXAC9IVRw');
    const inner = inside({ frameUrl }, 'Me at the zoo - YouTube');
    for (const reports of [
      [outer, inner],
      [inner, outer],
      [outer, inner, outer],
    ]) {
      expect(after(...reports)).toMatchObject([
        {
          title: 'Me at the zoo',
          provider: 'youtube',
          unsupported: { code: 'official-download' },
          player: { kind: 'embed', watchUrl: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' },
        },
      ]);
    }
  });

  it('says that a player is protected once its frame knows', () => {
    const player = { started: true, encrypted: true, mediaSource: true, audio: false };
    expect(after(embed('Lesson 1'), inside({ player }))).toMatchObject([
      { unsupported: { code: 'encrypted' }, player: { kind: 'embed', encrypted: true } },
    ]);
  });

  it('names a stream after the embedded player that plays it, whoever reports first', () => {
    const lesson = embed('Lesson 1: Welcome');
    const player = inside({ title: 'Main clip' });
    for (const reports of [
      [lesson, player, stream()],
      [player, stream(), lesson],
      [stream(), player, lesson],
    ]) {
      const found = after(...reports).find((record) => record.category === 'stream');
      expect(found?.title).toBe('Lesson 1: Welcome');
    }
  });

  it('lists the file that an embedded player plays instead of the player', () => {
    const lesson = embed('Lesson 1: Welcome');
    const file = classified('https://cdn.video.test/a8f3.mp4', {
      domSource: 'video',
      elementKey: 'm1',
      frameUrl: address,
    });
    for (const reports of [
      [lesson, file],
      [file, lesson],
      [lesson, inside(), file],
    ]) {
      expect(after(...reports)).toMatchObject([
        { url: 'https://cdn.video.test/a8f3.mp4', title: 'Lesson 1: Welcome', player: null },
      ]);
    }
  });

  it('keeps players apart that belong to other frames or to the page itself', () => {
    const elsewhere = inside({ frameUrl: 'https://player.video.test/embed/2' });
    const own = inside({ frameUrl: null });
    expect(after(embed('Lesson 1'), elsewhere, own)).toHaveLength(3);
  });
});

describe('TabStore players in frames with one address', () => {
  // The page around them tells each what to play, for example by a message.
  const address = 'https://player.video.test/embed.html';
  const embed = (title: string | null) =>
    classified(address, {
      domSource: 'iframe',
      title,
      player: { started: null, encrypted: false, mediaSource: false, audio: false },
    });
  /** What the first media element in one of the frames plays. */
  const inFrame = (url: string, documentId: string, more: Partial<MediaCandidate> = {}) =>
    classified(url, { elementKey: 'm1', play: 1, frameUrl: address, documentId, ...more });
  const file = (lesson: number, documentId: string) =>
    inFrame(`https://cdn.video.test/lesson-${lesson}.mp4`, documentId, { domSource: 'video' });
  const streams = (lesson: number, documentId: string) => [
    inFrame(`blob:https://player.video.test/${lesson}`, documentId, {
      domSource: 'video',
      title: `Lesson ${lesson}`,
      player: { started: true, encrypted: false, mediaSource: true, audio: false },
    }),
    inFrame(`https://cdn.video.test/lesson-${lesson}/master.m3u8`, documentId, {
      method: 'resource-timing',
      requestedAt: 1000,
    }),
  ];
  const entries = (store: TabStore) =>
    groupAssets(store.records(1)).assets.map(({ primary, player, alternatives, parts }) => ({
      file: primary.url.split('/').slice(3).join('/'),
      title: primary.title,
      player: player?.title ?? null,
      beneath: [...alternatives, ...parts].length,
    }));
  const open = (...reports: ClassifiedMedia[][]) => {
    const { store } = createStore(undefined, undefined, { maxRecordsPerTab: 20 });
    store.startPage(1, page(1));
    for (const report of reports) store.ingest(1, report, 0);
    return store;
  };

  it('does not take their files for formats of one video', () => {
    const store = open([file(1, 'frame-1')], [file(2, 'frame-2')]);
    expect(entries(store)).toMatchObject([
      { file: 'lesson-1.mp4', beneath: 0 },
      { file: 'lesson-2.mp4', beneath: 0 },
    ]);
  });

  it('ties each stream to the player that shows it', () => {
    const store = open(streams(1, 'frame-1'), streams(2, 'frame-2'));
    const lesson = (number: number) => ({
      file: `lesson-${number}/master.m3u8`,
      title: `Lesson ${number}`,
      player: `Lesson ${number}`,
      beneath: 0,
    });
    expect(entries(store)).toEqual([lesson(1), lesson(2)]);
  });

  it('joins only one of them with what the page around them says', () => {
    for (const reports of [
      [[embed(null)], streams(1, 'frame-1'), streams(2, 'frame-2')],
      [streams(1, 'frame-1'), streams(2, 'frame-2'), [embed(null)]],
      [streams(1, 'frame-1'), [embed(null)], streams(2, 'frame-2'), streams(1, 'frame-1')],
    ]) {
      const store = open(...reports);
      expect(entries(store)).toMatchObject([
        { file: 'lesson-1/master.m3u8', title: 'Lesson 1', player: 'Lesson 1' },
        { file: 'lesson-2/master.m3u8', title: 'Lesson 2', player: 'Lesson 2' },
      ]);
    }
  });

  it('forgets a player with its frame, and knows the one that takes its place', () => {
    const store = open([embed('Lesson')], streams(1, 'frame-1'));
    expect(entries(store)).toMatchObject([{ title: 'Lesson', player: 'Lesson' }]);
    store.leavePage(1, 'frame-1');
    store.ingest(1, streams(2, 'frame-2'), 0);
    // What it had shown stays, as it was found on this page.
    expect(entries(store)).toMatchObject([
      { file: 'lesson-1/master.m3u8', title: 'Lesson', player: null },
      { file: 'lesson-2/master.m3u8', title: 'Lesson', player: 'Lesson' },
    ]);
    const plain = open(streams(1, 'frame-1'));
    plain.acceptDetector(1, 'frame-1', { origin: 'https://player.video.test', automatic: true });
    plain.leavePage(1, 'frame-1');
    expect(plain.records(1).map(({ url }) => url)).toEqual([
      'https://cdn.video.test/lesson-1/master.m3u8',
    ]);
    expect(plain.detectors(1)).toEqual({});
  });

  describe('when the page opens the next lesson', () => {
    const lessons = [
      { file: 'lesson-1/master.m3u8', title: 'Lesson 1', player: null },
      { file: 'lesson-2/master.m3u8', title: 'Lesson 2', player: 'Lesson 2' },
    ];

    it('names it as the page does, in a new frame', () => {
      const [first, second] = [streams(1, 'frame-1'), streams(2, 'frame-2')];
      for (const next of [
        [[embed('Lesson 2')], second],
        [second, [embed('Lesson 2')]],
        // The page is a little late.
        [[embed('Lesson 1')], second, [embed('Lesson 2')]],
      ]) {
        const store = open([embed('Lesson 1')], first);
        store.leavePage(1, 'frame-1');
        for (const report of next) store.ingest(1, report, 0);
        expect(entries(store)).toMatchObject(lessons);
      }
    });

    it('does not take over what the frame before had told of its player', () => {
      const [player] = streams(1, 'frame-1');
      if (!player?.player) throw new Error('No player');
      const store = open(
        [embed('Lesson 1')],
        [
          {
            ...player,
            player: { ...player.player, encrypted: true },
            duration: 61,
            width: 640,
            height: 360,
            thumbnailUrl: 'https://cdn.video.test/lesson-1.jpg',
          },
        ],
      );
      const known = { duration: 61, player: { encrypted: true } };
      expect(store.records(1)).toMatchObject([known]);
      store.leavePage(1, 'frame-1');
      store.ingest(1, [embed('Lesson 1')], 0);
      expect(store.records(1)).toMatchObject([known]);
      store.ingest(1, streams(2, 'frame-2').slice(0, 1), 0);
      expect(store.records(1)).toMatchObject([
        {
          title: 'Lesson 1',
          duration: null,
          width: null,
          height: null,
          thumbnailUrl: null,
          unsupported: { code: 'embedded-player' },
          player: { started: true, encrypted: false },
        },
      ]);
    });

    it('keeps one entry for each when their frames differ in the address', () => {
      const other = 'https://player.video.test/embed.html?lesson=2';
      const store = open([embed('Lesson 1')], streams(1, 'frame-1'));
      store.leavePage(1, 'frame-1');
      const second = classified(other, {
        domSource: 'iframe',
        title: 'Lesson 2',
        player: { started: null, encrypted: false, mediaSource: false, audio: false },
      });
      store.ingest(1, [second], 0);
      store.ingest(
        1,
        streams(2, 'frame-2').map((found) => ({ ...found, frameUrl: other })),
        0,
      );
      expect(entries(store)).toMatchObject([
        { title: 'Lesson 1', player: 'Lesson 1' },
        { title: 'Lesson 2', player: 'Lesson 2' },
      ]);
    });

    it('and in the same frame, whose former lesson keeps its name', () => {
      for (const titleFirst of [true, false]) {
        const { store, clock } = createStore();
        store.startPage(1, page(1));
        store.ingest(1, [embed('Lesson 1')], 0);
        store.ingest(1, streams(1, 'frame'), 0);
        clock.now += 60_000;
        const later = streams(2, 'frame').map((found) => ({
          ...found,
          playback: 'player:frame#m1-2',
          requestedAt: found.requestedAt == null ? null : clock.now,
        }));
        const next = titleFirst ? [[embed('Lesson 2')], later] : [later, [embed('Lesson 2')]];
        for (const report of next) {
          clock.now += 500;
          store.ingest(1, report, 0);
        }
        expect(entries(store)).toMatchObject(lessons);
      }
    });

    it('goes by the title that comes later while that is still the same lesson', () => {
      const store = open([embed('Loading')], streams(1, 'frame-1'), [embed('Lesson 1')]);
      expect(entries(store)).toMatchObject([{ title: 'Lesson 1', player: 'Lesson 1' }]);
    });
  });
});

describe('TabStore stream names', () => {
  const stream = () => classified('https://cdn.site.test/hls/master.m3u8', { method: 'network' });
  const mediaSourcePlayer = (elementKey: string, title: string | null) =>
    classified(`blob:https://site1.test/${elementKey}`, {
      domSource: 'video',
      elementKey,
      title,
      player: { started: true, encrypted: false, mediaSource: true, audio: false },
    });
  const streamTitle = (store: TabStore) =>
    store.records(1).find((record) => record.category === 'stream')?.title;

  it('keeps the name when the page already names the next video in the same player', () => {
    const { store, clock } = createStore();
    store.startPage(1, page(1));
    const plays = (lesson: number, title: string) => ({
      ...mediaSourcePlayer('m1', title),
      playback: `player:top#m1-${lesson}`,
    });
    const asked = (lesson: number) =>
      classified(`https://cdn.site.test/lesson-${lesson}/master.m3u8`, {
        method: 'resource-timing',
        elementKey: 'm1',
        play: lesson,
        requestedAt: clock.now,
      });
    const titles = () =>
      store.records(1).flatMap(({ category, title }) => (category === 'stream' ? [title] : []));
    store.ingest(1, [plays(1, 'Loading'), asked(1)], 0);
    clock.now += 2000;
    store.ingest(1, [plays(1, 'Lesson 1')], 0);
    expect(titles()).toEqual(['Lesson 1']);
    clock.now += 60_000;
    store.ingest(1, [plays(1, 'Lesson 2')], 0);
    expect(titles()).toEqual(['Lesson 1']);
    clock.now += 500;
    store.ingest(1, [plays(2, 'Lesson 2'), asked(2)], 0);
    expect(titles()).toEqual(['Lesson 1', 'Lesson 2']);
  });

  it('takes the name back when another player may have asked for the stream as well', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    const asked = (elementKey: string | null) =>
      classified('https://cdn.site.test/hls/master.m3u8', {
        method: 'resource-timing',
        elementKey,
        play: elementKey ? 1 : null,
      });
    const player = (elementKey: string, title: string) => ({
      ...mediaSourcePlayer(elementKey, title),
      playback: `player:top#${elementKey}-1`,
    });
    // The clip begins first. The lesson's player is made once its playlist is there.
    store.ingest(1, [player('m1', 'Clip'), asked('m1')], 0);
    expect(streamTitle(store)).toBe('Clip');
    store.ingest(1, [player('m2', 'Lesson 1'), asked(null)], 0);
    const [clip, stream, lesson] = store.records(1);
    expect(stream).toMatchObject({ title: null, shownBy: { by: null } });
    expect(stream?.shownBy?.players).toEqual([clip?.id, lesson?.id]);
  });

  it('names an unnamed stream after the titled Media Source player on the page', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.ingest(1, [stream()], 0);
    expect(streamTitle(store)).toBeNull();
    store.ingest(1, [mediaSourcePlayer('m1', 'Lesson 1: Welcome')], 0);
    expect(streamTitle(store)).toBe('Lesson 1: Welcome');
  });

  it('leaves the stream unnamed when players disagree or have no title of their own', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.ingest(1, [stream(), mediaSourcePlayer('m1', null)], 0);
    expect(streamTitle(store)).toBeNull();
    store.ingest(1, [mediaSourcePlayer('m2', 'Preview'), mediaSourcePlayer('m3', 'Lesson')], 0);
    expect(streamTitle(store)).toBeNull();
  });
});

describe('TabStore players that go on to the next video', () => {
  const stream = (name: string) =>
    classified(`https://cdn.site.test/${name}/master.m3u8`, { method: 'network' });
  const playing = (source: string, title: string) =>
    classified(`blob:https://site1.test/${source}`, {
      domSource: 'video',
      elementKey: 'm1',
      title,
      player: { started: true, encrypted: false, mediaSource: true, audio: false },
    });

  it('gives each stream the title it was played under', () => {
    const { store, clock } = createStore();
    store.startPage(1, page(1));
    const report = (...items: ClassifiedMedia[]) => {
      clock.now += 1000;
      store.ingest(1, items, 0);
    };
    report(stream('one'));
    report(playing('1', 'Lesson 1'));
    // The browser requests the next stream before the page is looked at again.
    report(stream('two'));
    report(playing('2', 'Lesson 2'));
    expect(store.records(1).map((record) => [record.url, record.title])).toEqual([
      ['https://cdn.site.test/one/master.m3u8', 'Lesson 1'],
      ['blob:https://site1.test/2', 'Lesson 2'],
      ['https://cdn.site.test/two/master.m3u8', 'Lesson 2'],
    ]);
    // The same video, renamed.
    report(playing('2', 'Lesson 2: Recap'));
    expect(store.records(1).map((record) => record.title)).toEqual([
      'Lesson 1',
      'Lesson 2: Recap',
      'Lesson 2: Recap',
    ]);
  });

  describe('with what each of them asked for', () => {
    const asked = (lesson: number) =>
      classified(`https://cdn.site.test/${lesson}/master.m3u8`, {
        method: 'resource-timing',
        elementKey: 'm1',
        play: lesson,
      });
    const plays = (lesson: number, more: Partial<MediaCandidate>) =>
      classified(`blob:https://site1.test/${lesson}`, {
        domSource: 'video',
        elementKey: 'm1',
        play: lesson,
        player: { started: true, encrypted: false, mediaSource: true, audio: false },
        ...more,
      });
    const second = (store: TabStore) =>
      store.records(1).find((record) => record.url === asked(2).url);

    it('does not compare a stream with the length of the video before', () => {
      const { store } = createStore();
      store.startPage(1, page(1));
      store.ingest(1, [asked(1), plays(1, { title: 'Lesson 1', duration: 600 })], 0);
      // The second waits for a click, so that its length is not known to the player yet.
      store.ingest(1, [asked(2), plays(2, { title: 'Lesson 2' })], 0);
      store.updateRecord(1, second(store)?.id ?? '', (record) =>
        applyStreamAnalysis(record, { ...streamAnalysis([]), duration: 900 }),
      );
      expect(second(store)).toMatchObject({ title: 'Lesson 2', shownBy: { by: 'page' } });
    });

    it('takes a name that comes a little later, also for a stream loaded in advance', () => {
      const { store, clock } = createStore();
      store.startPage(1, page(1));
      store.ingest(1, [asked(1), plays(1, { title: 'Lesson 1' })], 0);
      store.ingest(1, [classified(asked(2).url, { method: 'network' })], 0);
      clock.now += 60_000;
      store.ingest(1, [asked(2), plays(2, { title: 'Lesson 1' })], 0);
      clock.now += 1000;
      store.ingest(1, [plays(2, { title: 'Lesson 2' })], 0);
      expect(second(store)?.title).toBe('Lesson 2');
      // Much later it is the name of the next one.
      clock.now += 60_000;
      store.ingest(1, [plays(2, { title: 'Lesson 3' })], 0);
      expect(second(store)?.title).toBe('Lesson 2');
    });

    it('takes it for a video that an embedded player comes back to, too', () => {
      const { store, clock } = createStore();
      store.startPage(1, page(1));
      // Its frame does not know that the page around it has gone on since.
      const requestedAt = clock.now;
      clock.now += 60_000;
      const again = classified(asked(2).url, {
        method: 'resource-timing',
        elementKey: 'm1',
        play: 2,
        requestedAt,
        requestedAgainAt: clock.now,
      });
      store.ingest(1, [again, plays(2, { title: 'Lesson 1' })], 0);
      clock.now += 1000;
      store.ingest(1, [plays(2, { title: 'Lesson 2' })], 0);
      expect(second(store)?.title).toBe('Lesson 2');
    });
  });
});

describe('TabStore stream parts', () => {
  const master = 'https://cdn.site.test/hls/master.m3u8?token=a';
  const rendition = (name: string) => `https://cdn.site.test/hls/${name}/index.m3u8?token=a`;
  const analysis = streamAnalysis;

  it('lists the rendition playlists of an analysed master once, as that stream', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.ingest(
      1,
      [master, rendition('v0'), rendition('v1')].map((url) => classified(url)),
      0,
    );
    expect(store.records(1)).toHaveLength(3);
    const id = store.records(1).find((record) => record.url === master)?.id ?? '';
    store.updateRecord(1, id, (record) =>
      applyStreamAnalysis(record, analysis([rendition('v0'), rendition('v1')])),
    );
    expect(store.records(1).map((record) => record.url)).toEqual([master]);
    // A player that switches quality later fetches the rendition again.
    store.ingest(1, [classified(rendition('v1'), { method: 'network' })], 0);
    expect(store.records(1).map((record) => record.url)).toEqual([master]);
    expect(store.get(1)?.diagnostics?.rejected).toEqual({ 'stream-part': 3 });
  });

  it('does not list the still pictures that a stream offers for seeking', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.ingest(1, [classified(master), classified(rendition('iframes'))], 0);
    const id = store.records(1).find((record) => record.url === master)?.id ?? '';
    store.updateRecord(1, id, (record) =>
      applyStreamAnalysis(record, {
        ...analysis([rendition('v0')]),
        previews: [rendition('iframes')],
      }),
    );
    expect(store.records(1).map((record) => record.url)).toEqual([master]);
  });

  it('knows the renditions of a stream when their addresses are signed anew for each request', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    const signed = (host: string, name: string, signature: string) =>
      `https://${host}/${name}9cPNwodVhVASUVOH5uPZz/rendition.m3u8?cdn=${host}&route=${host}-1&signature=${signature}`;
    // What the player fetched, and what the analysed answer of the server names.
    store.ingest(1, [classified(master), classified(signed('a.cdn.test', 'v0', 'one'))], 0);
    const id = store.records(1).find((record) => record.url === master)?.id ?? '';
    const answer = ['v0', 'v1'].map((name) => signed('b.cdn.test', name, 'two'));
    store.updateRecord(1, id, (record) => applyStreamAnalysis(record, analysis(answer)));
    expect(store.records(1).map((record) => record.url)).toEqual([master]);
    store.ingest(1, [classified(signed('c.cdn.test', 'v0', 'three'))], 0);
    expect(store.records(1).map((record) => record.url)).toEqual([master]);
  });

  it('tells streams apart that differ only in their parameters', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    const playlist = (query: string) => `https://site1.test/api/playlist.m3u8?${query}`;
    store.ingest(1, [classified(playlist('video=1')), classified(playlist('video=2'))], 0);
    for (const video of [1, 2]) {
      const id = store.records(1).find((record) => record.url.endsWith(`video=${video}`))?.id ?? '';
      store.updateRecord(1, id, (record) =>
        applyStreamAnalysis(record, analysis([playlist(`video=${video}&q=720`)])),
      );
    }
    expect(store.records(1)).toHaveLength(2);
  });

  it('keeps single playlists apart that differ only in their parameters', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    const playlist = (video: number) =>
      `https://cdn.test/9cPNwodVhVASUVOH5uPZz/media.m3u8?video=${video}`;
    store.ingest(1, [classified(playlist(1)), classified(playlist(2))], 0);
    for (const video of [1, 2]) {
      const id = store.records(1).find((record) => record.url === playlist(video))?.id ?? '';
      store.updateRecord(1, id, (record) =>
        applyStreamAnalysis(record, analysis([playlist(video)])),
      );
    }
    expect(store.records(1)).toHaveLength(2);
  });

  it('does not take the renditions of another video for those of an analysed stream', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    const playlist = (name: string, video: number) =>
      `https://cdn.test/api/${name}.m3u8?video=${video}`;
    store.ingest(1, [classified(playlist('master', 1)), classified(playlist('low', 2))], 0);
    const id = store.records(1).find((r) => r.url === playlist('master', 1))?.id ?? '';
    store.updateRecord(1, id, (record) =>
      applyStreamAnalysis(record, analysis([playlist('low', 1), playlist('high', 1)])),
    );
    expect(store.records(1).map((record) => record.url)).toContain(playlist('low', 2));
  });

  it('lists a stream once when the page loads its master playlist again', () => {
    const { store, clock } = createStore();
    store.startPage(1, page(1));
    const analyse = (url: string) => {
      const id = store.records(1).find((record) => record.url === url)?.id ?? '';
      store.updateRecord(1, id, (record) =>
        applyStreamAnalysis(record, analysis([rendition('v0'), rendition('v1')])),
      );
    };
    store.ingest(1, [classified(master, { title: 'Lesson 1' })], 0);
    analyse(master);
    clock.now += 1000;
    const again = 'https://cdn.site.test/hls/master.m3u8?token=b';
    store.ingest(1, [classified(again, { method: 'network' })], 0);
    analyse(again);
    // The later address counts: the token of the earlier one may have expired.
    expect(store.records(1).map(({ url, title }) => [url, title])).toEqual([[again, 'Lesson 1']]);
  });

  it('keeps a media playlist analysed on its own', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.ingest(1, [classified(rendition('v0'))], 0);
    const [record] = store.records(1);
    store.updateRecord(1, record?.id ?? '', (current) =>
      applyStreamAnalysis(current, analysis([rendition('v0')])),
    );
    expect(store.records(1)).toHaveLength(1);
  });
});

describe('TabStore pieces of a stream', () => {
  const fetched = (name: string, size = 300_000) =>
    classified(`https://cdn.test/${name}`, {
      method: 'network',
      requestType: 'xmlhttprequest',
      size,
    });
  const manifest = () => classified('https://cdn.test/bbb.mpd', { method: 'network' });
  const player = () =>
    classified('blob:https://site1.test/1', {
      domSource: 'video',
      elementKey: 'm1',
      player: { started: true, encrypted: false, mediaSource: true, audio: false },
    });
  // Numbered pieces of the picture, and the header of the sound.
  const pieces = () => [
    ...['v_640_1.m4v', 'v_640_2.m4v', 'v_1280_3.m4v'].map((name) => fetched(name)),
    fetched('a_0.m4a', 633),
  ];
  const listed = (store: TabStore) =>
    store
      .records(1)
      .map((record) => record.url)
      .filter((url) => url.startsWith('https://cdn.test/') && url !== manifest().url);

  it('does not list what the player of a known stream fetches piece by piece', () => {
    for (const order of [
      [manifest(), player(), ...pieces()],
      [...pieces(), player(), manifest()],
    ]) {
      const { store } = createStore();
      store.startPage(1, page(1));
      for (const item of order) store.ingest(1, [item], 0);
      expect(listed(store)).toEqual([]);
      // The next one alone is known by its name.
      store.ingest(1, [fetched('v_1280_4.m4v')], 0);
      expect(listed(store)).toEqual([]);
      expect(store.get(1)?.segmentCount).toBe(5);
    }
  });

  it('knows them again when the player has left the page', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.ingest(1, [manifest(), player(), ...pieces()], 0);
    store.leave(1, [player()]);
    // A new scan reads once more what the browser noted of the page's requests.
    const timing = { method: 'resource-timing' as const, requestType: 'xmlhttprequest' };
    const again = ['v_640_1.m4v', 'v_640_2.m4v', 'a_0.m4a', 'song_1.m4a'];
    store.ingest(
      1,
      again.map((name) => classified(`https://cdn.test/${name}`, timing)),
      0,
    );
    expect(listed(store)).toEqual(['https://cdn.test/song_1.m4a']);
  });

  it('does not list what the browser fetches for a stream that it plays itself', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    const loaded = (name: string, size?: number) =>
      classified(`https://cdn.test/${name}`, { method: 'network', requestType: 'media', size });
    const element = classified('https://cdn.test/index.m3u8', { domSource: 'video' });
    store.ingest(1, [loaded('header.mp4', 846), element], 0);
    store.ingest(
      1,
      ['1.mp4', '2.mp4', '3.mp4'].map((name) => loaded(name)),
      0,
    );
    expect(store.records(1).map((record) => record.url)).toEqual(['https://cdn.test/index.m3u8']);
  });

  describe('that are parts of one file for each quality', () => {
    // The browser asks for these files part by part, as it does for a video of the page.
    const loaded = (name: string) =>
      classified(`https://cdn.test/${name}`, {
        method: 'network',
        requestType: 'media',
        partialResponse: true,
        size: 27_000_000,
      });
    const stream = classified('https://cdn.test/film/master.m3u8', { domSource: 'video' });
    const analyse = (store: TabStore, ...playlists: string[]) => {
      const folder = 'https://cdn.test/film/';
      const analysis = streamAnalysis(playlists.map((name) => new URL(name, folder).href));
      store.updateRecord(1, recordId(1, stream.key), (record) =>
        applyStreamAnalysis(record, analysis),
      );
    };
    const files = (store: TabStore) => listed(store).filter((url) => !url.endsWith('.m3u8'));

    it('leaves them out once the manifest has named the folders of the qualities', () => {
      const { store } = createStore();
      store.startPage(1, page(1));
      store.ingest(1, [stream, loaded('film/v2/main.mp4')], 0);
      expect(files(store)).toHaveLength(1);
      analyse(store, 'v2/index.m3u8', 'v5/index.m3u8', 'a1/index.m3u8');
      expect(files(store)).toEqual([]);
      store.ingest(1, [loaded('film/a1/main.mp4')], 0);
      expect(files(store)).toEqual([]);
      expect(store.get(1)?.segmentCount).toBe(2);
    });

    it('keeps other videos in a folder that all qualities share', () => {
      const { store } = createStore();
      store.startPage(1, page(1));
      store.ingest(1, [stream, loaded('media/film-720.mp4'), loaded('media/film-300.mp4')], 0);
      analyse(store, '../media/film-720.m3u8', '../media/film-1080.m3u8');
      store.ingest(1, [loaded('media/film-1080.mp4'), loaded('media/film-1080p.mp4')], 0);
      // Only the names of the playlists say what belongs to them.
      expect(files(store)).toEqual([
        'https://cdn.test/media/film-300.mp4',
        'https://cdn.test/media/film-1080p.mp4',
      ]);
    });

    it('keeps other videos of the same quality in a folder for all of them', () => {
      const { store } = createStore();
      store.startPage(1, page(1));
      store.ingest(1, [stream, loaded('720/film.mp4'), loaded('720/other.mp4')], 0);
      analyse(store, '../720/film.m3u8', '../1080/film.m3u8');
      expect(files(store)).toEqual(['https://cdn.test/720/other.mp4']);
    });

    it('hides no folder because of a playlist whose address has no ending', () => {
      const { store } = createStore();
      store.startPage(1, page(1));
      store.ingest(1, [stream, loaded('film/interview.mp4'), loaded('media/trailer.mp4')], 0);
      analyse(
        store,
        'low',
        'high',
        '../media/',
        '../media/sound',
        'data:audio/mpegurl;base64,I0U/',
      );
      expect(files(store)).toHaveLength(2);
    });

    it('knows the file of a playlist that is the stream itself', () => {
      const { store } = createStore();
      store.startPage(1, page(1));
      store.ingest(1, [stream, loaded('film/master.mp4'), loaded('film/other.mp4')], 0);
      analyse(store, 'master.m3u8');
      expect(files(store)).toEqual(['https://cdn.test/film/other.mp4']);
    });

    it('keeps files next to the manifest, and those that the page shows itself', () => {
      const { store } = createStore();
      store.startPage(1, page(1));
      const shown = classified('https://cdn.test/film/v2/trailer.mp4', { domSource: 'link' });
      store.ingest(1, [stream, loaded('film/interview.mp4'), shown], 0);
      analyse(store, 'low.m3u8', 'v2/index.m3u8');
      store.ingest(1, [loaded('film/v2/trailer.mp4')], 0);
      expect(files(store)).toEqual([
        'https://cdn.test/film/interview.mp4',
        'https://cdn.test/film/v2/trailer.mp4',
      ]);
    });
  });

  it('knows a header again when a later report does not say how small it is', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.ingest(1, [manifest(), player(), fetched('a1b/segment.mp4', 929)], 0);
    const url = 'https://cdn.test/a1b/segment.mp4';
    const timing = { method: 'resource-timing' as const, requestType: 'xmlhttprequest' };
    store.ingest(1, [classified(url, timing)], 0);
    expect(listed(store)).toEqual([]);
  });

  it('keeps sounds that a page plays next to a stream', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    const clips = ['1.m4a', '2.m4a', '3.m4a'].map((name) =>
      classified(`https://cdn.test/${name}`, { method: 'network', requestType: 'media' }),
    );
    store.ingest(1, [manifest(), player(), ...clips], 0);
    expect(listed(store)).toHaveLength(3);
  });

  it('keeps numbered files where no stream or no such player was found', () => {
    for (const other of [manifest(), player()]) {
      const { store } = createStore();
      store.startPage(1, page(1));
      store.ingest(1, [other, ...['1.mp4', '2.mp4', '3.mp4'].map((name) => fetched(name))], 0);
      expect(listed(store)).toHaveLength(3);
    }
  });

  it('keeps whole files that a script loads next to a stream', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.ingest(1, [manifest(), player(), fetched('trailer.mp4')], 0);
    expect(listed(store)).toEqual(['https://cdn.test/trailer.mp4']);
  });

  it('keeps songs, which are never pieces of a stream', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.ingest(1, [manifest(), player()], 0);
    store.ingest(
      1,
      ['1.mp3', '2.mp3', '3.mp3'].map((name) => fetched(name)),
      0,
    );
    expect(listed(store)).toHaveLength(3);
  });

  it('keeps numbered files that the page itself shows or links to', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    const names = ['lesson-1.mp4', 'lesson-2.mp4', 'lesson-3.mp4'];
    const link = (name: string) => classified(`https://cdn.test/${name}`, { domSource: 'link' });
    store.ingest(1, [manifest(), ...names.map(link)], 0);
    store.ingest(1, [...names.map((name) => fetched(name)), player()], 0);
    expect(listed(store)).toHaveLength(3);
  });
});

describe('TabStore redirects', () => {
  const requested = 'https://archive.test/download/film.mp4';
  const final = 'https://node7.archive.test/0/items/8c1f.mp4';
  const element = () =>
    classified(requested, { domSource: 'video', title: 'The film', width: 640, height: 360 });
  const response = () =>
    classified(final, {
      method: 'network',
      requestType: 'media',
      mimeHint: 'video/mp4',
      mimeFromHeader: true,
      size: 5000,
    });

  it('lists a file once when its address leads to another one', () => {
    for (const networkFirst of [true, false]) {
      const { store } = createStore();
      store.startPage(1, page(1));
      const steps = [
        () => store.ingest(1, [element()], 0),
        () => store.ingest(1, [response()], 0, { fromNetwork: true, requestedUrl: requested }),
      ];
      for (const step of networkFirst ? steps.reverse() : steps) step();
      // The address in the page is the one that keeps working.
      expect(store.records(1)).toMatchObject([
        {
          url: requested,
          title: 'The film',
          filename: 'film.mp4',
          width: 640,
          size: 5000,
          mime: 'video/mp4',
          methods: expect.arrayContaining(['dom', 'network']) as string[],
        },
      ]);
    }
  });

  it('keeps the final address when the page does not show the first one', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.ingest(1, [response()], 0, { fromNetwork: true, requestedUrl: requested });
    expect(store.records(1).map((record) => record.url)).toEqual([final]);
  });
});

describe('TabStore diagnostics', () => {
  it('accumulates detection facts for the page and starts over on a new page', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.noteDiagnostics(1, {
      frameOrigins: ['https://player.test', 'https://ads.test'],
      rejected: { 'not-media': 2 },
      scanned: { resourceBufferFull: true, startedLate: true },
    });
    store.noteDiagnostics(1, { rejected: { 'not-media': 1, scheme: 1 } });
    expect(store.get(1)?.diagnostics).toEqual({
      frameOrigins: ['https://player.test', 'https://ads.test'],
      rejected: { 'not-media': 3, scheme: 1 },
      lastScanAt: 1000,
      resourceBufferFull: true,
      startedLate: true,
    });
    store.startPage(1, page(1, 'doc-next'));
    expect(store.get(1)?.diagnostics).toMatchObject({ rejected: {}, frameOrigins: [] });
  });
});

describe('TabStore detectors', () => {
  const automatic = (origin: string) => ({ origin, automatic: true });

  it('knows the documents whose detector was accepted, for the current page only', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.acceptDetector(1, 'doc-1', automatic('https://site.test'));
    // The same document says hello again once it has been parsed.
    store.acceptDetector(1, 'doc-1', automatic('https://site.test'));
    store.acceptDetector(1, 'frame-doc', automatic('https://player.test'));
    expect(Object.keys(store.detectors(1))).toEqual(['doc-1', 'frame-doc']);
    store.dropDetectors(1, ['frame-doc']);
    expect(Object.keys(store.detectors(1))).toEqual(['doc-1']);
    store.startPage(1, page(1, 'doc-next'));
    expect(store.detectors(1)).toEqual({});
  });

  it('keeps the detectors of a document across its route changes', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.acceptDetector(1, 'frame-doc', automatic('https://player.test'));
    store.noteDiagnostics(1, { rejected: { 'not-media': 1 } });
    store.startPage(1, { ...page(1), pageUrl: 'https://site.test/lesson-2' }, { force: true });
    expect(store.detectors(1)).toMatchObject({ 'frame-doc': automatic('https://player.test') });
    expect(store.get(1)?.diagnostics).toMatchObject({ rejected: {} });
  });

  it('forgets the oldest frames of a page that keeps replacing them, never the page itself', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.acceptDetector(1, 'doc-1', automatic('https://site.test'));
    for (let frame = 0; frame < 300; frame++) {
      store.acceptDetector(1, `frame-${frame}`, automatic('https://ads.test'));
    }
    const documents = Object.keys(store.detectors(1));
    expect(documents).toHaveLength(200);
    expect(documents).toContain('doc-1');
    expect(documents).toContain('frame-299');
    expect(documents).not.toContain('frame-0');
  });

  it("names the page of media found by an allowed player's frame once the page is known", () => {
    const { store } = createStore();
    store.startPage(1, {
      documentId: null,
      pageUrl: 'https://school.test/',
      pageTitle: '',
      incognito: false,
    });
    store.acceptDetector(1, 'frame-doc', automatic('https://player.test'));
    store.ingest(1, [classified('https://cdn.test/a.mp4')], 0);
    store.startPage(
      1,
      {
        documentId: 'doc-top',
        pageUrl: 'https://school.test/lesson-1',
        pageTitle: 'Lesson 1',
        incognito: false,
      },
      { liveDocuments: ['doc-top', 'frame-doc'] },
    );
    expect(store.records(1)).toMatchObject([
      { pageUrl: 'https://school.test/lesson-1', pageTitle: 'Lesson 1' },
    ]);
    expect(Object.keys(store.detectors(1))).toEqual(['frame-doc']);
  });
});

describe('TabStore streams with signed addresses', () => {
  const lesson = (video: string, token: string, host = 'stream.video.test') =>
    classified(`https://${host}/${video}.m3u8?token=${token}`, { method: 'network' });
  const one = 'b7Kq02mZxW9sLessonOne';
  const two = 'c3Rt81nYvU6pLessonTwo';

  it('lists a stream once however often the page asks for it with a new token', () => {
    const { store, clock } = createStore();
    store.startPage(1, page(1));
    for (const token of ['first', 'second', 'third']) {
      clock.now += 1000;
      store.ingest(1, [lesson(one, token)], 0, { fromNetwork: true });
    }
    // The latest address counts: the ones before stop working first.
    expect(store.records(1).map((record) => record.url)).toEqual([
      `https://stream.video.test/${one}.m3u8?token=third`,
    ]);
  });

  it('keeps videos with different identifiers apart', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.ingest(1, [lesson(one, 'a'), lesson(two, 'a')], 0);
    expect(store.records(1)).toHaveLength(2);
  });

  it('keeps the address that works longer, whichever is seen last', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    const signed = (expires: number) =>
      classified(`https://cdn.test/video/lesson.mp4?expires=${expires}&signature=s${expires}`);
    store.ingest(1, [signed(1_800_000_000), signed(1_700_000_000)], 0);
    expect(store.records(1).map((record) => record.url)).toEqual([
      'https://cdn.test/video/lesson.mp4?expires=1800000000&signature=s1800000000',
    ]);
  });
});

describe('TabStore pages whose route changes', () => {
  const ONE = 'https://stream.video.test/b7Kq02mZxW9sLessonOne.m3u8';
  const TWO = 'https://stream.video.test/d4Lp91cYtV5rLessonTwo.m3u8';
  const playing = (element: string, title: string, more: Partial<MediaCandidate> = {}) =>
    classified(`blob:https://site1.test/${title}`, {
      domSource: 'video',
      elementKey: element,
      play: 1,
      title,
      inherited: false,
      player: { started: true, encrypted: false, mediaSource: true, audio: false },
      ...more,
    });
  /** A playlist, as the detector reports it with the player that loaded it. */
  const loaded = (url: string, element: string, more: Partial<MediaCandidate> = {}) =>
    classified(url, {
      method: 'resource-timing',
      elementKey: element,
      play: 1,
      inherited: false,
      ...more,
    });
  const start = () => {
    const { store, clock } = createStore();
    store.startPage(1, { ...page(1), pageUrl: 'https://site1.test/lesson-1' });
    store.ingest(1, [playing('m1', 'Lesson 1'), loaded(ONE, 'm1')], 0);
    clock.now += 60_000;
    const goOn = () =>
      store.startPage(1, { ...page(1), pageUrl: 'https://site1.test/lesson-2' }, { force: true });
    return { store, clock, goOn };
  };
  const titles = (store: TabStore) => store.records(1).map((record) => [record.url, record.title]);

  it('forgets what leaves the page with the old route, and only that', () => {
    const { store, goOn } = start();
    goOn();
    const before = { inherited: true };
    const [player, stream] = [playing('m1', 'Lesson 1', before), loaded(ONE, 'm1', before)];
    const logo = classified('https://site1.test/logo.png', { domSource: 'img', inherited: true });
    store.ingest(1, [player, stream, logo], 0);
    store.ingest(1, [playing('m2', 'Lesson 2'), loaded(TWO, 'm2')], 0);
    store.leave(1, [player, stream]);
    expect(titles(store)).toEqual([
      ['https://site1.test/logo.png', null],
      ['blob:https://site1.test/Lesson 2', 'Lesson 2'],
      [TWO, 'Lesson 2'],
    ]);
  });

  it('keeps a stream that was played on this route, but not its player', () => {
    const { store } = start();
    store.leave(1, [playing('m1', 'Lesson 1'), loaded(ONE, 'm1')]);
    expect(titles(store)).toEqual([[ONE, 'Lesson 1']]);
  });

  describe('with a video that began just before the address changed', () => {
    const QUALITY = 'https://cdn.site.test/d4Lp91cYtV5rLessonTwo/rendition.m3u8';
    const closed = (after: number, shown: ClassifiedMedia[]) => {
      const { store, clock, goOn } = start();
      goOn();
      store.ingest(1, shown, 0);
      clock.now += after;
      store.leave(1, shown);
      return titles(store);
    };
    const before = { inherited: true };
    const next = [
      playing('m1', 'Lesson 2', { play: 2, ...before }),
      loaded(TWO, 'm1', { play: 2, ...before }),
    ];

    it('keeps it when its player is closed, as no page has shown it before', () => {
      expect(closed(60_000, next)).toEqual([[TWO, 'Lesson 2']]);
    });

    it('forgets it when it goes at once, as the page went on to another', () => {
      expect(closed(1000, next)).toEqual([]);
    });

    it('forgets a late request of the player before, which nothing on the page has shown', () => {
      const { store, clock, goOn } = start();
      goOn();
      const asked = (inherited: boolean | null) =>
        classified(QUALITY, { method: 'resource-timing', inherited });
      store.ingest(1, [asked(null)], 0);
      clock.now += 60_000;
      // By now its frame knows when the page went on.
      store.leave(1, [asked(true)]);
      expect(titles(store)).toEqual([]);
    });

    it('forgets what a player that stayed has asked for since', () => {
      const stays = [playing('m1', 'Lesson 1', before), loaded(QUALITY, 'm1', before)];
      expect(closed(60_000, stays)).toEqual([]);
    });
  });

  describe('while a clip stays beside the lessons', () => {
    const SHORT = 'https://stream.video.test/c7QqWm3xR5tKshortClip1.m3u8';
    const clip = (more: Partial<MediaCandidate>) => playing('m9', 'Clip', { duration: 5, ...more });
    /** Nothing says for which of the players it was. */
    const either = (url: string, inherited: boolean) =>
      classified(url, { method: 'resource-timing', inherited });
    const stays = [clip({ inherited: true }), either(ONE, true), either(SHORT, true)];
    const streams = (store: TabStore) =>
      store.records(1).flatMap(({ stream, url }) => (stream ? [url] : []));
    const read = (store: TabStore, url: string, duration: number) => {
      const { id } = store.records(1).find((record) => record.url === url)!;
      store.updateRecord(1, id, (record) =>
        applyStreamAnalysis(record, { ...streamAnalysis([]), duration }),
      );
    };
    const open = (store: TabStore, lesson: number) =>
      store.startPage(
        1,
        { ...page(1), pageUrl: `https://site1.test/lesson-${lesson}` },
        { force: true },
      );
    const second = () => {
      const { store } = createStore();
      open(store, 1);
      const lesson = playing('m1', 'Lesson 1', { duration: 600 });
      store.ingest(1, [lesson, clip({}), either(ONE, false), either(SHORT, false)], 0);
      open(store, 2);
      store.ingest(1, stays, 0);
      store.ingest(1, [playing('m2', 'Lesson 2', { duration: 300 }), loaded(TWO, 'm2')], 0);
      return store;
    };

    it('lists the stream of the lesson before only until its length tells that it is not the clip', () => {
      const store = second();
      expect(streams(store)).toEqual([ONE, SHORT, TWO]);
      read(store, SHORT, 5);
      read(store, ONE, 600);
      expect(streams(store)).toEqual([SHORT, TWO]);
      const before = store.earlier(1).find(({ url }) => url === ONE);
      expect(before?.stream?.analysis?.duration).toBe(600);
      // The page tells of all that it still has whenever the popup is opened, and on each route.
      store.ingest(1, stays, 0);
      expect(streams(store)).toEqual([SHORT, TWO]);
      open(store, 3);
      store.ingest(1, stays, 0);
      expect(streams(store)).toEqual([SHORT]);
      open(store, 1);
      store.ingest(1, [...stays, playing('m4', 'Lesson 1'), loaded(ONE, 'm4')], 0);
      expect(streams(store).sort()).toEqual([ONE, SHORT]);
    });

    it('passes what was read of the clip on to the page on which it began', () => {
      const store = second();
      read(store, SHORT, 5);
      store.leave(1, [clip({ inherited: true }), either(SHORT, true)]);
      expect(streams(store)).toEqual([ONE, TWO]);
      const before = store.earlier(1).find(({ url }) => url === SHORT);
      expect(before?.stream?.analysis?.duration).toBe(5);
    });

    it('keeps it while its length may be that of the clip', () => {
      const store = second();
      read(store, SHORT, 5);
      read(store, ONE, 5);
      expect(streams(store)).toEqual([ONE, SHORT, TWO]);
    });

    it('keeps what the page is sure of, or shows by its address', () => {
      const { store } = createStore();
      open(store, 1);
      const native = (inherited: boolean) => classified(TWO, { domSource: 'video', inherited });
      store.ingest(1, [clip({}), loaded(ONE, 'm9'), native(false)], 0);
      open(store, 2);
      store.ingest(1, [stays[0]!, loaded(ONE, 'm9', { inherited: true }), native(true)], 0);
      read(store, ONE, 600);
      read(store, TWO, 600);
      expect(streams(store)).toEqual([ONE, TWO]);
    });
  });

  it('keeps what the new route shows as well', () => {
    const { store, goOn } = start();
    goOn();
    const image = (inherited: boolean) =>
      classified('https://site1.test/logo.png', { domSource: 'img', inherited });
    store.ingest(1, [image(true)], 0);
    store.ingest(1, [image(false)], 0);
    store.leave(1, [image(true)]);
    expect(store.records(1)).toHaveLength(1);
  });

  describe('while requests alone tell of a playlist on the new route', () => {
    const QUALITY = 'https://manifest.video.test/v1/c7Qq/rendition.m3u8';
    const seen = () => {
      const { store, goOn } = start();
      goOn();
      const request = classified(QUALITY, { method: 'network' });
      store.ingest(1, [request], 0, { fromNetwork: true });
      expect(store.records(1)).toHaveLength(1);
      return store;
    };

    it('forgets it once the page knows that it is for nothing there', () => {
      const store = seen();
      store.leave(1, [loaded(QUALITY, 'm1')]);
      expect(store.records(1)).toEqual([]);
    });

    it('believes the page that it was for the video before, which leaves later', () => {
      const store = seen();
      store.ingest(1, [loaded(QUALITY, 'm1', { inherited: true })], 0);
      expect(store.records(1)).toHaveLength(1);
      store.leave(1, [loaded(QUALITY, 'm1', { inherited: true })]);
      expect(store.records(1)).toEqual([]);
    });

    it('keeps it once the page has asked for it on this route', () => {
      const store = seen();
      store.ingest(1, [loaded(QUALITY, 'm2')], 0);
      store.leave(1, [loaded(QUALITY, 'm1', { inherited: true })]);
      expect(store.records(1)).toHaveLength(1);
    });
  });

  it('ignores late answers for the qualities of the stream before, too', () => {
    const { store, clock, goOn } = start();
    const quality = 'https://cdn.site.test/hls/360p/index.m3u8';
    const master = store.records(1).find((record) => record.stream)!;
    store.updateRecord(1, master.id, (record) =>
      applyStreamAnalysis(record, streamAnalysis([quality])),
    );
    goOn();
    clock.now += 500;
    // The address changes a second time, for example to show a comment.
    goOn();
    const late = [ONE, quality].map((url) => classified(url, { method: 'network' }));
    store.ingest(1, late, 0, { fromNetwork: true });
    expect(store.records(1)).toEqual([]);
    clock.now += 6000;
    store.ingest(1, late, 0, { fromNetwork: true });
    expect(store.records(1)).toHaveLength(2);
  });

  it('does not speak of segmented playback once the video has gone', () => {
    const { store, clock, goOn } = start();
    const segments = (count: number) => store.ingest(1, [], count, { fromNetwork: true });
    segments(9);
    goOn();
    // Answers to what the player before asked for at last.
    clock.now += 500;
    segments(2);
    goOn();
    segments(1);
    expect(store.records(1)).toEqual([]);

    // A small player goes on with the lesson, until it is closed.
    const before = { inherited: true };
    const stays = [playing('m1', 'Lesson 1', before), loaded(ONE, 'm1', before)];
    store.ingest(1, stays, 0);
    clock.now += 60_000;
    segments(30);
    store.leave(1, stays);
    clock.now += 500;
    segments(2);
    expect(store.records(1)).toEqual([]);

    // What comes later is asked for by a player whose stream is not known.
    clock.now += 6000;
    segments(1);
    expect(store.records(1)).toMatchObject([{ unsupported: { code: 'segmented-playback' } }]);
    expect(store.get(1)?.segmentCount).toBe(1);
  });

  it('knows the pieces of a stream again on the next route', () => {
    const { store, clock, goOn } = start();
    const piece = (index: number) =>
      classified(`https://cdn.site.test/lessons/seg-${index}.mp4`, {
        method: 'network',
        requestType: 'xmlhttprequest',
        size: 300_000,
      });
    store.ingest(1, [piece(1), piece(2), piece(3)], 0, { fromNetwork: true });
    expect(store.records(1).map((record) => record.url)).toEqual([
      'blob:https://site1.test/Lesson 1',
      ONE,
    ]);
    goOn();
    clock.now += 500;
    store.ingest(1, [piece(4)], 0, { fromNetwork: true });
    expect(store.records(1)).toEqual([]);
  });

  it('forgets the player of a frame when the page takes the frame away', () => {
    const { store, goOn } = start();
    goOn();
    const address = 'https://player.video.test/embed/1';
    const embed = classified(address, {
      domSource: 'iframe',
      inherited: true,
      player: { started: null, encrypted: false, mediaSource: false, audio: false },
    });
    const file = classified('https://cdn.video.test/lesson.mp4', {
      domSource: 'video',
      elementKey: 'm1',
      play: 1,
      frameUrl: address,
      inherited: true,
    });
    store.ingest(1, [embed, file], 0);
    expect(store.records(1)).toHaveLength(1);
    store.leave(1, [embed]);
    expect(store.records(1)).toEqual([]);
  });

  describe('while a player in a frame stays', () => {
    const address = 'https://player.video.test/embed/course';
    const embed = (inherited: boolean) =>
      classified(address, {
        domSource: 'iframe',
        inherited,
        player: { started: null, encrypted: false, mediaSource: false, audio: false },
      });
    /** What its frame reports: it knows nothing of the page around it. */
    const plays = (lesson: number) =>
      classified(`https://cdn.video.test/lesson-${lesson}.mp4`, {
        domSource: 'video',
        elementKey: 'm1',
        play: lesson,
        frameUrl: address,
        documentId: 'doc-frame',
        inherited: false,
      });
    const open = () => {
      const { store, clock } = createStore(undefined, undefined, { maxEarlierPerTab: 20 });
      const go = (path: string) => {
        clock.now += 60_000;
        store.startPage(1, { ...page(1), pageUrl: `https://site1.test/${path}` }, { force: true });
      };
      store.startPage(1, { ...page(1), pageUrl: 'https://site1.test/lesson-1' });
      store.acceptDetector(1, 'doc-frame', {
        origin: 'https://player.video.test',
        automatic: true,
      });
      store.ingest(1, [embed(false)], 0);
      store.ingest(1, [plays(1)], 0);
      return { store, clock, go };
    };
    /** The files of each page, that of the tab first. */
    const files = (store: TabStore) =>
      store
        .pages(1)
        .map(({ pageUrl, records }) => [
          pageUrl.split('/').at(-1),
          ...records.map((record) => record.filename),
        ]);

    it('keeps what each lesson showed when it leaves at last', () => {
      const { store, go } = open();
      for (const lesson of [2, 3]) {
        go(`lesson-${lesson}`);
        store.ingest(1, [embed(true)], 0);
        store.ingest(1, [plays(lesson)], 0);
      }
      go('courses');
      store.ingest(1, [embed(true)], 0);
      store.leave(1, [embed(true)]);
      expect(files(store)).toEqual([
        ['courses'],
        ['lesson-1', 'lesson-1.mp4'],
        ['lesson-2', 'lesson-2.mp4'],
        ['lesson-3', 'lesson-3.mp4'],
      ]);
    });

    it('keeps what it began to play on this route, not what it only went on with', () => {
      const { store, clock, go } = open();
      go('lesson-2');
      store.ingest(1, [embed(true)], 0);
      store.ingest(1, [plays(1)], 0);
      store.ingest(1, [plays(2)], 0);
      expect(files(store)[0]).toEqual(['lesson-2', 'lesson-1.mp4', 'lesson-2.mp4']);
      // The user reads the transcript instead.
      clock.now += 30_000;
      store.leave(1, [embed(true)]);
      expect(files(store)).toEqual([
        ['lesson-2', 'lesson-2.mp4'],
        ['lesson-1', 'lesson-1.mp4'],
      ]);
    });

    it('forgets what it loaded in its last moments', () => {
      const { store, clock, go } = open();
      go('lesson-2');
      store.ingest(1, [plays(7)], 0);
      clock.now += 2000;
      store.leave(1, [embed(true)]);
      expect(files(store)).toEqual([['lesson-2'], ['lesson-1', 'lesson-1.mp4']]);
    });

    describe('and the user goes on by a click', () => {
      const quality = (lesson: number, more: Partial<MediaCandidate>) =>
        classified(`https://manifest.video.test/v1/lesson-${lesson}/rendition.m3u8`, {
          method: 'resource-timing',
          frameUrl: address,
          documentId: 'doc-frame',
          inherited: false,
          ...more,
        });
      const goOn = () => {
        const { store, clock } = open();
        const clickedAt = clock.now + 60_000;
        // The page loads the next lesson, and only then changes its address.
        clock.now = clickedAt + 6000;
        const next = { ...page(1), pageUrl: 'https://site1.test/lesson-2' };
        store.startPage(1, next, { force: true, startedAt: clickedAt });
        return { store, clock, clickedAt };
      };
      const lessons = (store: TabStore) =>
        store.records(1).map(({ url, inherited }) => [url.split('/').at(-2), inherited]);

      it('knows what the frame asked for before, however late the answer came', () => {
        const { store, clock, clickedAt } = goOn();
        // The browser tells of the answer first. When it was asked for, only the frame knows.
        const answered = quality(1, { method: 'network', inherited: null, requestedAt: clock.now });
        store.ingest(1, [answered], 0, { fromNetwork: true });
        store.ingest(1, [quality(1, { requestedAt: clickedAt - 100 })], 0);
        store.ingest(1, [quality(2, { requestedAt: clickedAt + 1 })], 0);
        // Its player may have asked for something else before it went on.
        store.ingest(1, [quality(3, { requestedAt: clickedAt + 300 })], 0);
        expect(lessons(store)).toEqual([
          ['lesson-1', true],
          ['lesson-2', null],
          ['lesson-3', null],
        ]);
        // The user looks at the page: the frame is told of the route, and sorts its media by it.
        const detector = { origin: 'https://player.video.test', automatic: true };
        expect(store.acceptDetector(1, 'doc-frame', detector)).toBe(clickedAt);
        store.ingest(1, [quality(2, { requestedAt: clickedAt + 1 })], 0);
        store.leave(1, [quality(1, { inherited: true }), quality(2, {}), quality(3, {})]);
        expect(lessons(store)).toEqual([['lesson-2', false]]);
      });

      it('goes by the video that a playlist was asked for, if the frame knows it', () => {
        const { store, clock, go } = open();
        const askedFor = (lesson: number, requestedAt: number) =>
          quality(lesson, { elementKey: 'm1', play: lesson, requestedAt });
        store.ingest(1, [askedFor(1, clock.now)], 0);
        go('lesson-2');
        // The frame went on by itself, a moment before the page around it changed its address.
        store.ingest(1, [askedFor(2, clock.now - 400)], 0);
        const other = askedFor(1, clock.now + 50);
        store.ingest(1, [{ ...other, key: `${other.key}/high`, url: `${other.url}?high` }], 0);
        expect(lessons(store)).toEqual([
          ['lesson-2', false],
          ['lesson-1', true],
        ]);
      });

      it('takes away what a frame loaded in its last moments, though the click was long ago', () => {
        const { store, clock } = goOn();
        store.ingest(1, [plays(7)], 0);
        clock.now += 2000;
        store.leave(1, [embed(true)]);
        expect(files(store)).toEqual([['lesson-2'], ['lesson-1', 'lesson-1.mp4']]);
      });

      it.each([
        ['before the lesson before', -90_000, 0],
        ['later than the page can know', 90_000, 60_000],
      ])('does not believe that a lesson began %s', (_, offset, expected) => {
        const { store, clock } = open();
        const opened = clock.now;
        clock.now += 60_000;
        const next = { ...page(1), pageUrl: 'https://site1.test/lesson-2' };
        store.startPage(1, next, { force: true, startedAt: clock.now + offset });
        const detector = { origin: 'https://player.video.test', automatic: true };
        expect(store.acceptDetector(1, 'doc-frame', detector)).toBe(opened + expected);
      });
    });

    describe('until another frame takes its place', () => {
      /** The next frame has the same address, and is quicker to report than the page around it. */
      const replace = ({ store, clock }: ReturnType<typeof open>, lesson: number) => {
        store.ingest(1, [embed(true)], 0);
        clock.now += 700;
        store.leavePage(1, 'doc-frame');
        const origin = 'https://player.video.test';
        store.acceptDetector(1, 'doc-next-frame', { origin, automatic: true });
        store.ingest(1, [{ ...plays(lesson), documentId: 'doc-next-frame' }], 0);
        clock.now += 300;
        store.ingest(1, [embed(false)], 0);
        store.leave(1, [embed(true)]);
      };

      it('makes room for the next lesson', () => {
        const course = open();
        course.go('lesson-2');
        replace(course, 2);
        expect(files(course.store)).toEqual([
          ['lesson-2', 'lesson-2.mp4'],
          ['lesson-1', 'lesson-1.mp4'],
        ]);
      });

      it('hands over the lesson that both show', () => {
        const course = open();
        course.go('notes');
        course.store.ingest(1, [plays(1)], 0);
        expect(course.store.records(1)).toMatchObject([{ inherited: true }]);
        replace(course, 1);
        expect(files(course.store)[0]).toEqual(['notes', 'lesson-1.mp4']);
        expect(course.store.records(1)).toMatchObject([{ inherited: false }]);
      });
    });

    it('leaves its video with the page on which it began, however many follow', () => {
      const { store, clock, go } = open();
      const signed = (expires: number) => ({
        ...plays(1),
        url: `https://cdn.video.test/lesson-1.mp4?expires=${expires}&signature=${expires}`,
      });
      store.ingest(1, [signed(1_000)], 0);
      for (const path of ['courses', 'teachers', 'about']) {
        go(path);
        store.ingest(1, [embed(true)], 0);
        store.ingest(1, [signed(clock.now)], 0);
        expect(files(store)[0]).toEqual([path, 'lesson-1.mp4']);
      }
      const last = clock.now;
      clock.now += 30_000;
      store.leave(1, [embed(true)]);
      expect(files(store)).toEqual([['about'], ['lesson-1', 'lesson-1.mp4']]);
      // With the address that works longest.
      expect(store.earlier(1)[0]?.url).toContain(`expires=${last}`);
      expect(store.earlier(1)[0]?.pageUrl).toBe('https://site1.test/lesson-1');
    });
  });
});

describe('TabStore qualities of a stream', () => {
  const LESSON = 'https://stream.video.test/b7Kq02mZxW9sLessonOne.m3u8?token=';
  const quality = (ticket: string) =>
    classified(
      `https://manifest-east.video.test/v1/${ticket.padEnd(24, 'x7')}/rendition.m3u8?signature=${ticket}`,
      { method: 'network' },
    );

  it('lists them under their stream, even if it cannot be read', () => {
    const { store } = createStore();
    store.startPage(1, page(1));
    store.ingest(1, [classified(`${LESSON}a`, { method: 'network' })], 0);
    store.ingest(1, [quality('one'), quality('two')], 0);
    const [stream, ...parts] = store.records(1);
    expect(stream?.partOf ?? null).toBeNull();
    expect(parts.map((part) => part.partOf)).toEqual([
      { stream: stream?.id },
      { stream: stream?.id },
    ]);
  });

  it('makes room by them first', () => {
    const { store, clock } = createStore();
    store.startPage(1, page(1));
    store.ingest(1, [classified(`${LESSON}a`, { method: 'network' })], 0);
    for (const name of ['one', 'two', 'three', 'four', 'five', 'six']) {
      clock.now += 1000;
      store.ingest(1, [quality(name)], 0);
    }
    clock.now += 1000;
    store.ingest(1, [classified('https://cdn.test/photo.jpg', { domSource: 'img' })], 0);
    const kept = store.records(1).map((record) => record.category);
    expect(kept.filter((category) => category === 'image')).toHaveLength(1);
    expect(store.records(1)).toHaveLength(5);
    expect(store.records(1).some((record) => record.url.startsWith(LESSON))).toBe(true);
  });
});

describe('TabStore media of earlier pages', () => {
  const file = (name: string, overrides: Partial<MediaCandidate> = {}) =>
    classified(`https://cdn.site.test/${name}`, { domSource: 'video', ...overrides });
  const names = (records: MediaRecord[]) => records.map((record) => record.filename);
  const goTo = (store: TabStore, path: string, options: Partial<PageStart> = {}) =>
    store.startPage(1, {
      ...page(1, `doc-${path}`),
      pageUrl: `https://site1.test/${path}`,
      ...options,
    });

  it('keeps what could be saved, apart from the page that is shown', () => {
    const { store } = createStore();
    goTo(store, 'one');
    store.ingest(1, [file('one.mp4'), file('photo.jpg', { domSource: 'img' })], 0);
    goTo(store, 'two');
    expect(store.records(1)).toEqual([]);
    expect(names(store.earlier(1))).toEqual(['one.mp4']);
    expect(store.earlier(1)[0]?.pageUrl).toBe('https://site1.test/one');
    store.ingest(1, [file('two.mp4')], 0);
    expect(names(store.records(1))).toEqual(['two.mp4']);
  });

  it('lists media only once when the page that is shown has it too', () => {
    const { store } = createStore();
    goTo(store, 'one');
    store.ingest(1, [file('intro.mp4')], 0);
    goTo(store, 'two');
    store.ingest(1, [file('intro.mp4')], 0);
    expect(names(store.records(1))).toEqual(['intro.mp4']);
    expect(store.earlier(1)).toEqual([]);
    expect(store.find(1, store.records(1)[0]!.id)?.pageUrl).toBe('https://site1.test/two');
  });

  it('keeps a page as it was last seen when it is opened or loaded again', () => {
    const { store } = createStore();
    goTo(store, 'one');
    // An address that changes with each visit, and nothing in it says whose it is.
    store.ingest(1, [file('one.mp4?visit=1')], 0);
    goTo(store, 'one', { documentId: 'reloaded' });
    expect(store.earlier(1)).toEqual([]);
    store.ingest(1, [file('one.mp4?visit=2')], 0);
    goTo(store, 'two');
    store.ingest(1, [file('two.mp4')], 0);
    goTo(store, 'one', { documentId: 'returned' });
    expect(names(store.earlier(1))).toEqual(['two.mp4']);
  });

  it('keeps it when the page that is shown only had it for a while', () => {
    const { store } = createStore();
    const player = file('mini.mp4', { elementKey: 'm1', play: 1 });
    goTo(store, 'one');
    store.ingest(1, [player], 0);
    goTo(store, 'two');
    store.ingest(1, [{ ...player, inherited: true }], 0);
    expect(store.earlier(1)).toEqual([]);
    store.leave(1, [player]);
    expect(names(store.earlier(1))).toEqual(['mini.mp4']);
  });

  it('has what it showed back when the user returns to it while that plays on', () => {
    const { store } = createStore();
    const episode = file('episode.mp4', { elementKey: 'm1', play: 1 });
    const visit = (path: string) =>
      store.startPage(1, { ...page(1), pageUrl: `https://site1.test/${path}` }, { force: true });
    visit('episode');
    store.ingest(1, [episode], 0);
    for (const path of ['home', 'episode']) {
      visit(path);
      store.ingest(1, [{ ...episode, inherited: true }], 0);
    }
    // The page has the only entry, so it has to stay when the player is closed.
    expect(store.earlier(1)).toEqual([]);
    store.leave(1, [episode]);
    expect(names(store.records(1))).toEqual(['episode.mp4']);
    visit('about');
    expect(store.earlier(1).map(({ pageUrl }) => pageUrl)).toEqual(['https://site1.test/episode']);
  });

  it('knows what each page says about itself', () => {
    const { store } = createStore();
    const about = (siteName: string) => ({
      meta: { siteName, author: null, publisher: null, license: null, licenseUrl: null },
    });
    goTo(store, 'one');
    store.updatePage(1, about('First'));
    store.ingest(1, [file('one.mp4')], 0);
    goTo(store, 'two');
    store.updatePage(1, about('Second'));
    store.ingest(1, [file('two.mp4')], 0);
    const siteOf = (record: MediaRecord) => store.metaOf(record)?.siteName;
    expect(store.earlier(1).map(siteOf)).toEqual(['First']);
    expect(store.records(1).map(siteOf)).toEqual(['Second']);
  });

  it('makes room for new pages, and forgets what is too old', () => {
    const { store, clock } = createStore();
    for (const name of ['a', 'b', 'c', 'd', 'e']) {
      goTo(store, name);
      clock.now += 1000;
      store.ingest(1, [file(`${name}.mp4`)], 0);
    }
    goTo(store, 'last');
    // At most three in this store.
    expect(names(store.earlier(1))).toEqual(['c.mp4', 'd.mp4', 'e.mp4']);
    store.prune(1500);
    expect(names(store.earlier(1))).toEqual(['d.mp4', 'e.mp4']);
  });

  it('finds, updates, hides and removes it like the media of the page', () => {
    const { store } = createStore();
    goTo(store, 'one');
    store.ingest(1, [file('one.mp4')], 0);
    goTo(store, 'two');
    const [{ id }] = store.earlier(1) as [MediaRecord];
    store.updateRecord(1, id, (record) => ({ ...record, title: 'One' }));
    expect(store.find(1, id)?.title).toBe('One');
    store.setHidden(1, [id], true);
    expect(store.earlier(1)[0]?.hidden).toBe(true);
    expect(store.records(1)).toEqual([]);
    store.removeRecords(1, (record) => record.title === 'One');
    expect(store.earlier(1)).toEqual([]);
  });

  it('keeps none in private windows, when the user does not want it, or once it was cleared', () => {
    const { store } = createStore();
    goTo(store, 'one', { incognito: true });
    store.ingest(1, [file('one.mp4')], 0);
    goTo(store, 'two', { incognito: true });
    expect(store.earlier(1)).toEqual([]);

    const plain = createStore(undefined, undefined, { keepEarlier: () => false }).store;
    goTo(plain, 'one');
    plain.ingest(1, [file('one.mp4')], 0);
    goTo(plain, 'two');
    expect(plain.earlier(1)).toEqual([]);

    const cleared = createStore().store;
    goTo(cleared, 'one');
    cleared.ingest(1, [file('one.mp4')], 0);
    goTo(cleared, 'two');
    cleared.forgetEarlier();
    expect(cleared.earlier(1)).toEqual([]);
  });

  it('counts as an earlier page as soon as it was left, whatever comes next', () => {
    const { store } = createStore();
    goTo(store, 'one');
    store.acceptDetector(1, 'doc-one', { origin: 'https://site1.test', automatic: false });
    store.ingest(1, [file('one.mp4'), file('photo.jpg', { domSource: 'img' })], 0);
    // Another document of the tab, such as a frame, says nothing about the page.
    store.leavePage(1, 'doc-frame');
    expect(store.records(1)).toHaveLength(2);
    store.leavePage(1, 'doc-one');
    expect(store.get(1)?.left).toBe(true);
    expect(store.records(1)).toEqual([]);
    expect(names(store.earlier(1))).toEqual(['one.mp4']);
    expect(store.detectors(1)).toEqual({});
    goTo(store, 'two');
    expect(store.get(1)?.left).toBeFalsy();
    expect(names(store.earlier(1))).toEqual(['one.mp4']);
  });

  it('belongs to the page again when the browser brings that page back', () => {
    const { store } = createStore();
    goTo(store, 'one');
    store.ingest(1, [file('one.mp4', { size: 2048 })], 0);
    store.leavePage(1, 'doc-one');
    goTo(store, 'one');
    expect(store.get(1)?.left).toBeFalsy();
    expect(store.earlier(1)).toEqual([]);
    // Its size is not found out again: the page has no reason to load the file once more.
    expect(store.records(1)).toMatchObject([{ filename: 'one.mp4', size: 2048 }]);
  });

  it('is gone at once when a page is left of which nothing may be kept', () => {
    const { store } = createStore();
    goTo(store, 'one', { incognito: true });
    store.ingest(1, [file('one.mp4')], 0);
    store.leavePage(1, 'doc-one');
    expect(store.records(1)).toEqual([]);
    expect(store.earlier(1)).toEqual([]);
  });

  it('has it again after the service worker was stopped', async () => {
    const { store, persistence } = createStore();
    goTo(store, 'one');
    store.ingest(1, [file('one.mp4')], 0);
    goTo(store, 'two');
    await store.flush();
    const restored = createStore(persistence).store;
    await restored.load();
    expect(names(restored.earlier(1))).toEqual(['one.mp4']);
  });
});
