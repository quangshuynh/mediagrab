import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { item } from '../content/scan';
import type { MediaRecord } from '../core/media/types';
import type { DetectorMessage } from '../core/messages';
import { DEFAULT_SETTINGS, type Settings } from '../core/settings/settings';
import { DetectionService, type NetworkDetails } from './detection';
import { MemoryPersistence, TabStore } from './tab-store';

type Hello = Extract<DetectorMessage, { type: 'detector/hello' }>;
type Report = Extract<DetectorMessage, { type: 'detector/report' }>;

let tabId = 0;

beforeEach(async () => {
  fakeBrowser.reset();
  const tab = await fakeBrowser.tabs.create({ url: 'https://site.test/next' });
  tabId = tab.id ?? 0;
});

function newStore(clock = { now: 1000 }) {
  return new TabStore(new MemoryPersistence(), {
    maxRecordsPerTab: 50,
    maxEarlierPerTab: 100,
    keepEarlier: () => true,
    maxTabs: 5,
    maxStoredBytes: 1_000_000,
    now: () => clock.now,
    flushDelayMs: 0,
  });
}

function setup() {
  const store = newStore();
  store.startPage(tabId, {
    documentId: 'doc-new',
    pageUrl: 'https://site.test/next',
    pageTitle: 'Next',
    incognito: false,
  });
  const detection = new DetectionService({
    store,
    settings: () => DEFAULT_SETTINGS,
    hasAccess: () => true,
    extensionOrigin: 'chrome-extension://self/',
  });
  return { store, detection };
}

/** Detection whose settings and site access can change while pages are open. */
function setupChanging(sites: string[], detectionSettings: Partial<Settings['detection']> = {}) {
  const clock = { now: 1000 };
  const store = newStore(clock);
  const state = {
    sites,
    settings: {
      ...DEFAULT_SETTINGS,
      detection: { ...DEFAULT_SETTINGS.detection, ...detectionSettings },
    } as Settings,
  };
  const detection = new DetectionService({
    store,
    settings: () => state.settings,
    hasAccess: (url) => state.sites.some((site) => new URL(url).hostname.endsWith(site)),
    extensionOrigin: 'chrome-extension://self/',
  });
  const change = (detectionChanges: Partial<Settings['detection']>) => {
    state.settings = {
      ...state.settings,
      detection: { ...state.settings.detection, ...detectionChanges },
    };
  };
  return { store, detection, state, change, clock };
}

/** The top document of the tab, as the browser describes it to the background. */
const topSender = (overrides: Record<string, unknown> = {}) => ({
  tab: { id: tabId, incognito: false } as never,
  frameId: 0,
  documentId: 'doc-top',
  ...overrides,
});
const frameSender = (overrides: Record<string, unknown> = {}) =>
  topSender({ frameId: 3, documentId: 'doc-frame', ...overrides });

const topHello = (overrides: Partial<Hello> = {}): Hello => ({
  type: 'detector/hello',
  pageUrl: 'https://school.test/lesson-1',
  pageTitle: 'Lesson 1',
  frameUrl: 'https://school.test/lesson-1',
  isTop: true,
  topOrigin: null,
  navigation: false,
  routeStartedAt: null,
  manual: false,
  meta: null,
  ...overrides,
});
const frameHello = (overrides: Partial<Hello> = {}): Hello =>
  topHello({
    pageUrl: 'https://player.video.test/embed/1',
    pageTitle: 'Player',
    frameUrl: 'https://player.video.test/embed/1',
    isTop: false,
    topOrigin: 'https://school.test',
    ...overrides,
  });

const reportOf = (hello: Hello, url: string): Report => ({
  type: 'detector/report',
  pageUrl: hello.pageUrl,
  pageTitle: hello.pageTitle,
  frameUrl: hello.frameUrl,
  isTop: hello.isTop,
  topOrigin: hello.topOrigin,
  frameOrigins: [],
  stats: null,
  items: [item(url, 'video')],
  gone: [],
});

