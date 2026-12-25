import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { LibraryEntry } from '../core/api';
import { createJob } from '../core/download/state';
import { emptyCandidate } from '../core/media/candidate';
import { classifyCandidate } from '../core/media/classify';
import { DEFAULT_SETTINGS, SETTINGS_STORAGE_KEY } from '../core/settings/settings';
import { ext } from '../platform/browser';
import { setupBackground } from './index';
import { MemoryPersistence, TabStore } from './tab-store';

const ORIGIN = 'chrome-extension://self/';

vi.mock('../platform/browser', async (load) => ({
  ...(await load<object>()),
  // Node does not know the origin of extension addresses.
  extensionOrigin: () => ORIGIN,
  extensionUrl: (path: string) => new URL(path, ORIGIN).href,
}));

type Listener = (...args: never[]) => unknown;

/** The browser's side of an event: tests make it happen. */
function fakeEvent() {
  const listeners: Listener[] = [];
  return {
    addListener: (listener: Listener) => listeners.push(listener),
    hasListener: (listener: Listener) => listeners.includes(listener),
    happens: (...args: unknown[]) =>
      listeners.forEach((listener) => listener(...(args as never[]))),
  };
}

function fakeNotifications() {
  return { onClicked: fakeEvent(), create: vi.fn(), clear: vi.fn(() => Promise.resolve(true)) };
}

/** The parts of the browser that the background uses and `fakeBrowser` leaves out. */
function fakeApis() {
  const permissions = {
    onAdded: fakeEvent(),
    onRemoved: fakeEvent(),
    getAll: () => Promise.resolve({ origins: ['https://*/*'], permissions: [] }),
    contains: () => Promise.resolve(true),
  };
  const scripting = {
    getRegisteredContentScripts: () => Promise.resolve([]),
    registerContentScripts: () => Promise.resolve(),
    unregisterContentScripts: () => Promise.resolve(),
  };
  const downloads = {
    onChanged: fakeEvent(),
    show: vi.fn(),
    search: () => Promise.resolve([]),
    download: () => new Promise<number>(() => undefined),
  };
  const action = {
    setBadgeText: () => Promise.resolve(),
    setBadgeBackgroundColor: () => Promise.resolve(),
    setTitle: () => Promise.resolve(),
    openPopup: () => Promise.resolve(),
  };
  const webRequest = { onHeadersReceived: fakeEvent() };
  const contextMenus = {
    onClicked: fakeEvent(),
    items: [] as string[],
    removeAll: (done: () => void) => {
      contextMenus.items = [];
      done();
    },
    create: ({ id }: { id: string }, done: () => void) => {
      contextMenus.items.push(id);
      done();
    },
  };
  const commands = { onCommand: fakeEvent() };
  Object.assign(ext, {
    permissions,
    scripting,
    downloads,
    action,
    webRequest,
    contextMenus,
    commands,
  });
  Object.assign(ext.runtime, { onConnect: fakeEvent(), getContexts: () => Promise.resolve([]) });
  Object.assign(ext.tabs, { onReplaced: fakeEvent() });
  return { permissions, downloads, contextMenus, commands };
}

const settle = () => vi.advanceTimersByTimeAsync(300);

/** Sends a request as one of MediaGrab's own pages does. */
async function ask<T>(message: unknown): Promise<T> {
  const sender = { id: ext.runtime.id, url: `${ORIGIN}manager.html` };
  const answer = new Promise<T>((resolve) => {
    void fakeBrowser.runtime.onMessage.trigger(message, sender, resolve as never);
  });
  await vi.advanceTimersByTimeAsync(0);
  return answer;
}

const media = async () =>
  (await ask<{ records: LibraryEntry[] }>({ type: 'library/list' })).records;

/**
 * Leaves a video in the session storage, as an earlier run of the worker does.
 * Its tab may show another page since then.
 */
