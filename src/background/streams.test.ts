import { fakeBrowser } from 'wxt/testing/fake-browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ext } from '../platform/browser';
import { StreamCoordinator } from './streams';

/** A mock that resolves to what `run` returns (the browser API types also declare callback overloads). */
const implementation = (run: (...args: never[]) => unknown) => run as never;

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
});
