import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SegmentRef } from '../core/streaming/plan';
import { joinSegments, READ_AHEAD_BYTES } from './joining';

const segment = (name: string, extra: Partial<SegmentRef> = {}): SegmentRef => ({
  url: `https://cdn.test/${name}`,
  byteRange: null,
  ...extra,
});

/** Serves each segment from a stream the test controls or a ready answer. */
function serve(files: Record<string, () => Response | Promise<Response>>) {
  const requested: string[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    const name = url.slice('https://cdn.test/'.length);
    requested.push(name);
    const file = files[name];
    return file ? Promise.resolve(file()) : Promise.resolve(new Response('', { status: 404 }));
  });
  return requested;
}

function collector() {
  const written: number[] = [];
  return {
    written,
    text: () => String.fromCharCode(...written),
    write: (chunk: Uint8Array) => {
      written.push(...chunk);
      return Promise.resolve();
    },
  };
}

const settle = () => new Promise((done) => setTimeout(done, 5));

describe('joinSegments', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('writes segments in order whichever arrives first', async () => {
    let answerSecond: (response: Response) => void = () => undefined;
    const requested = serve({
      a: () => new Response('A'),
      b: () => new Promise<Response>((resolve) => (answerSecond = resolve)),
      c: () => new Response('CCC'),
    });
    const file = collector();
    const done = joinSegments(
      [segment('a'), segment('b', { discontinuity: true }), segment('c')],
      new AbortController().signal,
      { write: file.write },
    );
    await settle();
    expect(requested).toEqual(['a', 'b', 'c']);
    expect(file.text()).toBe('A');
    answerSecond(new Response('BB'));
    expect(await done).toEqual({ segmentStarts: [0, 1, 3], breaks: [1] });
    expect(file.text()).toBe('ABBCCC');
  });

  it('asks for the first segment alone: a server that refuses it gets no more requests', async () => {
    const requested = serve({});
    const done = joinSegments(
      ['a', 'b', 'c', 'd', 'e'].map((name) => segment(name)),
      new AbortController().signal,
      collector(),
    );
    await expect(done).rejects.toThrow('HTTP 404');
    expect(requested).toEqual(['a']);
  });

  it('fetches a few segments at a time', async () => {
    const names = Array.from({ length: 10 }, (_, index) => `s${index}`);
    let answerSecond: (response: Response) => void = () => undefined;
    const requested = serve(
      Object.fromEntries(
        names.map((name) => [
          name,
          name === 's1'
            ? () => new Promise<Response>((resolve) => (answerSecond = resolve))
            : () => new Response(name.slice(1)),
        ]),
      ),
    );
    const file = collector();
    const done = joinSegments(
      names.map((name) => segment(name)),
      new AbortController().signal,
      {
        write: file.write,
      },
    );
    await settle();
    // The first one is complete, and four are under way.
    expect(requested).toEqual(names.slice(0, 5));
    answerSecond(new Response('1'));
    await done;
    expect(file.text()).toBe('0123456789');
  });

  it('does not collect large segments in memory before their turn', async () => {
    const MB = 1024 * 1024;
    let produced = 0;
    let endFirst: () => void = () => undefined;
    serve({
      small: () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(1));
              endFirst = () => controller.close();
            },
          }),
        ),
      large: () =>
        new Response(
          new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                if (produced === 100) controller.close();
                else {
                  produced += 1;
                  controller.enqueue(new Uint8Array(MB));
                }
              },
            },
            { highWaterMark: 0 },
          ),
        ),
    });
    let bytes = 0;
    const done = joinSegments([segment('small'), segment('large')], new AbortController().signal, {
      write: (chunk) => {
        bytes += chunk.byteLength;
        return Promise.resolve();
      },
    });
    await settle();
    expect(produced * MB).toBeGreaterThan(0);
    expect(produced * MB).toBeLessThanOrEqual(READ_AHEAD_BYTES + 2 * MB);
    endFirst();
    await done;
    expect(bytes).toBe(100 * MB + 1);
  });

  it('reports what was written and the size of a segment the server states', async () => {
    serve({ only: () => new Response('12345', { headers: { 'content-length': '5' } }) });
    const events: unknown[] = [];
    await joinSegments([segment('only')], new AbortController().signal, {
      write: () => Promise.resolve(),
      onSize: (index, size) => events.push(['size', index, size]),
      onBytes: (bytes) => events.push(['bytes', bytes]),
      onSegment: (index) => events.push(['segment', index]),
    });
    expect(events).toEqual([
      ['size', 0, 5],
      ['bytes', 5],
      ['segment', 0],
    ]);
  });

  it('stops everything when a segment cannot be fetched', async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      if (init.signal) signals.push(init.signal);
      if (url.endsWith('first')) return Promise.resolve(new Response('A'));
      return url.endsWith('missing')
        ? Promise.resolve(new Response('', { status: 404 }))
        : new Promise<Response>((_, reject) =>
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('', 'AbortError')),
            ),
          );
    });
    await expect(
      joinSegments(
        ['first', 'missing', 'b', 'c'].map((name) => segment(name)),
        new AbortController().signal,
        { write: () => Promise.resolve() },
      ),
    ).rejects.toThrow('HTTP 404');
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true, true, true]);
  });

  it('passes on a failure to write, such as a full disk', async () => {
    serve({ a: () => new Response('A'), b: () => new Response('B') });
    await expect(
      joinSegments([segment('a'), segment('b')], new AbortController().signal, {
        write: () => Promise.reject(new DOMException('No space', 'QuotaExceededError')),
      }),
    ).rejects.toThrow('No space');
  });
});
