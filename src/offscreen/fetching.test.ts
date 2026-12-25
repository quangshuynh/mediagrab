import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamError } from '../core/streaming/hls';
import type { SegmentRef } from '../core/streaming/plan';
import { fetchManifest, IDLE_TIMEOUT_MS, request, segmentChunks } from './fetching';

/** A CDN that, like the browser's CORS check, refuses requests sent with cookies. */
function cdnAllowingAnySiteWithoutCookies() {
  return vi.fn((_url: string, init?: RequestInit) =>
    init?.credentials === 'include'
      ? Promise.reject(new TypeError('Failed to fetch'))
      : Promise.resolve(new Response('#EXTM3U')),
  );
}

describe('request', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('repeats a request that failed with cookies without them, then remembers the origin', async () => {
    const fetch = cdnAllowingAnySiteWithoutCookies();
    vi.stubGlobal('fetch', fetch);
    const response = await request('https://cdn-a.test/v/master.m3u8');
    expect(await response.text()).toBe('#EXTM3U');
    await request('https://cdn-a.test/v/segment-1.ts');
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.credentials])).toEqual([
      ['https://cdn-a.test/v/master.m3u8', 'include'],
      ['https://cdn-a.test/v/master.m3u8', 'omit'],
      ['https://cdn-a.test/v/segment-1.ts', 'omit'],
    ]);
  });

  it('sends cookies to origins that accept them', async () => {
    const fetch = vi.fn(() => Promise.resolve(new Response('ok')));
    vi.stubGlobal('fetch', fetch);
    await request('https://site-b.test/stream.m3u8');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]).toEqual([
      'https://site-b.test/stream.m3u8',
      expect.objectContaining({ credentials: 'include' }),
    ]);
  });

  it('goes on sending cookies after a connection to a site that takes them breaks', async () => {
    const credentials: unknown[] = [];
    let online = true;
    vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
      credentials.push(init?.credentials);
      if (init?.credentials === 'omit') return Promise.resolve(new Response('', { status: 403 }));
      return online
        ? Promise.resolve(new Response('ok'))
        : Promise.reject(new TypeError('Failed to fetch'));
    });
    await request('https://members.test/1.ts');
    online = false;
    // A server that needs the cookies answers 403 without them: that is not the reason to report.
    await expect(request('https://members.test/2.ts')).rejects.toThrow('Failed to fetch');
    online = true;
    expect((await request('https://members.test/2.ts')).status).toBe(200);
    expect(credentials.at(-1)).toBe('include');
  });

  it('tries with cookies again after a refusal: the user may have given access since', async () => {
    let access = false;
    vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
      if (init?.credentials === 'omit') return Promise.resolve(new Response('', { status: 403 }));
      return access
        ? Promise.resolve(new Response('for members'))
        : Promise.reject(new TypeError('Failed to fetch'));
    });
    expect((await request('https://club.test/lesson.m3u8')).status).toBe(403);
    access = true;
    expect((await request('https://club.test/lesson.m3u8')).status).toBe(200);
  });

  it('does not repeat timeouts or cancellations', async () => {
    const timeout = new DOMException('The operation timed out.', 'TimeoutError');
    const fetch = vi.fn(() => Promise.reject(timeout));
    vi.stubGlobal('fetch', fetch);
    await expect(request('https://cdn-c.test/slow.m3u8')).rejects.toBe(timeout);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

const FILE = Uint8Array.from({ length: 1000 }, (_, index) => index % 251);

interface Reply {
  /** How the body arrives: byte counts, pauses in milliseconds, or a broken connection. */
  body: Array<number | { pause: number } | 'break'>;
  ignoreRange?: boolean;
  headers?: Record<string, string>;
}

function pause(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((done) => {
    setTimeout(done, ms);
    signal?.addEventListener('abort', () => done());
  });
}

/** A server for one file whose replies are scripted. The last reply is repeated. */
function serve(...replies: Reply[]) {
  const ranges: Array<string | null> = [];
  const seen = { cancelled: 0, sent: 0 };
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
    const range = new Headers(init.headers).get('range');
    ranges.push(range);
    const reply = replies[Math.min(ranges.length, replies.length) - 1];
    if (!reply) throw new Error('no reply');
    const [, first, last] = /bytes=(\d+)-(\d*)/.exec(range ?? '') ?? [];
    const partial = range != null && !reply.ignoreRange;
    let position = partial ? Number(first) : 0;
    const end = partial && last ? Number(last) + 1 : FILE.length;
    const steps = [...reply.body];
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          let step = steps.shift();
          while (typeof step === 'object') {
            await pause(step.pause, init.signal);
            step = steps.shift();
          }
          if (init.signal?.aborted) controller.error(init.signal.reason);
          else if (step === 'break') controller.error(new TypeError('network error'));
          else if (step == null || position >= end) controller.close();
          else {
            const chunk = FILE.slice(position, Math.min(end, position + step));
            position += chunk.length;
            seen.sent += chunk.length;
            controller.enqueue(chunk);
          }
        },
        cancel: () => void (seen.cancelled += 1),
      },
      { highWaterMark: 0 },
    );
    return Promise.resolve(
      new Response(body, {
        status: partial ? 206 : 200,
        headers: {
          'content-length': String(end - position),
          ...(partial ? { 'content-range': `bytes ${position}-${end - 1}/${FILE.length}` } : {}),
          ...reply.headers,
        },
      }),
    );
  });
  return { ranges, seen };
}