const response = (overrides: Partial<NetworkDetails>): NetworkDetails => ({
  requestId: '1',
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

  it('follows a request to the address it was sent on to', async () => {
    const hello = topHello({
      pageUrl: 'https://site.test/next',
      frameUrl: 'https://site.test/next',
    });
    const requested = 'https://site.test/files/clip';
    const requestId = '7';
    // The request may be faster than the page's own report.
    for (const known of [true, false]) {
      const { store, detection } = setup();
      if (!known) store.removeTab(tabId);
      const report = () => {
        detection.handleHello(hello, topSender({ documentId: 'doc-new' }));
        detection.handleReport(reportOf(hello, requested), topSender({ documentId: 'doc-new' }));
      };
      if (known) report();
      await detection.handleNetwork(response({ url: requested, statusCode: 302, requestId }));
      await detection.handleNetwork(response({ url: 'https://cdn.site.test/9f3a.mp4', requestId }));
      if (!known) report();
      expect(store.records(tabId)).toMatchObject([{ url: requested, mime: 'video/mp4' }]);
    }
  });

  it('does not mix up requests that were redirected with later ones', async () => {
    const { store, detection } = setup();
    const { url } = response({});
    await detection.handleNetwork(
      response({ url: 'https://site.test/gone', statusCode: 302, requestId: '7' }),
    );
    await detection.handleNetwork(response({ url, statusCode: 404, requestId: '7' }));
    await detection.handleNetwork(response({ url, requestId: '7' }));
    expect(store.get(tabId)?.redirects ?? {}).toEqual({});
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
    routeStartedAt: null,
    manual: true,
    meta: { siteName: null, author: null, publisher: null, license: null, licenseUrl: null },
    ...overrides,
  });

  it('applies site rules of the top page reported to an embedded frame', () => {
    const store = newStore();
    const settings = {
      ...DEFAULT_SETTINGS,
      detection: { ...DEFAULT_SETTINGS.detection, blocklist: ['excluded.test'] },
    };
    const detection = new DetectionService({
      store,
      settings: () => settings,
      hasAccess: () => true,
      extensionOrigin: 'chrome-extension://self/',
    });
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
    const store = newStore();
    const pageUrl = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
    store.startPage(tabId, { documentId: 'doc', pageUrl, pageTitle: '', incognito: false });
    const detection = new DetectionService({
      store,
      settings: () => DEFAULT_SETTINGS,
      hasAccess: () => true,
      extensionOrigin: 'chrome-extension://self/',
    });
    detection.handleHello(
      topHello({ pageUrl, frameUrl: pageUrl, pageTitle: '' }),
      topSender({ documentId: 'doc' }),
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
          item('blob:https://www.youtube.com/0b9c1f2e-1111-4222-8333-944455556666', 'video', {
            width: 640,
            height: 360,
            duration: 19,
            element: 'v1',
            player: { started: true, encrypted: false, mediaSource: true, audio: false },
          }),
        ],
        gone: [],
      },
      topSender({ documentId: 'doc' }),
    );
    expect(store.records(tabId)).toMatchObject([
      { title: 'Me at the zoo', provider: 'youtube', unsupported: { code: 'official-download' } },
    ]);
  });

  it("lists the video of a platform's page while its player shows an advertisement", () => {
    const { store, detection } = setupChanging(['youtube.com']);
    const pageUrl = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
    const pageTitle = 'Me at the zoo - YouTube';
    const hello = topHello({ pageUrl, frameUrl: pageUrl, pageTitle });
    const plays = (play: number, duration: number, ad: boolean) => {
      const message = reportOf(hello, `blob:https://www.youtube.com/${play}`);
      const player = { started: true, encrypted: false, mediaSource: true, audio: false };
      const shown = { element: 'v1', play, duration, width: 640, height: 360, ad, player };
      return { ...message, items: message.items.map((one) => ({ ...one, ...shown })) } as Report;
    };
    const listed = () =>
      store.records(tabId).map(({ title, duration, likelyAd }) => ({ title, duration, likelyAd }));
    detection.handleHello(hello, topSender());
    detection.handleReport(plays(1, 15, true), topSender());
    expect(listed()).toEqual([{ title: 'Me at the zoo', duration: null, likelyAd: false }]);
    detection.handleReport(plays(2, 19, false), topSender());
    expect(listed()).toEqual([{ title: 'Me at the zoo', duration: 19, likelyAd: false }]);
    // Advertisements also come in the middle of a video.
    detection.handleReport(plays(3, 6, true), topSender());
    expect(listed()).toEqual([{ title: 'Me at the zoo', duration: null, likelyAd: false }]);
  });

  it('renames what it found when a page sets its title after its address', () => {
    const { store, detection } = setupChanging(['vimeo.com']);
    const pageUrl = 'https://vimeo.com/22222222';
    const report = (pageTitle: string) => {
      const message = reportOf(
        topHello({ pageUrl, frameUrl: pageUrl, pageTitle }),
        'blob:https://vimeo.com/0b9c1f2e',
      );
      const player = { started: true, encrypted: false, mediaSource: true, audio: false };
      const items = message.items.map((item) => ({ ...item, element: 'v1', player }));
      const stream = { ...message.items[0], url: 'https://cdn.site.test/master.m3u8' };
      return { ...message, items: [...items, { ...stream, source: 'resource' }] } as Report;
    };
    detection.handleHello(topHello({ pageUrl, frameUrl: pageUrl }), topSender());
    // The page still has the title of the video before it.
    detection.handleReport(report('First film on Vimeo'), topSender());
    const names = () =>
      store.records(tabId).map((record) => [record.category, record.title, record.pageTitle]);
    detection.handleReport(report('Second film on Vimeo'), topSender());
    expect(names()).toEqual([
      ['video', 'Second film', 'Second film on Vimeo'],
      ['stream', 'Second film', 'Second film on Vimeo'],
    ]);
    // A later report without a title takes nothing away.
    detection.handleReport(report(''), topSender());
    expect(names()).toEqual([
      ['video', 'Second film', 'Second film on Vimeo'],
      ['stream', 'Second film', 'Second film on Vimeo'],
    ]);
  });
});

