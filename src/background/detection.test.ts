import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { DEFAULT_SETTINGS } from '../core/settings/settings';
import { DetectionService, type NetworkDetails } from './detection';
import { MemoryPersistence, TabStore } from './tab-store';

let tabId = 0;

beforeEach(async () => {
  fakeBrowser.reset();
  const tab = await fakeBrowser.tabs.create({ url: 'https://site.test/next' });
  tabId = tab.id ?? 0;
});

function setup() {
  const store = new TabStore(new MemoryPersistence(), {
    maxRecordsPerTab: 50,
    maxTabs: 5,
    now: () => 1000,
    flushDelayMs: 0,
  });
  store.startPage(tabId, {
    documentId: 'doc-new',
    pageUrl: 'https://site.test/next',
    pageTitle: 'Next',
    incognito: false,
  });
  const detection = new DetectionService(store, () => DEFAULT_SETTINGS, 'chrome-extension://self/');
  return { store, detection };
}

const response = (overrides: Partial<NetworkDetails>): NetworkDetails => ({
  url: 'https://cdn.site.test/clip.mp4',
  type: 'media',
  statusCode: 200,
  responseHeaders: [{ name: 'Content-Type', value: 'video/mp4' }],
  tabId,
  frameId: 0,
  documentId: 'doc-new',
  documentLifecycle: 'active',
  ...overrides,
});

describe('DetectionService.handleNetwork', () => {
  it('records media requested by the active page', async () => {
    const { store, detection } = setup();
    await detection.handleNetwork(response({}));
    expect(store.records(tabId).map((record) => record.url)).toEqual([
      'https://cdn.site.test/clip.mp4',
    ]);
  });

  it('ignores late requests of a page that is being unloaded', async () => {
    const { store, detection } = setup();
    await detection.handleNetwork(
      response({ documentId: 'doc-old', documentLifecycle: 'pending_deletion' }),
    );
    expect(store.get(tabId)?.documentId).toBe('doc-new');
    expect(store.records(tabId)).toEqual([]);
  });

  it('ignores prerendering and back/forward-cached pages', async () => {
    const { store, detection } = setup();
    await detection.handleNetwork(response({ documentLifecycle: 'prerender' }));
    await detection.handleNetwork(response({ documentLifecycle: 'cached' }));
    expect(store.records(tabId)).toEqual([]);
  });

  it('ignores requests made by MediaGrab itself', async () => {
    const { store, detection } = setup();
    await detection.handleNetwork(response({ initiator: 'chrome-extension://self' }));
    expect(store.records(tabId)).toEqual([]);
  });
});
