import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { UI_PORT_NAME } from '../core/api';
import { DEFAULT_SETTINGS } from '../core/settings/settings';
import type { Browser } from '../platform/browser';
import type { DownloadManager } from './downloads';
import { PortHub } from './ports';
import { MemoryPersistence, TabStore } from './tab-store';

/** A page's connection as the browser hands it to the worker: messages only reach listeners that exist. */
function fakePort(name = UI_PORT_NAME) {
  const messageListeners: Array<(message: unknown) => void> = [];
  const disconnectListeners: Array<() => void> = [];
  const received: Array<{ type: string }> = [];
  const port = {
    name,
    sender: { id: 'self', url: 'chrome-extension://self/popup.html' },
    onMessage: {
      addListener: (listener: (message: unknown) => void) => messageListeners.push(listener),
    },
    onDisconnect: { addListener: (listener: () => void) => disconnectListeners.push(listener) },
    postMessage: (message: { type: string }) => received.push(message),
    disconnect: vi.fn(),
  };
  return {
    port: port as unknown as Browser.runtime.Port,
    received,
    disconnect: port.disconnect,
    fromPage: (message: unknown) => messageListeners.forEach((listener) => listener(message)),
    pageClosed: () => disconnectListeners.forEach((listener) => listener()),
  };
}

function hub(ready: Promise<unknown>) {
  const watching = { count: 0 };
  const downloads = {
    list: () => [],
    watch: () => {
      watching.count += 1;
      return () => {
        watching.count -= 1;
      };
    },
  } as unknown as DownloadManager;
  const ports = new PortHub({
    store: new TabStore(new MemoryPersistence(), {
      maxRecordsPerTab: 5,
      maxEarlierPerTab: 100,
      keepEarlier: () => true,
      maxTabs: 3,
      maxStoredBytes: 1_000_000,
      now: () => 1000,
      flushDelayMs: 0,
    }),
    downloads,
    settings: () => DEFAULT_SETTINGS,
    ready,
    extensionId: 'self',
    extensionOrigin: 'chrome-extension://self/',
  });
  return { ports, watching };
}

const subscribe = { type: 'subscribe', tabId: null, downloads: true, library: true };
const settle = () => new Promise((done) => setTimeout(done, 5));

describe('PortHub', () => {
  beforeEach(() => fakeBrowser.reset());

  it('answers a page that subscribed while the worker was still starting', async () => {
    let started = () => {};
    const { ports } = hub(new Promise<void>((done) => (started = done)));
    const page = fakePort();
    ports.connect(page.port);
    // Pages subscribe right after connecting, which is often what starts the worker.
    page.fromPage(subscribe);
    await settle();
    expect(page.received).toEqual([]);
    started();
    await settle();
    expect(page.received.map((message) => message.type)).toEqual(['downloads', 'library']);
  });

  it('stops following downloads for a page that closed while the worker was starting', async () => {
    let started = () => {};
    const { ports, watching } = hub(new Promise<void>((done) => (started = done)));
    const page = fakePort();
    ports.connect(page.port);
    page.fromPage(subscribe);
    page.pageClosed();
    started();
    await settle();
    expect(page.received).toEqual([]);
    expect(watching.count).toBe(0);
  });

  it('follows downloads while a page is open', async () => {
    const { ports, watching } = hub(Promise.resolve());
    const page = fakePort();
    ports.connect(page.port);
    page.fromPage(subscribe);
    await settle();
    expect(watching.count).toBe(1);
    page.pageClosed();
    expect(watching.count).toBe(0);
  });

  it('refuses connections that do not come from its own pages', () => {
    const { ports } = hub(Promise.resolve());
    const stranger = fakePort('something-else');
    ports.connect(stranger.port);
    expect(stranger.disconnect).toHaveBeenCalledOnce();
  });
});