describe('site access', () => {
  it('scans by itself only the sites the user allowed', () => {
    const { store, detection } = setupChanging(['school.test']);
    expect(detection.handleHello(topHello(), topSender())).toEqual({ active: true });
    const elsewhere = topHello({
      pageUrl: 'https://other.test/',
      frameUrl: 'https://other.test/',
    });
    const sender = topSender({ documentId: 'doc-other', tab: { id: tabId + 1 } });
    expect(detection.handleHello(elsewhere, sender)).toEqual({ active: false });
    expect(store.get(tabId + 1)).toBeUndefined();
    // A click on the toolbar button allows that page once.
    expect(detection.handleHello({ ...elsewhere, manual: true }, sender)).toEqual({ active: true });
  });

  it('stops pages that are already open when access is taken away', () => {
    const { store, detection, state } = setupChanging(['school.test']);
    detection.handleHello(topHello(), topSender());
    detection.handleReport(reportOf(topHello(), 'https://cdn.test/before.mp4'), topSender());

    state.sites = [];
    expect(detection.applyRules()).toEqual([{ tabId, documentIds: ['doc-top'] }]);

    // Whatever that page still sends is refused, and so is its next attempt.
    expect(
      detection.handleReport(reportOf(topHello(), 'https://cdn.test/after.mp4'), topSender()),
    ).toEqual({ active: false });
    expect(detection.handleHello(topHello(), topSender())).toEqual({ active: false });
    expect(store.records(tabId).map((record) => record.url)).toEqual([
      'https://cdn.test/before.mp4',
    ]);
  });

  it('stops a page of a site that is no longer allowed even if its popup was opened', () => {
    const { detection, state } = setupChanging(['school.test']);
    detection.handleHello(topHello({ manual: true }), topSender());
    state.sites = [];
    expect(detection.applyRules()).toEqual([{ tabId, documentIds: ['doc-top'] }]);
  });

  it('keeps watching a page the user asked to scan when other access is taken away', () => {
    const { store, detection, state } = setupChanging(['videos.test']);
    detection.handleHello(topHello({ manual: true }), topSender());
    state.sites = [];
    expect(detection.applyRules()).toEqual([]);
    expect(
      detection.handleReport(reportOf(topHello(), 'https://cdn.test/a.mp4'), topSender()),
    ).toEqual({ active: true });
    expect(store.records(tabId)).toHaveLength(1);
  });

  it('stops automatic detection in open pages when it is turned off or narrowed', () => {
    for (const change of [
      { autoDetect: false },
      { scope: 'allowlist-only' as const, allowlist: ['elsewhere.test'] },
    ]) {
      const { detection, change: apply } = setupChanging(['school.test']);
      detection.handleHello(topHello(), topSender());
      expect(detection.applyRules()).toEqual([]);
      apply(change);
      expect(detection.applyRules()).toEqual([{ tabId, documentIds: ['doc-top'] }]);
    }
  });
});

