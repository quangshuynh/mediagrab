import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { createJob } from '../core/download/state';
import { DEFAULT_SETTINGS } from '../core/settings/settings';
import { ext } from '../platform/browser';
import { DownloadManager, START_TIMEOUT_MS } from './downloads';
import type { StreamCoordinator } from './streams';

function createManager() {
  return new DownloadManager({
    settings: () => DEFAULT_SETTINGS,
    streams: {} as StreamCoordinator,
    now: () => Date.now(),
    recordHistory: () => Promise.resolve(),
    recordInventory: () => Promise.resolve(),
    notifyComplete: () => Promise.resolve(),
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
