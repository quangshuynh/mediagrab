import { describe, expect, it } from 'vitest';
import { emptyCandidate, type MediaCandidate } from '../core/media/candidate';
import { classifyCandidate, type ClassifiedMedia } from '../core/media/classify';
import type { StreamAnalysis } from '../core/media/types';
import { applyStreamAnalysis } from '../core/streaming/apply';
import { MemoryPersistence, TabStore } from './tab-store';

function classified(url: string, overrides: Partial<MediaCandidate> = {}): ClassifiedMedia {
  const result = classifyCandidate({ ...emptyCandidate(url, 'dom'), ...overrides });
  if (result.kind !== 'media') throw new Error('expected media');
  return result;
}

function createStore(persistence = new MemoryPersistence(), clock = { now: 1000 }) {
  const store = new TabStore(persistence, {
    maxRecordsPerTab: 5,
    maxTabs: 3,
    now: () => clock.now,
    flushDelayMs: 0,
  });
  return { store, persistence, clock };
}

const page = (tabId: number, documentId = `doc-${tabId}`) => ({
  documentId,
  pageUrl: `https://site${tabId}.test/`,
  pageTitle: `Site ${tabId}`,
  incognito: false,
});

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

describe('TabStore stream parts', () => {
  const master = 'https://cdn.site.test/hls/master.m3u8?token=a';
  const rendition = (name: string) => `https://cdn.site.test/hls/${name}/index.m3u8?token=a`;
  const analysis = (uris: string[]): StreamAnalysis => ({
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
  });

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
    expect(store.detectors(1)).toEqual({ 'frame-doc': automatic('https://player.test') });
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