describe('excluded sites', () => {
  it('forgets what was found on a site when the user excludes it', () => {
    const { store, detection, change } = setupChanging(['school.test', 'video.test']);
    detection.handleHello(topHello(), topSender());
    detection.handleHello(frameHello(), frameSender());
    detection.handleReport(reportOf(topHello(), 'https://cdn.test/a.mp4'), topSender());

    change({ blocklist: ['school.test'] });
    expect(detection.applyRules()).toEqual([{ tabId, documentIds: ['doc-top', 'doc-frame'] }]);
    expect(store.get(tabId)).toBeUndefined();
  });

  it('never scans a frame of an excluded site, not even on demand', () => {
    const { store, detection } = setupChanging([], { blocklist: ['video.test'] });
    expect(detection.handleHello(topHello({ manual: true }), topSender())).toEqual({
      active: true,
    });
    expect(detection.handleHello(frameHello({ manual: true }), frameSender())).toEqual({
      active: false,
    });
    expect(
      detection.handleReport(reportOf(frameHello(), 'https://cdn.test/a.mp4'), frameSender()),
    ).toEqual({ active: false });
    expect(store.records(tabId)).toEqual([]);
  });

  it('stops an embedded frame and forgets its media when its site is excluded', () => {
    const { store, detection, change } = setupChanging(['school.test', 'video.test']);
    detection.handleHello(topHello(), topSender());
    detection.handleHello(frameHello(), frameSender());
    detection.handleReport(reportOf(topHello(), 'https://cdn.test/page.mp4'), topSender());
    detection.handleReport(reportOf(frameHello(), 'https://cdn.test/frame.mp4'), frameSender());

    change({ blocklist: ['video.test'] });
    expect(detection.applyRules()).toEqual([{ tabId, documentIds: ['doc-frame'] }]);
    expect(store.records(tabId).map((record) => record.url)).toEqual(['https://cdn.test/page.mp4']);
  });

  it('ignores requests made by a frame of an excluded site', async () => {
    const { store, detection } = setupChanging(['school.test', 'video.test'], {
      blocklist: ['video.test'],
    });
    detection.handleHello(topHello(), topSender());
    await detection.handleNetwork(
      response({ frameId: 3, documentId: 'doc-frame', initiator: 'https://player.video.test' }),
    );
    expect(store.records(tabId)).toEqual([]);
    await detection.handleNetwork(
      response({ frameId: 0, documentId: 'doc-top', initiator: 'https://school.test' }),
    );
    expect(store.records(tabId)).toHaveLength(1);
  });

  it('forgets private windows when MediaGrab is turned off in them', () => {
    const { store, detection, state } = setupChanging(['school.test']);
    state.settings = {
      ...state.settings,
      privacy: { ...state.settings.privacy, allowIncognito: true },
    };
    const sender = topSender({ tab: { id: tabId, incognito: true } });
    detection.handleHello(topHello(), sender);
    state.settings = {
      ...state.settings,
      privacy: { ...state.settings.privacy, allowIncognito: false },
    };
    expect(detection.applyRules()).toEqual([{ tabId, documentIds: ['doc-top'] }]);
    expect(store.get(tabId)).toBeUndefined();
  });
});

describe('page boundaries', () => {
  it('refuses reports of a document whose detector was not accepted', () => {
    const { store, detection } = setupChanging(['school.test']);
    detection.handleHello(topHello(), topSender());
    expect(
      detection.handleReport(
        reportOf(topHello(), 'https://cdn.test/a.mp4'),
        topSender({ documentId: 'doc-unknown' }),
      ),
    ).toEqual({ active: false });
    expect(store.records(tabId)).toEqual([]);
  });

  it('asks a page to introduce itself again after the detected media was cleared', () => {
    const { store, detection } = setupChanging(['school.test']);
    detection.handleHello(topHello(), topSender());
    store.clearAll();
    const report = reportOf(topHello(), 'https://cdn.test/new.mp4');
    expect(detection.handleReport(report, topSender())).toEqual({ active: false });
    expect(detection.handleHello(topHello(), topSender())).toEqual({ active: true });
    expect(detection.handleReport(report, topSender())).toEqual({ active: true });
    expect(store.records(tabId)).toHaveLength(1);
  });

  it('does not scan a page the browser only prepares in the background', () => {
    const { store, detection } = setupChanging(['school.test']);
    detection.handleHello(topHello(), topSender());
    const prerendered = topHello({
      pageUrl: 'https://school.test/lesson-2',
      frameUrl: 'https://school.test/lesson-2',
      pageTitle: 'Lesson 2',
    });
    expect(
      detection.handleHello(
        prerendered,
        topSender({ frameId: 9, documentId: 'doc-next', documentLifecycle: 'prerender' }),
      ),
    ).toEqual({ active: false });
    expect(store.get(tabId)?.pageTitle).toBe('Lesson 1');
  });

  it('starts a fresh page when an embedded player reports another site around it', () => {
    // Only the player's site is allowed: the pages around it stay invisible.
    const { store, detection } = setupChanging(['video.test']);
    detection.handleHello(frameHello(), frameSender());
    detection.handleReport(reportOf(frameHello(), 'https://cdn.test/a.mp4'), frameSender());
    detection.handleHello(
      frameHello({ topOrigin: 'https://blog.test' }),
      frameSender({ documentId: 'doc-frame-2' }),
    );
    expect(store.get(tabId)?.pageUrl).toBe('https://blog.test/');
    expect(store.records(tabId)).toEqual([]);
  });

  it('keeps what an allowed player reported when the user then scans the page', () => {
    const { store, detection } = setupChanging(['video.test']);
    detection.handleHello(frameHello(), frameSender());
    detection.handleReport(reportOf(frameHello(), 'https://cdn.test/a.mp4'), frameSender());

    const tab = {
      id: tabId,
      incognito: false,
      url: 'https://school.test/lesson-1',
      title: 'Lesson 1',
    } as never;
    detection.beginScan(tab, { top: 'doc-top', all: ['doc-top', 'doc-frame'] });
    detection.handleHello(topHello({ manual: true }), topSender());
    expect(store.records(tabId).map((record) => record.url)).toEqual(['https://cdn.test/a.mp4']);
    expect(store.get(tabId)).toMatchObject({ documentId: 'doc-top', pageTitle: 'Lesson 1' });
  });

  it('drops what an earlier page left behind when the user scans the next one', () => {
    const { store, detection } = setupChanging(['video.test']);
    detection.handleHello(frameHello(), frameSender());
    detection.handleReport(reportOf(frameHello(), 'https://cdn.test/a.mp4'), frameSender());

    // The tab has moved on: the frame that reported is gone.
    const tab = { id: tabId, incognito: false, url: 'https://school.test/lesson-2' } as never;
    detection.beginScan(tab, { top: 'doc-top-2', all: ['doc-top-2'] });
    expect(store.records(tabId)).toEqual([]);

    // A frame may report before its page does: the page's own hello keeps that.
    detection.handleHello(frameHello({ manual: true }), frameSender({ documentId: 'doc-f2' }));
    detection.handleReport(
      reportOf(frameHello(), 'https://cdn.test/b.mp4'),
      frameSender({ documentId: 'doc-f2' }),
    );
    detection.handleHello(topHello({ manual: true }), topSender({ documentId: 'doc-top-2' }));
    expect(store.records(tabId).map((record) => record.url)).toEqual(['https://cdn.test/b.mp4']);
  });
});

