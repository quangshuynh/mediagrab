import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OffscreenEvent, OffscreenRequest } from '../core/offscreen-protocol';
import { ext } from '../platform/browser';
import { StreamAssembler } from './assembler';

type StartRequest = Extract<OffscreenRequest, { type: 'start' }>;

/** The origin-private file system: a file that is being written cannot be removed. */
function fakeStorage() {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const open = new Set<string>();
  const folder = {
    getFileHandle: (name: string) => {
      if (!files.has(name)) files.set(name, new Uint8Array());
      return Promise.resolve({
        createWritable: () => {
          open.add(name);
          const parts: number[] = [];
          return Promise.resolve({
            write: (data: Uint8Array) => {
              parts.push(...data);
              return Promise.resolve();
            },
            close: () => {
              open.delete(name);
              files.set(name, Uint8Array.from(parts));
              return Promise.resolve();
            },
            abort: async () => {
              await new Promise((done) => setTimeout(done, 1));
              open.delete(name);
            },
          });
        },
        getFile: () => Promise.resolve(new File([files.get(name) ?? new Uint8Array()], name)),
      });
    },
    removeEntry: (name: string) => {
      if (open.has(name)) {
        return Promise.reject(new DOMException('locked', 'NoModificationAllowedError'));
      }
      files.delete(name);
      return Promise.resolve();
    },
  };
  const root = {
    getDirectoryHandle: () => Promise.resolve(folder),
    removeEntry: () => {
      files.clear();
      return Promise.resolve();
    },
  };
  vi.stubGlobal('navigator', {
    storage: {
      getDirectory: () => Promise.resolve(root),
      estimate: () => Promise.resolve({ quota: 1e12, usage: 0 }),
    },
  });
  return files;
}

const PLAYLIST = `#EXTM3U
#EXT-X-TARGETDURATION:4
#EXTINF:4,
a.vtt
#EXT-X-ENDLIST`;

const request: StartRequest = {
  target: 'offscreen',
  type: 'start',
  jobId: 'job-1',
  protocol: 'hls',
  manifestUrl: 'https://cdn.test/subs.m3u8',
  videoUri: null,
  audioUri: null,
  subtitleUri: 'https://cdn.test/subs.m3u8',
  bitrate: null,
};

const settle = (ms = 20) => new Promise((done) => setTimeout(done, ms));

describe('StreamAssembler', () => {
  let files: Map<string, Uint8Array<ArrayBuffer>>;
  let events: OffscreenEvent[];
  /** Answers to requests for the segment, in order. */
  let segments: Array<(response: Response) => void>;

  beforeEach(() => {
    files = fakeStorage();
    events = [];
    segments = [];
    vi.spyOn(ext.runtime, 'sendMessage').mockImplementation(((event: OffscreenEvent) => {
      events.push(event);
      return Promise.resolve();
    }) as never);
    vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
      url.endsWith('.m3u8')
        ? Promise.resolve(new Response(PLAYLIST))
        : new Promise<Response>((resolve, reject) => {
            segments.push(resolve);
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('', 'AbortError')),
            );
          }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const ofType = (type: OffscreenEvent['type']) => events.filter((event) => event.type === type);
  const captions = () => new Response('WEBVTT\n\n00:00.000 --> 00:01.000\nHi\n');

  it('removes files a previous session left behind', async () => {
    files.set('old-job-0.mp4', new Uint8Array(10));
    new StreamAssembler();
    await settle();
    expect([...files.keys()]).toEqual([]);
  });

  it('counts a job as active from the moment it is started', () => {
    const assembler = new StreamAssembler();
    assembler.start(request);
    expect(assembler.status()).toEqual({ activeJobs: ['job-1'], heldOutputs: 0 });
  });

  it('hands over the finished file and keeps it until it is released', async () => {
    const assembler = new StreamAssembler();
    assembler.start(request);
    await settle();
    segments[0]?.(captions());
    await settle();
    expect(ofType('stream/ready')).toHaveLength(1);
    expect(files.size).toBe(1);
    expect(assembler.status()).toEqual({ activeJobs: [], heldOutputs: 1 });
    await assembler.release('job-1');
    expect(files.size).toBe(0);
    expect(assembler.status()).toEqual({ activeJobs: [], heldOutputs: 0 });
  });

  it('leaves no file behind when cancelled while one is being written', async () => {
    const assembler = new StreamAssembler();
    assembler.start(request);
    await settle();
    expect(files.size).toBe(1);
    await assembler.release('job-1');
    expect([...files.keys()]).toEqual([]);
    expect(ofType('stream/failed')).toEqual([]);
  });

  it('keeps the files of a second attempt apart from the first', async () => {
    const assembler = new StreamAssembler();
    assembler.start(request);
    await settle();
    assembler.start(request);
    await settle();
    // Only the second attempt is left, and it finishes undisturbed.
    expect(files.size).toBe(1);
    segments[1]?.(captions());
    await settle();
    expect(ofType('stream/ready')).toHaveLength(1);
    const [content] = [...files.values()];
    expect(new TextDecoder().decode(content)).toContain('WEBVTT');
  });

  it('reports a failure and removes what it wrote', async () => {
    const assembler = new StreamAssembler();
    assembler.start(request);
    await settle();
    segments[0]?.(new Response('', { status: 404 }));
    await settle();
    expect(ofType('stream/failed')).toMatchObject([{ jobId: 'job-1', code: 'invalid' }]);
    expect([...files.keys()]).toEqual([]);
    expect(assembler.status()).toEqual({ activeJobs: [], heldOutputs: 0 });
  });
});
