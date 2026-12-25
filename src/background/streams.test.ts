import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { createJob } from '../core/download/state';
import type { DownloadJob } from '../core/download/types';
import type { OffscreenRequest } from '../core/offscreen-protocol';
import { ext } from '../platform/browser';
import { StreamCoordinator } from './streams';

/** A mock that resolves to what `run` returns (the browser API types also declare callback overloads). */
const implementation = (run: (...args: never[]) => unknown) => run as never;

function streamJob(): DownloadJob {
  const job = createJob({
    id: 'job-1',
    kind: 'stream',
    url: 'https://cdn.test/master.m3u8',
    filename: 'MediaGrab/clip.mp4',
    saveAs: false,
    maxAttempts: 1,
    media: null,
    incognito: false,
    now: 0,
  });
  return {
    ...job,
    stream: {
      protocol: 'hls',
      manifestUrl: job.url,
      videoUri: 'v',
      audioUri: null,
      subtitleUri: null,
      videoId: 'v',
      audioId: 'a',
      subtitleId: null,
      segmentsDone: 0,
      segmentsTotal: 0,
      phase: 'planning',
      outputs: [],
    },
  };
}

const settle = () => new Promise((done) => setTimeout(done, 0));

/** The browser's side: at most one offscreen document, which answers messages while it is open. */
function fakeOffscreen() {
  const state = {
    open: false,
    created: 0,
    messages: [] as string[],
    active: new Set<string>(),
    /** Analyses in progress, answered by the test. */
    analyses: [] as Array<() => void>,
    /** Holds back the answer to a release. */
    slowRelease: null as Promise<void> | null,
  };
  Object.assign(ext.runtime, {
    getContexts: () => Promise.resolve(state.open ? [{}] : []),
  });
  Object.assign(ext, {
    offscreen: {
      createDocument: async () => {
        await settle();
        if (state.open) throw new Error('Only a single offscreen document may be created.');
        state.open = true;
        state.created += 1;
      },
      closeDocument: async () => {
        await settle();
        state.open = false;
        state.active.clear();
        for (const answer of state.analyses.splice(0)) answer();
      },
    },
  });
  vi.spyOn(ext.runtime, 'sendMessage').mockImplementation((async (message: OffscreenRequest) => {
    if (!state.open) throw new Error('Could not establish connection.');
    state.messages.push(message.type);
    switch (message.type) {
      case 'start':
        state.active.add(message.jobId);
        return { ok: true };
      case 'release':
        await state.slowRelease;
        state.active.delete(message.jobId);
        return { ok: true };
      case 'status':
        return { activeJobs: [...state.active], heldOutputs: 0 };
      case 'analyze':
        await new Promise<void>((done) => state.analyses.push(done));
        if (!state.open) throw new Error('The message port closed before a response was received.');
        return { ok: true, analysis: message.url };
    }
  }) as never);
  return state;
}