async function collect(
  ref: Partial<SegmentRef> = {},
  signal = new AbortController().signal,
): Promise<Uint8Array> {
  const parts: number[] = [];
  const segment = { url: 'https://cdn.test/file.mp4', byteRange: null, ...ref };
  for await (const chunk of segmentChunks(segment, signal)) parts.push(...chunk);
  return Uint8Array.from(parts);
}

describe('segmentChunks', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Runs a transfer to its end while time passes as fast as it can. */
  async function finish<T>(work: Promise<T>): Promise<T> {
    let settled = false;
    const done = work.finally(() => (settled = true));
    done.catch(() => undefined);
    while (!settled) await vi.advanceTimersByTimeAsync(1000);
    return done;
  }

  it('waits for a slow server for as long as data keeps arriving', async () => {
    const slow = { pause: IDLE_TIMEOUT_MS - 5000 };
    const { ranges } = serve({ body: [200, slow, 200, slow, 200, slow, 200, slow, 200] });
    expect(await finish(collect())).toEqual(FILE);
    expect(ranges).toEqual([null]);
  });

  it('goes on where a silent connection stopped', async () => {
    const { ranges } = serve(
      { body: [300, { pause: IDLE_TIMEOUT_MS * 10 }] },
      { body: [350, 'break'] },
      { body: [350] },
    );
    expect(await finish(collect())).toEqual(FILE);
    expect(ranges).toEqual([null, 'bytes=300-', 'bytes=650-']);
  });

  it('goes on inside a byte range', async () => {
    const { ranges } = serve({ body: [100, 'break'] }, { body: [100] });
    const bytes = await finish(collect({ byteRange: { offset: 500, length: 200 } }));
    expect(bytes).toEqual(FILE.slice(500, 700));
    expect(ranges).toEqual(['bytes=500-699', 'bytes=600-699']);
  });

  it('skips what it has when the server cannot send a part', async () => {
    serve({ body: [300, 'break'] }, { body: [400, 400, 200], ignoreRange: true });
    expect(await finish(collect())).toEqual(FILE);
  });

  it('takes only the wanted part when the server sends the whole file', async () => {
    const { seen } = serve({ body: [100, 100, 100, 100, 100, 100], ignoreRange: true });
    const bytes = await finish(collect({ byteRange: { offset: 150, length: 100 } }));
    expect(bytes).toEqual(FILE.slice(150, 250));
    expect(seen).toEqual({ cancelled: 1, sent: 300 });
  });

  it('gives up after three attempts without any progress', async () => {
    const { ranges } = serve({ body: [300, 'break'] }, { body: ['break'] });
    await expect(finish(collect())).rejects.toMatchObject({
      code: 'network',
      message: 'The connection broke while loading a segment.',
    });
    expect(ranges).toEqual([null, 'bytes=300-', 'bytes=300-']);
  });

  it('completes over a connection that keeps breaking but makes progress', async () => {
    const { ranges } = serve({ body: [100, 'break'] });
    expect(await finish(collect())).toEqual(FILE);
    expect(ranges).toHaveLength(10);
  });

  it('does not join two versions of a file', async () => {
    serve(
      { body: [300, 'break'], headers: { 'last-modified': 'Mon, 30 Nov 2026 00:00:00 GMT' } },
      { body: [700], headers: { 'last-modified': 'Tue, 01 Dec 2026 00:00:00 GMT' } },
    );
    await expect(finish(collect())).rejects.toThrow('changed on the server');
  });

  it('stops at once when cancelled', async () => {
    const { ranges } = serve({ body: [100, { pause: 1e6 }] });
    const controller = new AbortController();
    const work = collect({}, controller.signal);
    work.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    await expect(work).rejects.toThrow('Cancelled');
    expect(ranges).toHaveLength(1);
  });

  it('asks a server only once that has never answered: MediaGrab may have no access to it', async () => {
    const fetch = vi.fn((_url: string, _init: RequestInit) =>
      Promise.reject(new TypeError('Failed to fetch')),
    );
    vi.stubGlobal('fetch', fetch);
    const url = 'https://members-only.test/1.ts';
    await expect(finish(collect({ url }))).rejects.toMatchObject({
      code: 'network',
      request: { url, status: null, readable: false },
    });
    expect(fetch.mock.calls.map(([, { credentials }]) => credentials)).toEqual(['include', 'omit']);
  });

  it('knows a broken connection to a server that has answered before', async () => {
    const answers = [() => Promise.resolve(new Response('one'))];
    const fetch = vi.fn(
      () => answers.shift()?.() ?? Promise.reject(new TypeError('Failed to fetch')),
    );
    vi.stubGlobal('fetch', fetch);
    await finish(collect({ url: 'https://far-away.test/1.ts' }));
    const url = 'https://far-away.test/2.ts';
    await expect(finish(collect({ url }))).rejects.toMatchObject({
      request: { url, status: null, readable: true },
    });
    // The first segment, and three attempts for the second, each with and without cookies.
    expect(fetch).toHaveBeenCalledTimes(1 + 3 * 2);
  });

  it('asks again when a server that is busy answers so to the first request', async () => {
    const answers = [new Response('', { status: 503 }), new Response('one')];
    vi.stubGlobal('fetch', () => Promise.resolve(answers.shift()));
    const bytes = await finish(collect({ url: 'https://busy.test/1.ts' }));
    expect(String.fromCharCode(...bytes)).toBe('one');
  });

  it('does not repeat a request the server refuses', async () => {
    const fetch = vi.fn(() => Promise.resolve(new Response('', { status: 403 })));
    vi.stubGlobal('fetch', fetch);
    await expect(finish(collect())).rejects.toThrow('HTTP 403');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('fetchManifest', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('stops reading an answer that is too large for a manifest', async () => {
    let sent = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          sent += 1;
          if (sent > 64) controller.close();
          else controller.enqueue(new Uint8Array(1024 * 1024));
        },
      },
      { highWaterMark: 0 },
    );
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(body)));
    await expect(fetchManifest('https://cdn.test/huge.m3u8')).rejects.toThrow(
      new StreamError('The manifest is too large.'),
    );
    expect(sent).toBeLessThan(20);
  });

  it('tells which request failed and how the server answered', async () => {
    const url = 'https://refusing.test/lesson.m3u8?token=t';
    const failing = (answer: () => Promise<Response>) => {
      vi.stubGlobal('fetch', answer);
      return fetchManifest(url).then(
        () => null,
        (error: unknown) => (error instanceof StreamError ? error : null),
      );
    };
    const broken = await failing(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(broken).toMatchObject({ code: 'network', request: { url, status: null } });
    expect(broken?.request?.timedOut).toBeFalsy();
    expect(broken?.request?.readable).toBe(false);
    const refused = await failing(() => Promise.resolve(new Response('', { status: 403 })));
    expect(refused).toMatchObject({ code: 'invalid', request: { url, status: 403 } });
    const cutShort = new ReadableStream({ start: (body) => body.error(new TypeError('reset')) });
    const cut = await failing(() => Promise.resolve(new Response(cutShort)));
    expect(cut).toMatchObject({ code: 'network', request: { url, status: null, readable: true } });
  });

  it('knows a broken connection to a server that has sent playlists before', async () => {
    vi.stubGlobal('fetch', cdnAllowingAnySiteWithoutCookies());
    await fetchManifest('https://open-lists.test/master.m3u8');
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    const readable = (url: string) =>
      fetchManifest(url).catch((error: unknown) => (error as StreamError).request?.readable);
    expect(await readable('https://open-lists.test/720p.m3u8')).toBe(true);
    expect(await readable('https://other-lists.test/720p.m3u8')).toBe(false);
    // It may let everyone read these, but not the pieces.
    const pieces = segmentChunks(
      { url: 'https://open-lists.test/1.ts', byteRange: null },
      new AbortController().signal,
    );
    await expect(pieces.next()).rejects.toMatchObject({ request: { readable: false } });
  });

  it('is not sure of a server that it read with cookies: access may have ended with the tab', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('#EXTM3U')));
    await fetchManifest('https://own-lists.test/master.m3u8');
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    await expect(fetchManifest('https://own-lists.test/720p.m3u8')).rejects.toMatchObject({
      request: { status: null, readable: false },
    });
  });

  it('tells a server that says nothing from one that cannot be reached', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal(
        'fetch',
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            );
          }),
      );
      const outcome = fetchManifest('https://silent.test/a.m3u8').catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(IDLE_TIMEOUT_MS + 1);
      expect(await outcome).toMatchObject({ request: { status: null, timedOut: true } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('says that an address has expired instead of blaming the sign-in', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('', { status: 403 })));
    const expired = 'https://expiring.test/lesson.m3u8?expires=1700000000&signature=s';
    await expect(fetchManifest(expired)).rejects.toThrow(/address has expired/);
    await expect(fetchManifest('https://expiring.test/lesson.m3u8')).rejects.toThrow(/refused/);
  });

  it('decodes text split between two pieces', async () => {
    const bytes = new TextEncoder().encode('#EXTM3U\n# Prüfung');
    const cut = bytes.indexOf(0xc3) + 1;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, cut));
        controller.enqueue(bytes.slice(cut));
        controller.close();
      },
    });
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(body)));
    expect((await fetchManifest('https://cdn.test/a.m3u8')).text).toBe('#EXTM3U\n# Prüfung');
  });
});