describe('platforms that offer downloads only through their own tools', () => {
  const embed = 'https://clips.twitch.tv/embed?clip=SomeClip&parent=school.test';
  const file = 'https://d2x.cloudfront.test/clip.mp4?token=fixture-token-1';
  /** A lesson that embeds the platform's player, in whose frame a detector runs. */
  const open = () => {
    const { store, detection } = setup();
    const page = 'https://site.test/next';
    const lesson = topHello({ pageUrl: page, frameUrl: page });
    const frame = frameHello({ pageUrl: embed, frameUrl: embed, topOrigin: 'https://site.test' });
    const player = { started: null, encrypted: false, mediaSource: false, audio: false };
    const report = (hello: Hello, items: Report['items']): Report => ({
      ...reportOf(hello, file),
      items,
    });
    detection.handleHello(lesson, topSender({ documentId: 'doc-new' }));
    detection.handleReport(
      report(lesson, [item(embed, 'iframe', { title: 'Recap', player })]),
      topSender({ documentId: 'doc-new' }),
    );
    detection.handleHello(frame, frameSender({ url: embed }));
    detection.handleReport(
      report(frame, [
        item(file, 'video', { element: 'm1', play: 1, width: 1280, height: 720, duration: 30 }),
        item(file, 'resource'),
      ]),
      frameSender({ url: embed }),
    );
    return { store, detection };
  };

  it('are listed with their player alone, which leads to them', async () => {
    const { store, detection } = open();
    for (const initiator of ['https://clips.twitch.tv', 'null', undefined]) {
      await detection.handleNetwork(
        response({ url: file, frameId: 3, documentId: 'doc-frame', initiator }),
      );
    }
    expect(store.records(tabId)).toEqual([
      expect.objectContaining({
        title: 'Recap',
        capability: 'none',
        provider: 'twitch',
        width: 1280,
        duration: 30,
        unsupported: expect.objectContaining({ code: 'official-download' }) as unknown,
        player: expect.objectContaining({
          kind: 'embed',
          watchUrl: 'https://clips.twitch.tv/SomeClip',
        }) as unknown,
      }),
    ]);
    expect(JSON.stringify(store.records(tabId))).not.toContain('cloudfront');
  });

  it('are known by the origin of a request alone when no detector runs in the frame', async () => {
    const { store, detection } = setup();
    const from = { frameId: 5, documentId: 'doc-other' };
    await detection.handleNetwork(response({ ...from, initiator: 'https://www.tiktok.com' }));
    expect(store.records(tabId)).toEqual([]);
    await detection.handleNetwork(response({ ...from, initiator: 'https://site.test' }));
    expect(store.records(tabId)).toHaveLength(1);
  });

  it('say nothing about a file that a link on their pages opens in a tab', async () => {
    const { store, detection } = setup();
    await detection.handleNetwork(
      response({ type: 'main_frame', initiator: 'https://www.facebook.com' }),
    );
    expect(store.records(tabId)).toHaveLength(1);
  });
});

