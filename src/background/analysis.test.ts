import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyCandidate } from '../core/media/candidate';
import { classifyCandidate } from '../core/media/classify';
import type { MediaRecord, StreamAnalysis } from '../core/media/types';
import type { AnalyzeResult } from '../core/offscreen-protocol';
import { isUnavailable } from '../core/streaming/failure';
import { StreamAnalyzer } from './analysis';
import { MemoryPersistence, TabStore } from './tab-store';

const NOW = 1_750_000_000_000;
const analysis: StreamAnalysis = {
  protocol: 'hls',
  live: false,
  encrypted: false,
  encryption: null,
  duration: 12,
  video: [],
  audio: [
    {
      id: 'a',
      type: 'audio',
      label: 'Audio',
      uri: 'https://cdn.test/a.m3u8',
      width: null,
      height: null,
      bitrate: null,
      codecs: null,
      mime: null,
      language: null,
      hasMuxedAudio: false,
      audioGroupId: null,
      estimatedSize: null,
      isDefault: true,
    },
  ],
  subtitles: [],
};
const refused = (url: string): AnalyzeResult => ({
  ok: false,
  error: 'HTTP 403 while loading the manifest.',
  code: 'invalid',
  request: { url, status: 403 },
});

describe('StreamAnalyzer', () => {
  let store: TabStore;
  let answer: (url: string) => AnalyzeResult | Promise<AnalyzeResult>;
  let access: boolean;
  let online: boolean;
  const analyze = vi.fn((url: string) => Promise.resolve(answer(url)));
  let analyzer: StreamAnalyzer;

  beforeEach(() => {
    analyze.mockClear();
    answer = () => ({ ok: true, analysis });
    access = true;
    online = true;
    store = new TabStore(new MemoryPersistence(), {
      maxRecordsPerTab: 50,
      maxEarlierPerTab: 100,
      keepEarlier: () => true,
      maxTabs: 3,
      maxStoredBytes: 1_000_000,
      now: () => NOW,
      flushDelayMs: 0,
    });
    store.startPage(1, {
      documentId: 'doc',
      pageUrl: 'https://site.test/',
      pageTitle: 'Site',
      incognito: false,
    });
    analyzer = new StreamAnalyzer({
      store,
      streams: { analyze },
      hasAccess: () => Promise.resolve(access),
      online: () => online,
      now: () => NOW,
    });
  });

  const add = (...urls: string[]): string[] =>
    urls.map((url) => {
      const media = classifyCandidate(emptyCandidate(url, 'network'));
      if (media.kind !== 'media') throw new Error('expected media');
      store.ingest(1, [media], 0);
      return store.records(1).find((record) => record.url === url)?.id ?? '';
    });
  const stream = (id: string | undefined): MediaRecord['stream'] =>
    store.records(1).find((record) => record.id === id)?.stream ?? null;

  it('reads a manifest once, however many parts of the interface ask for it', async () => {
    const [id = ''] = add('https://cdn.test/one.m3u8');
    await Promise.all([
      analyzer.analyze(1, id),
      analyzer.analyze(1, id, { automatic: true }),
      analyzer.analyze(1, id),
    ]);
    expect(analyze).toHaveBeenCalledTimes(1);
    expect(stream(id)?.state).toBe('ready');
    // What is known already is not asked for again unless the user wants it.
    await analyzer.analyze(1, id, { automatic: true });
    expect(analyze).toHaveBeenCalledTimes(1);
  });

  it('says which of permission and refusal it was', async () => {
    const [id = ''] = add('https://cdn.test/one.m3u8');
    access = false;
    answer = (url) => ({
      ok: false,
      error: 'Could not load the manifest.',
      code: 'network',
      request: { url, status: null },
    });
    await analyzer.analyze(1, id);
    expect(stream(id)).toMatchObject({ state: 'failed', failure: { reason: 'permission' } });
    access = true;
    answer = refused;
    await analyzer.analyze(1, id);
    expect(stream(id)).toMatchObject({
      state: 'failed',
      failure: { reason: 'refused', status: 403, access: true },
    });
  });

  it('stops asking a server by itself that has refused twice', async () => {
    const ids = add(...['1', '2', '3', '4'].map((name) => `https://cdn.test/${name}.m3u8`));
    const [other = ''] = add('https://elsewhere.test/5.m3u8');
    answer = refused;
    for (const id of ids) await analyzer.analyze(1, id, { automatic: true });
    expect(analyze).toHaveBeenCalledTimes(2);
    expect(stream(ids[2])).toMatchObject({ state: 'pending', deferred: true });
    // Other servers are not concerned, and the user may always ask.
    await analyzer.analyze(1, other, { automatic: true });
    await analyzer.analyze(1, ids[2] ?? '');
    expect(analyze).toHaveBeenCalledTimes(4);
    expect(stream(ids[2])).toMatchObject({ state: 'failed', deferred: false });
  });

  it('also leaves out the streams that were waiting in line when the server refused', async () => {
    const ids = add(...Array.from({ length: 9 }, (_, index) => `https://cdn.test/${index}.m3u8`));
    answer = refused;
    await Promise.all(ids.map((id) => analyzer.analyze(1, id, { automatic: true })));
    expect(analyze).toHaveBeenCalledTimes(4);
    expect(stream(ids[8])).toMatchObject({ state: 'pending', deferred: true });
    // The user can still have one of them read.
    answer = () => ({ ok: true, analysis });
    await analyzer.analyze(1, ids[8] ?? '');
    expect(stream(ids[8])).toMatchObject({ state: 'ready' });
  });

  it('does not ask by itself for an address that has expired', async () => {
    const [id = ''] = add(`https://cdn.test/one.m3u8?expires=${NOW / 1000 - 10}&signature=x`);
    await analyzer.analyze(1, id, { automatic: true });
    expect(analyze).not.toHaveBeenCalled();
    expect(stream(id)).toMatchObject({ state: 'failed', failure: { reason: 'expired' } });
    // The computer's clock may be wrong: the user can still ask.
    await analyzer.analyze(1, id);
    expect(stream(id)?.state).toBe('ready');
  });

  it('asks again once the page has a new address for an expired one', async () => {
    const at = (seconds: number) =>
      `https://cdn.test/one.m3u8?expires=${NOW / 1000 + seconds}&signature=${seconds}`;
    const [id = ''] = add(at(-10));
    await analyzer.analyze(1, id, { automatic: true });
    add(at(300));
    expect(stream(id)?.state).toBe('pending');
    await analyzer.analyze(1, id, { automatic: true });
    expect(analyze).toHaveBeenCalledExactlyOnceWith(at(300), 'hls');
  });

  it('asks again for what could not be read when the user has the page scanned', async () => {
    const ids = add(...['1', '2', '3', '4'].map((name) => `https://cdn.test/${name}.m3u8`));
    const [read = ''] = add('https://elsewhere.test/5.m3u8');
    const askForAll = async () => {
      for (const id of [...ids, read]) await analyzer.analyze(1, id, { automatic: true });
    };
    answer = (url) => (url.includes('elsewhere') ? { ok: true, analysis } : refused(url));
    await askForAll();
    analyzer.recheck(1);
    for (const id of ids) {
      expect(stream(id)).toMatchObject({ state: 'pending', deferred: false, error: null });
    }
    expect(stream(read)?.state).toBe('ready');
    // The limit holds for the next round too.
    analyze.mockClear();
    await askForAll();
    expect(analyze).toHaveBeenCalledTimes(2);
  });

  it('checks streams again that waited for access, once it is granted', async () => {
    const [waiting = '', gone = ''] = add('https://cdn.test/one.m3u8', 'https://cdn.test/2.m3u8');
    access = false;
    answer = (url) =>
      url.includes('one')
        ? { ok: false, error: 'x', code: 'network', request: { url, status: null } }
        : { ok: false, error: 'x', code: 'invalid', request: { url, status: 404 } };
    await analyzer.analyze(1, waiting);
    await analyzer.analyze(1, gone);
    access = true;
    await analyzer.accessChanged();
    expect(stream(waiting)?.state).toBe('pending');
    expect(stream(gone)?.state).toBe('failed');
  });

  it('then also checks those that were left out because the server refused others', async () => {
    const urls = ['https://a.test/1', 'https://a.test/2', 'https://a.test/3', 'https://b.test/4'];
    const ids = add(...urls.map((url) => `${url}.m3u8`));
    const [closed = '', open = ''] = add('https://b.test/5.m3u8', 'https://b.test/6.m3u8');
    answer = refused;
    access = false;
    for (const id of ids) await analyzer.analyze(1, id, { automatic: true });
    access = true;
    for (const id of [closed, open]) await analyzer.analyze(1, id, { automatic: true });
    expect(ids.map((id) => stream(id)?.deferred === true)).toEqual([false, false, true, false]);
    expect(stream(open)?.deferred).toBe(true);
    analyzer = new StreamAnalyzer({
      store,
      streams: { analyze },
      hasAccess: (url) => Promise.resolve(url.includes('a.test')),
      online: () => online,
      now: () => NOW,
    });
    await analyzer.accessChanged();
    expect(ids.map((id) => stream(id)?.state)).toEqual(['pending', 'pending', 'pending', 'failed']);
    expect(stream(ids[2])?.deferred).toBe(false);
    expect(stream(open)?.deferred).toBe(true);
  });

  it('does so also when another server than that of the streams had refused', async () => {
    const isQuality = (url: string) => url.includes('quality.test');
    analyzer = new StreamAnalyzer({
      store,
      streams: { analyze },
      hasAccess: (url) => Promise.resolve(access || !isQuality(url)),
      online: () => online,
      now: () => NOW,
    });
    access = false;
    answer = (url) => refused(url.replace('school.test', 'quality.test'));
    const ids = add(...[1, 2, 3].map((lesson) => `https://school.test/${lesson}.m3u8`));
    for (const id of ids) await analyzer.analyze(1, id, { automatic: true });
    expect(ids.map((id) => stream(id)?.deferred === true)).toEqual([false, false, true]);
    access = true;
    await analyzer.accessChanged();
    expect(ids.map((id) => stream(id)?.state)).toEqual(['pending', 'pending', 'pending']);
    expect(ids.map((id) => stream(id)?.deferred)).toEqual([false, false, false]);
  });

  it('also reads streams of earlier pages when the user asks, and says where to go', async () => {
    const [id = ''] = add('https://cdn.test/one.m3u8');
    store.startPage(1, {
      documentId: 'next',
      pageUrl: 'https://site.test/next',
      pageTitle: 'Next',
      incognito: false,
    });
    answer = refused;
    const failed = await analyzer.analyze(1, id);
    expect(failed?.stream?.error).toContain('open its page again');
    answer = () => ({ ok: true, analysis });
    expect(await analyzer.analyze(1, id)).toMatchObject({ stream: { state: 'ready' } });
    expect(store.records(1)).toEqual([]);
  });

  it('works on a few manifests at a time', async () => {
    const ids = add(...Array.from({ length: 10 }, (_, index) => `https://cdn${index}.test/v.m3u8`));
    let running = 0;
    let most = 0;
    answer = async () => {
      most = Math.max(most, ++running);
      await new Promise((done) => setTimeout(done, 5));
      running -= 1;
      return { ok: true, analysis };
    };
    await Promise.all(ids.map((id) => analyzer.analyze(1, id)));
    expect(analyze).toHaveBeenCalledTimes(10);
    expect(most).toBeLessThanOrEqual(4);
  });

  it('does not blame the server when the reader of streams does not answer', async () => {
    const [id = ''] = add('https://cdn.test/one.m3u8');
    answer = () => {
      throw new Error('Could not establish connection. Receiving end does not exist.');
    };
    await analyzer.analyze(1, id);
    expect(stream(id)?.failure).toMatchObject({ reason: 'internal', status: null, origin: null });
    expect(stream(id)?.error).toMatch(/inside MediaGrab.*Check again/);
    // Nothing is known about the stream yet, so it is not called unavailable either.
    expect(isUnavailable(stream(id))).toBe(false);
  });

  it('survives a stream that is gone when the answer arrives', async () => {
    const [id = ''] = add('https://cdn.test/one.m3u8');
    answer = () => {
      store.removeTab(1);
      return { ok: true, analysis };
    };
    await expect(analyzer.analyze(1, id)).resolves.toBeNull();
    await expect(analyzer.analyze(1, 'unknown')).resolves.toBeNull();
  });
});