describe('StreamCoordinator', () => {
  beforeEach(() => fakeBrowser.reset());

  it('waits for the stream document being created before sending it work', async () => {
    // The browser lists a new offscreen document before its script listens for
    // messages; sending earlier fails with "Receiving end does not exist".
    let created = false;
    let listening = false;
    let finishCreating = () => {};
    const runtime = ext.runtime as unknown as { getContexts: () => Promise<unknown[]> };
    runtime.getContexts = () => Promise.resolve(created ? [{}] : []);
    const createDocument = vi.spyOn(ext.offscreen, 'createDocument').mockImplementation(
      implementation(() => {
        created = true;
        return new Promise<void>((resolve) => {
          finishCreating = () => {
            listening = true;
            resolve();
          };
        });
      }),
    );
    vi.spyOn(ext.runtime, 'sendMessage').mockImplementation(
      implementation(() =>
        listening
          ? Promise.resolve({ ok: true, analysis: null })
          : Promise.reject(
              new Error('Could not establish connection. Receiving end does not exist.'),
            ),
      ),
    );

    const streams = new StreamCoordinator();
    // The popup and the user ask for two streams at once.
    const first = streams.analyze('https://cdn.test/a.m3u8', 'hls');
    await vi.waitFor(() => expect(createDocument).toHaveBeenCalled());
    const second = streams.analyze('https://cdn.test/b.m3u8', 'hls');
    // Let the second request go as far as it will before the document is ready.
    await new Promise((resolve) => setTimeout(resolve, 20));
    finishCreating();

    await expect(first).resolves.toMatchObject({ ok: true });
    await expect(second).resolves.toMatchObject({ ok: true });
    expect(createDocument).toHaveBeenCalledOnce();
  });

  it('closes the document when the last download is released', async () => {
    const document = fakeOffscreen();
    const streams = new StreamCoordinator();
    await streams.start(streamJob());
    await settle();
    expect(document.open).toBe(true);
    await streams.release('job-1');
    expect(document.open).toBe(false);
  });

  it('closes the document after an analysis', async () => {
    const document = fakeOffscreen();
    const streams = new StreamCoordinator();
    const analysis = streams.analyze('https://cdn.test/a.m3u8', 'hls');
    await settle();
    await settle();
    document.analyses[0]?.();
    expect(await analysis).toMatchObject({ ok: true });
    await settle();
    await settle();
    expect(document.open).toBe(false);
  });

  it('does not close the document while a stream is being analysed', async () => {
    const document = fakeOffscreen();
    const streams = new StreamCoordinator();
    await streams.start(streamJob());
    const analysis = streams.analyze('https://cdn.test/a.m3u8', 'hls');
    await settle();
    await settle();
    await streams.release('job-1');
    expect(document.open).toBe(true);
    document.analyses[0]?.();
    expect(await analysis).toMatchObject({ ok: true });
  });

  it('starts a download again only after its last attempt is cleaned up', async () => {
    const document = fakeOffscreen();
    const streams = new StreamCoordinator();
    await streams.start(streamJob());
    let cleaned: () => void = () => undefined;
    document.slowRelease = new Promise((done) => (cleaned = done));
    const release = streams.release('job-1');
    const restart = streams.start(streamJob());
    await settle();
    expect(document.messages.filter((type) => type !== 'status')).toEqual(['start', 'release']);
    cleaned();
    await Promise.all([release, restart]);
    expect([...document.active]).toEqual(['job-1']);
    expect(document.open).toBe(true);
  });

  it('cancels a download that is still being started', async () => {
    const document = fakeOffscreen();
    const streams = new StreamCoordinator();
    const start = streams.start(streamJob());
    await streams.release('job-1');
    await start;
    expect([...document.active]).toEqual([]);
  });

  it('works on after a failed start', async () => {
    const document = fakeOffscreen();
    const create = vi.spyOn(ext.offscreen, 'createDocument');
    create.mockRejectedValueOnce(new Error('No room'));
    const streams = new StreamCoordinator();
    await expect(streams.start(streamJob())).rejects.toThrow('No room');
    await streams.start(streamJob());
    expect([...document.active]).toEqual(['job-1']);
  });

  /** Stands in for the extension's own files, and tells which of them were deleted. */
  function fakeFiles(): string[] {
    const removed: string[] = [];
    const removeEntry = (name: string) => Promise.resolve(void removed.push(name));
    vi.stubGlobal('navigator', {
      storage: { getDirectory: () => Promise.resolve({ removeEntry }) },
    });
    return removed;
  }

  it('closes the document of a worker that was stopped while it read a manifest', async () => {
    const document = fakeOffscreen();
    fakeFiles();
    const stopped = new StreamCoordinator().analyze('https://cdn.test/slow.m3u8', 'hls');
    stopped.catch(() => undefined);
    await vi.waitFor(() => expect(document.analyses).toHaveLength(1));
    await new StreamCoordinator().cleanUp();
    expect(document.open).toBe(false);
    vi.unstubAllGlobals();
  });

  it('deletes files left behind by a closed browser, unless a download is running', async () => {
    const document = fakeOffscreen();
    const removed = fakeFiles();
    const streams = new StreamCoordinator();
    await streams.cleanUp();
    expect(removed).toEqual(['mediagrab-streams']);
    await streams.start(streamJob());
    await new StreamCoordinator().cleanUp(); // The worker restarted; the document is still busy.
    expect(removed).toHaveLength(1);
    expect(document.open).toBe(true);
    vi.unstubAllGlobals();
  });
});