describe('DetectionService pages that are left', () => {
  const lesson = topHello();
  const urls = (records: MediaRecord[]) => records.map((record) => record.url);

  it('no longer calls their media media of this page', () => {
    const { store, detection } = setup();
    detection.handleHello(lesson, topSender());
    detection.handleReport(reportOf(lesson, 'https://cdn.test/a.mp4'), topSender());
    // A frame that goes away says nothing about the page around it.
    detection.handleLeft(frameSender());
    expect(urls(store.records(tabId))).toEqual(['https://cdn.test/a.mp4']);
    // The browser keeps the page for a while in case the user returns.
    detection.handleLeft(topSender({ frameId: 4, documentLifecycle: 'cached' }));
    expect(store.records(tabId)).toEqual([]);
    expect(urls(store.earlier(tabId))).toEqual(['https://cdn.test/a.mp4']);
    // What the old page still had to say comes too late.
    const late = detection.handleReport(reportOf(lesson, 'https://cdn.test/b.mp4'), topSender());
    expect(late).toEqual({ active: false });
  });

  it('starts the next page with the first thing that any of its documents loads', async () => {
    const { store, detection } = setup();
    detection.handleHello(lesson, topSender());
    detection.handleReport(reportOf(lesson, 'https://cdn.test/a.mp4'), topSender());
    detection.handleLeft(topSender());
    await detection.handleNetwork(
      response({ frameId: 7, documentId: 'doc-player', url: 'https://cdn.test/b.mp4' }),
    );
    expect(urls(store.records(tabId))).toEqual(['https://cdn.test/b.mp4']);
    expect(urls(store.earlier(tabId))).toEqual(['https://cdn.test/a.mp4']);
  });

  it('forgets media of earlier pages whose site is excluded now', () => {
    const { store, detection, change } = setupChanging(['school.test', 'site.test']);
    detection.handleHello(lesson, topSender());
    detection.handleReport(reportOf(lesson, 'https://cdn.test/a.mp4'), topSender());
    const next = topHello({
      pageUrl: 'https://site.test/next',
      frameUrl: 'https://site.test/next',
    });
    detection.handleHello(next, topSender({ documentId: 'doc-next' }));
    detection.handleReport(
      reportOf(next, 'https://cdn.test/b.mp4'),
      topSender({ documentId: 'doc-next' }),
    );
    expect(urls(store.earlier(tabId))).toEqual(['https://cdn.test/a.mp4']);
    change({ blocklist: ['school.test'] });
    detection.applyRules();
    expect(store.earlier(tabId)).toEqual([]);
    expect(urls(store.records(tabId))).toEqual(['https://cdn.test/b.mp4']);
  });
});

