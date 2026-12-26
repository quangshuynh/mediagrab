import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OffscreenEvent, OffscreenRequest } from '../core/offscreen-protocol';
import { analyzeHls, parseHlsPlaylist } from '../core/streaming/hls';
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
  videoId: null,
  audioId: null,
  subtitleId: null,
  bitrate: null,
};

/** Waits for something that the assembler does by itself, however busy the computer is. */
const until = <T>(check: () => T) => vi.waitFor(check, { timeout: 5000, interval: 5 });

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
  /** Waits until so many segments have been asked for, by all attempts together. */
  const asked = (count: number) => until(() => expect(segments).toHaveLength(count));
  const sent = (type: OffscreenEvent['type']) => until(() => expect(ofType(type)).toHaveLength(1));
  const noFiles = () => until(() => expect([...files.keys()]).toEqual([]));

  it('removes files a previous session left behind', async () => {
    files.set('old-job-0.mp4', new Uint8Array(10));
    new StreamAssembler();
    await noFiles();
  });

  it('counts a job as active from the moment it is started', () => {
    const assembler = new StreamAssembler();
    assembler.start(request);
    expect(assembler.status()).toEqual({ activeJobs: ['job-1'], heldOutputs: 0 });
  });

  it('hands over the finished file and keeps it until it is released', async () => {
    const assembler = new StreamAssembler();
    assembler.start(request);
    await asked(1);
    segments[0]?.(captions());
    await sent('stream/ready');
    expect(files.size).toBe(1);
    await until(() => expect(assembler.status()).toEqual({ activeJobs: [], heldOutputs: 1 }));
    await assembler.release('job-1');
    expect(files.size).toBe(0);
    expect(assembler.status()).toEqual({ activeJobs: [], heldOutputs: 0 });
  });

  it('leaves no file behind when cancelled while one is being written', async () => {
    const assembler = new StreamAssembler();
    assembler.start(request);
    await asked(1);
    expect(files.size).toBe(1);
    await assembler.release('job-1');
    expect([...files.keys()]).toEqual([]);
    expect(ofType('stream/failed')).toEqual([]);
  });

  it('keeps the files of a second attempt apart from the first', async () => {
    const assembler = new StreamAssembler();
    assembler.start(request);
    await asked(1);
    assembler.start(request);
    await asked(2);
    segments[1]?.(captions());
    await sent('stream/ready');
    // Only the second attempt is left, and it finished undisturbed.
    await until(() => expect(files.size).toBe(1));
    const [content] = [...files.values()];
    expect(new TextDecoder().decode(content)).toContain('WEBVTT');
  });

  it('reports a failure and removes what it wrote', async () => {
    const assembler = new StreamAssembler();
    assembler.start(request);
    await asked(1);
    segments[0]?.(new Response('', { status: 404 }));
    await sent('stream/failed');
    expect(ofType('stream/failed')).toMatchObject([{ jobId: 'job-1', code: 'invalid' }]);
    await noFiles();
    await until(() => expect(assembler.status()).toEqual({ activeJobs: [], heldOutputs: 0 }));
  });
});

describe('streams whose addresses are signed for a while', () => {
  const MASTER = 'https://video.test/lesson.m3u8?token=t';
  /** The addresses of an answer to the request for the stream. */
  const quality = (answer: number, expires = 4_000_000_000) =>
    `https://video.test/answer-${answer}/rendition.m3u8?expires=${expires}`;
  let asked: string[];
  let refused: (url: string) => boolean;
  let events: OffscreenEvent[];

  beforeEach(() => {
    fakeStorage();
    asked = [];
    refused = () => false;
    events = [];
    vi.spyOn(ext.runtime, 'sendMessage').mockImplementation(((event: OffscreenEvent) => {
      events.push(event);
      return Promise.resolve();
    }) as never);
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(url);
      if (refused(url)) return Promise.resolve(new Response('', { status: 403 }));
      const answers = asked.filter((one) => one === MASTER).length + 1;
      const body =
        url === MASTER
          ? `#EXTM3U
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="English",LANGUAGE="en",URI="${quality(answers)}"
#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,SUBTITLES="s"
/video.m3u8`
          : url.includes('rendition.m3u8')
            ? PLAYLIST
            : 'WEBVTT\n\n00:00.000 --> 00:01.000\nHi\n';
      return Promise.resolve(new Response(body));
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  /** Downloads the subtitles, as chosen when the stream was read. */
  async function download(uri: string, id = subtitleId()) {
    const assembler = new StreamAssembler();
    const chosen = { manifestUrl: MASTER, subtitleUri: uri, subtitleId: id };
    const before = events.length;
    assembler.start({ ...request, ...chosen });
    return until(() => {
      const end = events.slice(before).find((event) => event.type !== 'stream/progress');
      if (!end) throw new Error('The download has not ended yet.');
      return end;
    });
  }
  const subtitleId = () =>
    analyzeHls(
      parseHlsPlaylist(
        '#EXTM3U\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="English",LANGUAGE="en",URI="x"\n' +
          '#EXT-X-STREAM-INF:BANDWIDTH=1\ny',
        MASTER,
      ),
    ).subtitles[0]?.id ?? '';

  it('are used as they are while they work', async () => {
    expect(await download(quality(1))).toMatchObject({ type: 'stream/ready' });
    expect(asked[0]).toBe(quality(1));
    expect(asked).not.toContain(MASTER);
  });

  it('are asked for anew once they have expired', async () => {
    expect(await download(quality(1, 1_000_000_000))).toMatchObject({ type: 'stream/ready' });
    expect(asked.slice(0, 2)).toEqual([MASTER, quality(2)]);
  });

  it('are asked for anew when the server no longer takes them', async () => {
    refused = (url) => url === quality(1);
    expect(await download(quality(1))).toMatchObject({ type: 'stream/ready' });
    expect(asked.slice(0, 3)).toEqual([quality(1), MASTER, quality(2)]);
  });

  it('are asked for only once more when the server refuses the stream itself', async () => {
    refused = () => true;
    expect(await download(quality(1))).toMatchObject({ type: 'stream/failed' });
    expect(asked).toEqual([quality(1), MASTER]);
    asked = [];
    refused = (url) => url !== MASTER;
    expect(await download(quality(1))).toMatchObject({ type: 'stream/failed' });
    expect(asked).toEqual([quality(1), MASTER, quality(2)]);
  });

  it('end the download when the stream no longer has the chosen track', async () => {
    const answer = await download(quality(1, 1_000_000_000), 'another');
    expect(answer).toMatchObject({
      type: 'stream/failed',
      error: expect.stringContaining('no longer offers') as string,
    });
  });
});
