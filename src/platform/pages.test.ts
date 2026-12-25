import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { ext } from './browser';
import { openManager, openPopup } from './pages';

const MANAGER = 'chrome-extension://self/manager.html';
let pages: Array<{ documentUrl: string; tabId: number; windowId: number }>;

beforeEach(() => {
  fakeBrowser.reset();
  pages = [];
  Object.assign(ext.runtime, {
    getURL: (path: string) => `chrome-extension://self${path}`,
    getContexts: () => Promise.resolve(pages),
  });
});

const openTabs = async () => (await fakeBrowser.tabs.query({})).map(({ url }) => url);

describe('openManager', () => {
  it('opens the manager in a tab of its own', async () => {
    pages = [{ documentUrl: 'chrome-extension://self/popup.html', tabId: -1, windowId: -1 }];
    await openManager('downloads');
    expect(await openTabs()).toContain(`${MANAGER}#downloads`);
  });

  it('goes to the manager that is open already', async () => {
    const tab = await fakeBrowser.tabs.create({ url: `${MANAGER}#library`, active: false });
    await fakeBrowser.tabs.create({ url: 'https://site.test/', active: true });
    pages = [{ documentUrl: `${MANAGER}#library`, tabId: tab.id ?? 0, windowId: tab.windowId }];
    const focused = vi.spyOn(ext.windows, 'update').mockResolvedValue({} as never);
    const before = (await openTabs()).length;
    await openManager('settings');
    expect(await openTabs()).toHaveLength(before);
    expect(await fakeBrowser.tabs.get(tab.id ?? 0)).toMatchObject({ active: true });
    expect((await fakeBrowser.tabs.get(tab.id ?? 0))?.url).toBe(`${MANAGER}#settings`);
    expect(focused).toHaveBeenCalledWith(tab.windowId, { focused: true });
  });

  it('opens another when the one it knew has just been closed', async () => {
    pages = [{ documentUrl: `${MANAGER}#library`, tabId: 99, windowId: 1 }];
    vi.spyOn(ext.tabs, 'update').mockRejectedValue(new Error('No tab with id: 99.'));
    await openManager('library');
    expect(await openTabs()).toContain(`${MANAGER}#library`);
  });
});

describe('openPopup', () => {
  const popup = vi.fn(() => Promise.resolve());
  beforeEach(() => {
    popup.mockClear();
    Object.assign(ext, { action: { openPopup: popup } });
  });

  it('opens over the tab that the user looks at, and over no other', async () => {
    const tab = await fakeBrowser.tabs.create({ url: 'https://site.test/', active: true });
    expect(await openPopup(tab.id ?? 0)).toBe(true);
    expect(popup).toHaveBeenCalledWith({ windowId: tab.windowId });
    await fakeBrowser.tabs.create({ url: 'https://other.test/', active: true });
    expect(await openPopup(tab.id ?? 0)).toBe(false);
    expect(popup).toHaveBeenCalledTimes(1);
  });

  it('manages without it in browsers that do not allow it', async () => {
    const tab = await fakeBrowser.tabs.create({ url: 'https://site.test/', active: true });
    popup.mockRejectedValueOnce(new Error('Failed to open popup.'));
    expect(await openPopup(tab.id ?? 0)).toBe(false);
    Object.assign(ext, { action: {} });
    expect(await openPopup(tab.id ?? 0)).toBe(false);
  });
});