describe('DetectionService pages of which only the player may be read', () => {
  const player = (lesson: number, tab: Record<string, unknown> = {}) => {
    const url = `https://player.video.test/embed/${lesson}`;
    const hello = frameHello({ pageUrl: url, frameUrl: url });
    const sender = frameSender({
      documentId: `doc-player-${lesson}`,
      tab: { id: tabId, incognito: false, ...tab },
    });
    return { hello, sender, file: `https://cdn.test/lesson-${lesson}.mp4` };
  };
  const setupPlayers = () => {
    const { store, detection } = setupChanging(['video.test']);
    const open = (lesson: number, tab: Record<string, unknown> = {}) => {
      const { hello, sender } = player(lesson, tab);
      expect(detection.handleHello(hello, sender)).toEqual({ active: true });
    };
    const play = (lesson: number) => {
      const { hello, sender, file } = player(lesson);
      expect(detection.handleReport(reportOf(hello, file), sender)).toEqual({ active: true });
    };
    const scan = (lesson: number, players: number[]) =>
      detection.beginScan(
        { id: tabId, incognito: false, url: `https://school.test/lesson-${lesson}` } as never,
        {
          top: `doc-lesson-${lesson}`,
          all: [`doc-lesson-${lesson}`, ...players.map((one) => `doc-player-${one}`)],
        },
      );
    const media = () => ({
      page: store.records(tabId).map(({ filename, pageUrl }) => [filename, pageUrl]),
      earlier: store.earlier(tabId).map(({ filename, pageUrl }) => [filename, pageUrl]),
    });
    return { store, detection, open, play, scan, media };
  };
  const SITE = 'https://school.test/';

  it('tells apart lessons that are loaded one after the other', () => {
    const { detection, open, play, scan, media } = setupPlayers();
    open(1);
    play(1);
    // The next page's player may speak before the browser has put the last one away.
    open(2);
    detection.handleLeft(player(1).sender);
    play(2);
    expect(media()).toEqual({
      page: [['lesson-2.mp4', SITE]],
      earlier: [['lesson-1.mp4', SITE]],
    });
    detection.handleLeft(player(2).sender);
    expect(media().page).toEqual([]);
    open(3);
    play(3);
    expect(media()).toEqual({
      page: [['lesson-3.mp4', SITE]],
      earlier: [
        ['lesson-1.mp4', SITE],
        ['lesson-2.mp4', SITE],
      ],
    });
    // The user opens MediaGrab, which may read the address now.
    scan(3, [3]);
    expect(media()).toEqual({
      page: [['lesson-3.mp4', `${SITE}lesson-3`]],
      earlier: [
        ['lesson-1.mp4', SITE],
        ['lesson-2.mp4', SITE],
      ],
    });
  });

  it('goes by the frames that are there when the user scans the page', () => {
    const { store, open, play, scan, media } = setupPlayers();
    // The first player was stopped before it could tell that it leaves.
    for (const lesson of [1, 2]) {
      open(lesson);
      play(lesson);
    }
    scan(2, [2]);
    expect(media()).toEqual({
      page: [['lesson-2.mp4', `${SITE}lesson-2`]],
      earlier: [['lesson-1.mp4', SITE]],
    });
    expect(Object.keys(store.detectors(tabId))).toEqual(['doc-player-2']);
  });

  it('goes by the address of the tab where that may be read', () => {
    const { open, play, media } = setupPlayers();
    for (const lesson of [1, 2]) {
      open(lesson, { url: `${SITE}lesson-${lesson}` });
      play(lesson);
    }
    expect(media()).toEqual({
      page: [['lesson-2.mp4', `${SITE}lesson-2`]],
      earlier: [['lesson-1.mp4', `${SITE}lesson-1`]],
    });
  });

  it('keeps the players of one page together', () => {
    const { detection, open, play, scan, media } = setupPlayers();
    for (const lesson of [1, 2, 3]) open(lesson);
    for (const lesson of [1, 2, 3]) play(lesson);
    // The page takes one of them away.
    detection.handleLeft(player(2).sender);
    expect(media().page.map(([name]) => name)).toEqual(['lesson-1.mp4', 'lesson-3.mp4']);
    scan(9, [1, 3]);
    expect(media()).toEqual({
      page: [
        ['lesson-1.mp4', `${SITE}lesson-9`],
        ['lesson-3.mp4', `${SITE}lesson-9`],
      ],
      earlier: [['lesson-2.mp4', SITE]],
    });
  });
});