async function rememberVideo(lastSeenAt: number, nextPage?: string): Promise<number> {
  const { id: tabId = 0 } = await fakeBrowser.tabs.create({ url: 'https://example.com/watch' });
  const stored = new MemoryPersistence();
  const store = new TabStore(stored, {
    maxRecordsPerTab: 5,
    maxEarlierPerTab: 100,
    keepEarlier: () => true,
    maxTabs: 5,
    maxStoredBytes: 1_000_000,
    now: () => lastSeenAt,
    flushDelayMs: 0,
  });
  store.startPage(tabId, {
    documentId: 'doc',
    pageUrl: 'https://example.com/watch',
    pageTitle: 'A video',
    incognito: false,
  });
  const video = classifyCandidate(emptyCandidate('https://example.com/clip.mp4', 'dom'));
  if (video.kind !== 'media') throw new Error('expected media');
  store.ingest(tabId, [video], 0);
  if (nextPage) {
    const page = { documentId: 'next', pageUrl: nextPage, pageTitle: 'Next', incognito: false };
    store.startPage(tabId, page);
  }
  await store.flush();
  await fakeBrowser.storage.session.set(await stored.getAll());
  return tabId;
}

describe('background', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal('indexedDB', undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    fakeBrowser.reset();
  });

  it('shows the file when a notice is clicked, also right after notices were allowed', async () => {
    const { permissions, downloads } = fakeApis();
    Object.assign(ext, { notifications: undefined });
    setupBackground();
    await settle();
    // The browser adds the interface as soon as the user agrees.
    const notifications = fakeNotifications();
    Object.assign(ext, { notifications });
    permissions.onAdded.happens({ permissions: ['notifications'] });
    await settle();
    permissions.onAdded.happens({ origins: ['https://example.com/*'] });
    await settle();
    notifications.onClicked.happens('mediagrab:7');
    expect(downloads.show.mock.calls).toEqual([[7]]);
    expect(notifications.clear).toHaveBeenCalledWith('mediagrab:7');
  });

  it('makes the items of the menu once in a session', async () => {
    const { contextMenus } = fakeApis();
    setupBackground();
    await settle();
    expect(contextMenus.items).toHaveLength(2);
    // The worker sleeps and starts again. The browser has kept them.
    contextMenus.items = [];
    setupBackground();
    await settle();
    expect(contextMenus.items).toEqual([]);
    // The browser starts again, or MediaGrab has been updated.
    await fakeBrowser.storage.session.clear();
    setupBackground();
    await settle();
    expect(contextMenus.items).toHaveLength(2);
  });

  it('takes the items of the menu away while the user does not want them', async () => {
    const { contextMenus } = fakeApis();
    setupBackground();
    await settle();
    const choose = async (contextMenu: boolean) => {
      const settings = { ...DEFAULT_SETTINGS, quickGrab: { contextMenu } };
      await fakeBrowser.storage.local.set({ [SETTINGS_STORAGE_KEY]: settings });
      await settle();
    };
    await choose(false);
    expect(contextMenus.items).toEqual([]);
    await choose(true);
    expect(contextMenus.items).toHaveLength(2);
  });

  it('downloads what was picked in the menu, through the same queue as everything else', async () => {
    const { contextMenus } = fakeApis();
    const tabId = await rememberVideo(Date.now());
    setupBackground();
    await settle();
    contextMenus.onClicked.happens(
      { menuItemId: 'save-media', mediaType: 'video', srcUrl: 'https://example.com/clip.mp4' },
      { id: tabId },
    );
    await settle();
    expect(await ask({ type: 'downloads/list' })).toMatchObject({
      jobs: [{ url: 'https://example.com/clip.mp4', media: { title: 'clip' }, fromMenu: true }],
    });
    // What the user has read is not said again.
    contextMenus.onClicked.happens(
      { menuItemId: 'save-link', linkUrl: 'https://example.com/clip.mp4' },
      { id: tabId },
    );
    await settle();
    expect(await ask({ type: 'tab/state', tabId })).toMatchObject({
      note: { tone: 'info', message: 'This is already in the download queue.' },
    });
    await ask({ type: 'tab/note-seen', tabId });
    expect(await ask({ type: 'tab/state', tabId })).toMatchObject({ note: null });
  });

  it('opens the download manager on its shortcut', async () => {
    const { commands } = fakeApis();
    const opened = vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({} as never);
    setupBackground();
    await settle();
    commands.onCommand.happens('something-else');
    commands.onCommand.happens('open-downloads');
    await settle();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened.mock.calls[0]?.[0].url).toMatch(/manager\.html#downloads$/);
  });

  it('forgets media after the chosen time while it keeps running', async () => {
    fakeApis();
    await rememberVideo(Date.now());
    setupBackground();
    await settle();
    expect(await media()).toHaveLength(1);
    const minutes = DEFAULT_SETTINGS.privacy.mediaRetentionMinutes;
    await vi.advanceTimersByTimeAsync((minutes - 1) * 60_000);
    expect(await media()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(await media()).toEqual([]);
  });

  it('forgets media at once when a shorter time is chosen', async () => {
    fakeApis();
    await rememberVideo(Date.now() - 20 * 60_000);
    setupBackground();
    await settle();
    await fakeBrowser.storage.local.set({
      [SETTINGS_STORAGE_KEY]: {
        ...DEFAULT_SETTINGS,
        privacy: { ...DEFAULT_SETTINGS.privacy, mediaRetentionMinutes: 15 },
      },
    });
    await settle();
    expect(await media()).toEqual([]);
  });

  it('forgets media of earlier pages as soon as the user does not want them kept', async () => {
    fakeApis();
    await rememberVideo(Date.now(), 'https://example.com/next');
    setupBackground();
    await settle();
    expect(await media()).toMatchObject([{ earlier: true, pageUrl: 'https://example.com/watch' }]);
    await fakeBrowser.storage.local.set({
      [SETTINGS_STORAGE_KEY]: {
        ...DEFAULT_SETTINGS,
        privacy: { ...DEFAULT_SETTINGS.privacy, keepEarlierMedia: false },
      },
    });
    await settle();
    expect(await media()).toEqual([]);
  });

  it('forgets private downloads when the last private window is closed', async () => {
    fakeApis();
    const job = createJob({
      id: 'job-1',
      kind: 'direct',
      url: 'https://example.com/clip.mp4',
      filename: 'clip.mp4',
      saveAs: false,
      maxAttempts: 1,
      media: null,
      incognito: true,
      now: 0,
    });
    const windows = [{ incognito: false }, { incognito: true }];
    vi.spyOn(fakeBrowser.windows, 'getAll').mockImplementation(() =>
      Promise.resolve([...windows] as never),
    );
    const jobs = JSON.stringify([{ ...job, state: 'completed' }]);
    await fakeBrowser.storage.session.set({ 'downloads:jobs': jobs });
    setupBackground();
    await settle();
    await fakeBrowser.windows.onRemoved.trigger(1);
    await settle();
    expect(await ask<{ jobs: unknown[] }>({ type: 'downloads/list' })).toMatchObject({
      jobs: [{ id: 'job-1' }],
    });
    windows.pop();
    await fakeBrowser.windows.onRemoved.trigger(2);
    await settle();
    expect(await ask({ type: 'downloads/list' })).toEqual({ jobs: [] });
  });

  it('answers when what it stored earlier cannot be read', async () => {
    fakeApis();
    vi.spyOn(fakeBrowser.storage.session, 'get').mockRejectedValue(new Error('corrupt'));
    setupBackground();
    await settle();
    expect(await media()).toEqual([]);
    expect(await ask({ type: 'downloads/list' })).toEqual({ jobs: [] });
  });
});
