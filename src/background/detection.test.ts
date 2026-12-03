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

describe('DetectionService.handleHello', () => {
  const hello = (overrides: Record<string, unknown> = {}) => ({
    type: 'detector/hello' as const,
    pageUrl: 'https://player.video.test/embed/1',
    pageTitle: 'Player',
    frameUrl: 'https://player.video.test/embed/1',
    isTop: false,
    topOrigin: null,
    navigation: false,
    manual: true,
    meta: { siteName: null, author: null, publisher: null, license: null, licenseUrl: null },
    ...overrides,
  });

  it('applies site rules of the top page reported to an embedded frame', () => {
    const store = new TabStore(new MemoryPersistence(), {
      maxRecordsPerTab: 50,
      maxTabs: 5,
      now: () => 1000,
      flushDelayMs: 0,
    });
    const settings = {
      ...DEFAULT_SETTINGS,
      detection: { ...DEFAULT_SETTINGS.detection, blocklist: ['excluded.test'] },
    };
    const detection = new DetectionService(store, () => settings, 'chrome-extension://self/');
    // MediaGrab cannot see the tab's address (no access to the top page).
    const sender = { tab: { id: tabId, incognito: false } as never, frameId: 3 };
    expect(
      detection.handleHello(hello({ topOrigin: 'https://www.excluded.test' }), sender),
    ).toEqual({ active: false });
    expect(detection.handleHello(hello({ topOrigin: 'https://school.test' }), sender)).toEqual({
      active: true,
    });
    expect(store.get(tabId)?.pageUrl).toBe('https://school.test/');
  });

  it('starts a fresh page when a single-page app changes route', () => {
    const { store, detection } = setup();
    store.ingest(tabId, [], 3);
    const sender = {
      tab: { id: tabId, incognito: false } as never,
      frameId: 0,
      documentId: 'doc-new',
    };
    const pageKey = store.get(tabId)?.pageKey;
    detection.handleHello(
      hello({
        isTop: true,
        pageUrl: 'https://site.test/next/lesson-2',
        frameUrl: 'https://site.test/next/lesson-2',
        navigation: true,
      }),
      sender,
    );
    expect(store.get(tabId)?.pageKey).not.toBe(pageKey);
    expect(store.get(tabId)?.segmentCount).toBe(0);
    expect(store.get(tabId)?.pageUrl).toBe('https://site.test/next/lesson-2');
  });
});

describe('DetectionService.handleReport', () => {
  it("names the player of a provider's video page after the page", () => {
    const store = new TabStore(new MemoryPersistence(), {
      maxRecordsPerTab: 50,
      maxTabs: 5,
      now: () => 1000,
      flushDelayMs: 0,
    });
    const pageUrl = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
    store.startPage(tabId, { documentId: 'doc', pageUrl, pageTitle: '', incognito: false });
    const detection = new DetectionService(
      store,
      () => DEFAULT_SETTINGS,
      'chrome-extension://self/',
    );
    detection.handleReport(
      {
        type: 'detector/report',
        pageUrl,
        pageTitle: 'Me at the zoo - YouTube',
        frameUrl: pageUrl,
        isTop: true,
        topOrigin: null,
        frameOrigins: [],
        stats: null,
        items: [
          {
            url: 'blob:https://www.youtube.com/0b9c1f2e-1111-4222-8333-944455556666',
            source: 'video',
            mime: null,
            width: 640,
            height: 360,
            duration: 19,
            live: false,
            title: null,
            thumbnailUrl: null,
            track: null,
            variants: [],
            ad: false,
            thumbnailOf: null,
            element: 'v1',
            player: { started: true, encrypted: false, mediaSource: true, audio: false },
            initiator: null,
            partial: false,
          },
        ],
      },
      { tab: { id: tabId, incognito: false } as never, frameId: 0 },
    );
    expect(store.records(tabId)).toMatchObject([
      { title: 'Me at the zoo', provider: 'youtube', unsupported: { code: 'official-download' } },
    ]);
  });
});