describe('DetectionService pages whose route changes', () => {
  const address = 'https://player.video.test/embed/1';
  const clip = 'https://cdn.test/lesson-1.mp4';
  const embed = item(address, 'iframe', {
    inherited: true,
    player: { started: null, encrypted: false, mediaSource: false, audio: false },
  });

  it('forgets the media of a frame that leaves the page after the route has changed', () => {
    const { store, detection } = setupChanging(['school.test', 'video.test']);
    const top = topSender({ documentId: 'doc-top' });
    detection.handleHello(topHello(), top);
    detection.handleHello(frameHello(), frameSender());
    detection.handleReport(reportOf(frameHello(), clip), frameSender());
    const next = topHello({ pageUrl: 'https://school.test/lesson-2', navigation: true });
    detection.handleHello(next, top);
    expect(store.records(tabId)).toEqual([]);

    // The frame is still there for a moment, and reports once more.
    detection.handleReport(reportOf(frameHello(), clip), frameSender());
    expect(store.records(tabId)).toMatchObject([{ url: clip, inherited: true }]);
    const gone = { ...reportOf(next, 'https://cdn.test/lesson-2.mp4'), gone: [embed] };
    detection.handleReport(gone, top);
    expect(store.records(tabId).map((record) => record.url)).toEqual([
      'https://cdn.test/lesson-2.mp4',
    ]);
  });

  it('tells a frame that has stayed, and then goes by what it says of that', () => {
    const { store, detection } = setupChanging(['school.test', 'video.test']);
    const top = topSender({ documentId: 'doc-top' });
    detection.handleHello(topHello(), top);
    expect(detection.handleHello(frameHello(), frameSender())).toEqual({ active: true });
    detection.handleReport(reportOf(frameHello(), clip), frameSender());
    const next = topHello({ pageUrl: 'https://school.test/lesson-2', navigation: true });
    expect(detection.handleHello(next, top)).toEqual({ active: true });

    // The popup makes all detectors introduce themselves again.
    const again = { active: true, routeStartedAt: 1000 };
    expect(detection.handleHello(frameHello({ manual: true }), frameSender())).toEqual(again);
    const loaded = (url: string, inherited: boolean) => ({
      ...reportOf(frameHello(), url),
      items: [item(url, 'video', { inherited })],
    });
    detection.handleReport(loaded(clip, true), frameSender());
    // It began a moment before the address changed, and no page has shown it.
    const second = 'https://cdn.test/lesson-2.mp4';
    detection.handleReport(loaded(second, true), frameSender());
    const third = 'https://cdn.test/lesson-3.mp4';
    detection.handleReport(loaded(third, false), frameSender());
    expect(store.records(tabId).map(({ url, inherited }) => [url, inherited])).toEqual([
      [clip, true],
      [second, false],
      [third, false],
    ]);
    // It goes on to something else: the first one was only left over from the page before.
    const gone = [item(clip, 'resource'), item(second, 'resource')];
    detection.handleReport({ ...reportOf(frameHello(), third), gone }, frameSender());
    expect(store.records(tabId).map(({ url }) => url)).toEqual([second, third]);
    // A frame that comes now has nothing to do with the page before.
    const other = frameSender({ documentId: 'doc-other' });
    expect(detection.handleHello(frameHello(), other)).toEqual({ active: true });
  });

  it('tells it when the user went on, which the page around it knows', () => {
    const { detection, clock } = setupChanging(['school.test', 'video.test']);
    const top = topSender({ documentId: 'doc-top' });
    detection.handleHello(topHello(), top);
    detection.handleHello(frameHello(), frameSender());
    clock.now += 60_000;
    const routeStartedAt = clock.now - 400;
    const pageUrl = 'https://school.test/lesson-2';
    detection.handleHello(topHello({ pageUrl, navigation: true, routeStartedAt }), top);
    const again = detection.handleHello(frameHello({ manual: true }), frameSender());
    expect(again).toEqual({ active: true, routeStartedAt });
  });

  it('forgets a player that has left since it began to play', () => {
    const { store, detection } = setupChanging(['school.test']);
    const top = topSender({ documentId: 'doc-top' });
    detection.handleHello(topHello(), top);
    // At first it has no address of its own.
    const [empty, playing] = ['https://school.test/lesson-1', 'blob:https://school.test/1'].map(
      (url) =>
        item(url, 'video', {
          element: 'm1',
          player: { started: null, encrypted: false, mediaSource: true, audio: false },
        }),
    );
    if (!empty || !playing) throw new Error('No players');
    const report = reportOf(topHello(), clip);
    detection.handleReport({ ...report, items: [empty, playing] }, top);
    expect(store.records(tabId)).toHaveLength(1);
    detection.handleReport({ ...report, items: [empty, playing], gone: [playing] }, top);
    expect(store.records(tabId)).toEqual([]);
  });

  it('does not take a new address of the same file for the end of it', () => {
    const { store, detection } = setupChanging(['school.test', 'video.test']);
    const top = topSender({ documentId: 'doc-top' });
    const signed = (time: number) => `https://cdn.test/episode.mp4?expires=${time}`;
    detection.handleHello(topHello(), top);
    detection.handleHello(frameHello(), frameSender());
    detection.handleReport(reportOf(frameHello(), signed(1)), frameSender());
    // The player goes on while the user looks at the next page, and renews its address.
    const next = topHello({ pageUrl: 'https://school.test/lesson-2', navigation: true });
    detection.handleHello(next, top);
    const report = reportOf(frameHello(), signed(2));
    const gone = [item(signed(1), 'video')];
    detection.handleReport({ ...report, gone }, frameSender());
    expect(store.records(tabId).map(({ url }) => url)).toEqual([signed(2)]);
    // Then it is closed.
    detection.handleReport({ ...report, items: [], gone: report.items }, frameSender());
    expect(store.records(tabId)).toEqual([]);
  });

  it('keeps what each lesson played when one frame has served them all and then leaves', () => {
    const { store, detection } = setupChanging(['school.test', 'video.test']);
    const top = topSender({ documentId: 'doc-top' });
    const file = (lesson: number) => `https://cdn.test/lesson-${lesson}.mp4`;
    const visit = (path: string) => {
      const url = `https://school.test/${path}`;
      const hello = topHello({ pageUrl: url, frameUrl: url, navigation: path !== 'lesson-1' });
      detection.handleHello(hello, top);
      return hello;
    };
    visit('lesson-1');
    detection.handleHello(frameHello(), frameSender());
    detection.handleReport(reportOf(frameHello(), file(1)), frameSender());
    for (const lesson of [2, 3]) {
      visit(`lesson-${lesson}`);
      detection.handleReport(reportOf(frameHello(), file(lesson)), frameSender());
    }
    const courses = { ...reportOf(visit('courses'), ''), items: [], gone: [embed] };
    detection.handleReport(courses, top);
    expect(store.records(tabId)).toEqual([]);
    expect(store.earlier(tabId).map(({ url, pageUrl }) => [url, pageUrl])).toEqual(
      [1, 2, 3].map((lesson) => [file(lesson), `https://school.test/lesson-${lesson}`]),
    );
  });
});
