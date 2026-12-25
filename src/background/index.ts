import type { ScanResponse } from '../core/api';
import type { DownloadJob } from '../core/download/types';
import { stopDetectorMessage } from '../core/detector-protocol';
import { isExtensionPageSender, parseDetectorMessage, parseUiRequest } from '../core/messages';
import { OFFSCREEN_PATH, parseOffscreenEvent } from '../core/offscreen-protocol';
import {
  DEFAULT_SETTINGS,
  migrateSettings,
  SETTINGS_STORAGE_KEY,
  type Settings,
} from '../core/settings/settings';
import { oneAtATime } from '../core/util/serial';
import {
  ext,
  extensionOrigin,
  extensionUrl,
  lastErrorMessage,
  type Browser,
} from '../platform/browser';
import { addHistoryEntry, clearHistory, pruneHistory, putInventoryItem } from '../platform/db';
import {
  GrantedAccess,
  hasNotificationsPermission,
  hasOriginAccess,
} from '../platform/permissions';
import { openManager, openPopup } from '../platform/pages';
import { COMMANDS } from '../platform/shortcuts';
import { loadSettings, SessionPersistence } from '../platform/storage';
import { StreamAnalyzer } from './analysis';
import { BadgeUpdater } from './badge';
import { DetectionService, type StoppedDetectors } from './detection';
import { DownloadManager } from './downloads';
import { DetectorRegistration, injectDetector, scanRefusal } from './injection';
import { clickedOn, makeMenuOnce, syncMenu } from './menu';
import { PortHub } from './ports';
import { QuickGrab } from './quick-grab';
import {
  buildLibrary,
  buildTabState,
  latestAddress,
  startDownloads,
  type StartContext,
} from './requests';
import { StreamCoordinator } from './streams';
import { TabStore } from './tab-store';

const DAY_MS = 86_400_000;
/** How often the running worker looks for media the user has not come back to. */
const RETENTION_CHECK_MS = 60_000;
/** The browser stores 10 MB for an extension while it runs. The download queue needs some of it. */
const MAX_STORED_MEDIA_BYTES = 8 * 1024 * 1024;

/**
 * Service worker setup. Every listener is registered synchronously during the
 * first turn of the event loop, as Manifest V3 requires for the worker to be
 * woken by events. Handlers wait for persisted state to load before running.
 */
export function setupBackground(): void {
  let settings: Settings = DEFAULT_SETTINGS;
  const origin = extensionOrigin();
  const store = new TabStore(new SessionPersistence('tab:'), {
    maxRecordsPerTab: 400,
    maxEarlierPerTab: 100,
    maxTabs: 40,
    maxStoredBytes: MAX_STORED_MEDIA_BYTES,
    keepEarlier: () => settings.privacy.keepEarlierMedia,
    now: Date.now,
    flushDelayMs: 250,
  });
  const streams = new StreamCoordinator();
  const analyzer = new StreamAnalyzer({
    store,
    streams,
    hasAccess: hasOriginAccess,
    online: () => navigator.onLine,
    now: Date.now,
  });
  const downloads = new DownloadManager({
    settings: () => settings,
    streams,
    now: Date.now,
    recordHistory: addHistoryEntry,
    recordInventory: putInventoryItem,
    notifyComplete,
    onFailed: (job) => quickGrab.failed(job),
    privateWindowOpen: async () => (await ext.windows.getAll()).some((window) => window.incognito),
    latestAddress: (job) => latestAddress(job, store),
    hasAccess: hasOriginAccess,
    online: () => navigator.onLine,
  });
  const access = new GrantedAccess();
  const registration = new DetectorRegistration(() => settings);
  const detection = new DetectionService({
    store,
    settings: () => settings,
    hasAccess: (url) => access.allows(url),
    extensionOrigin: origin,
  });
  const badge = new BadgeUpdater(store, () => settings);
  const quickGrab = new QuickGrab({
    store,
    settings: () => settings,
    badge,
    now: Date.now,
    scan: scanTab,
    state: (tabId) => buildTabState(tabId, store, settings),
    start: (item) =>
      startDownloads([item], settings.downloads.saveAs, {
        ...startContext(),
        enqueue: (jobs) => downloads.enqueue(jobs.map((job) => ({ ...job, fromMenu: true }))),
      }),
    openPopup,
  });
  const menu = oneAtATime(() => syncMenu(settings.quickGrab.contextMenu));

  const forgetOldMedia = () => store.prune(settings.privacy.mediaRetentionMinutes * 60_000);

  streams.cleanUp().catch(logError('delete unfinished stream files'));
  const ready = (async () => {
    [settings] = await Promise.all([loadSettings(), access.refresh()]);
    const tabs = await ext.tabs.query({});
    await store
      .load(new Set(tabs.flatMap((tab) => (tab.id != null ? [tab.id] : []))))
      .catch(logError('restore the detected media'));
    forgetOldMedia();
    await downloads.load().catch(logError('restore the download queue'));
    await registration.sync().catch(logError('register the detector'));
    await applyHistoryRetention(settings).catch(logError('apply history retention'));
  })();
  ready
    .then(() => makeMenuOnce(menu).catch(logError("add to the browser's menu")))
    .catch(logError('start'));

  const ports = new PortHub({
    store,
    downloads,
    settings: () => settings,
    ready,
    extensionId: ext.runtime.id,
    extensionOrigin: origin,
  });
  store.subscribe((tabId) => {
    badge.schedule(tabId);
    ports.tabChanged(tabId);
  });
  downloads.subscribe(() => ports.downloadsChanged());

  const afterReady =
    <Args extends unknown[]>(handler: (...args: Args) => unknown) =>
    (...args: Args): void => {
      ready.then(() => handler(...args)).catch(logError('handle an event'));
    };

  ext.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    const handled = route(message, sender);
    if (!handled) return false;
    ready
      .then(() => handled)
      .then(
        (response) => sendResponse(response),
        (error: unknown) => sendResponse({ error: lastErrorMessage(error) }),
      );
    return true;
  });

  function route(message: unknown, sender: Browser.runtime.MessageSender): Promise<unknown> | null {
    if (sender.id !== ext.runtime.id) return null;
    const type = (message as { type?: unknown } | null)?.type;
    const target = (message as { target?: unknown } | null)?.target;
    if (target === 'offscreen') return null;

    if (target === 'background') {
      if (sender.url !== extensionUrl(OFFSCREEN_PATH)) return null;
      const event = parseOffscreenEvent(message);
      return event
        ? ready.then(() => downloads.onStreamEvent(event)).then(() => ({ ok: true }))
        : null;
    }

    if (typeof type === 'string' && type.startsWith('detector/')) {
      // Content scripts: data only, from a tab, never from extension pages.
      if (!sender.tab || isExtensionPageSender(sender, ext.runtime.id, origin)) return null;
      const parsed = parseDetectorMessage(message);
      if (!parsed) return Promise.resolve({ active: false });
      return ready.then(async () => {
        if (parsed.type === 'detector/left') return detection.handleLeft(sender);
        if (parsed.type === 'detector/report') return detection.handleReport(parsed, sender);
        const answer = detection.handleHello(parsed, sender);
        if (answer.active) return answer;
        // Access granted a moment ago may not have been noticed yet.
        await access.refresh();
        return detection.handleHello(parsed, sender);
      });
    }

    if (!isExtensionPageSender(sender, ext.runtime.id, origin)) return null;
    const request = parseUiRequest(message);
    if (!request) return Promise.resolve({ error: 'Invalid request.' });
    return ready.then(() => handleUiRequest(request));
  }

  async function handleUiRequest(
    request: NonNullable<ReturnType<typeof parseUiRequest>>,
  ): Promise<unknown> {
    switch (request.type) {
      case 'tab/state':
        return buildTabState(request.tabId, store, settings);
      case 'tab/scan':
        if (request.recheck) analyzer.recheck(request.tabId);
        return scanTab(request.tabId);
      case 'tab/note-seen':
        store.setNote(request.tabId, null);
        return { ok: true };
      case 'media/set-hidden':
        store.setHidden(request.tabId, request.mediaIds, request.hidden);
        return { ok: true };
      case 'download/start':
        return startDownloads(request.items, request.saveAs, startContext());
      case 'download/action':
        await downloads.action(request.jobId, request.action);
        return { ok: true };
      case 'download/clear-finished':
        downloads.clearFinished();
        return { ok: true };
      case 'downloads/list':
        return { jobs: downloads.list() };
      case 'stream/analyze': {
        const { tabId, mediaId, automatic = false } = request;
        const record = await analyzer.analyze(tabId, mediaId, { automatic });
        return record ? { record } : { error: 'This stream is no longer available.' };
      }
      case 'library/list':
        return { records: buildLibrary(store) };
      case 'records/clear-all':
        store.clearAll();
        await store.flush();
        return { ok: true };
      case 'permissions/sync':
        await siteAccessChanged();
        return { ok: true };
    }
  }

  function startContext(): StartContext {
    return {
      store,
      settings,
      now: Date.now,
      newId: () => crypto.randomUUID(),
      language: navigator.language,
      read: (tabId, mediaId) => analyzer.analyze(tabId, mediaId),
      jobs: () => downloads.list(),
      enqueue: (jobs) => downloads.enqueue(jobs),
    };
  }

  async function scanTab(tabId: number): Promise<ScanResponse> {
    let tab: Browser.tabs.Tab | undefined;
    try {
      tab = await ext.tabs.get(tabId);
    } catch {
      return { ok: false, reason: 'error', message: 'The tab no longer exists.' };
    }
    const scanned = tab;
    return (
      scanRefusal(tab, settings) ??
      injectDetector(tabId, (documents) => detection.beginScan(scanned, documents))
    );
  }

  async function notifyComplete(job: DownloadJob): Promise<void> {
    if (!(await hasNotificationsPermission())) return;
    const notifications = (ext as Partial<typeof ext>).notifications;
    if (!notifications) return;
    const name = (job.finalPath ?? job.filename).split(/[\\/]/).pop() ?? 'file';
    await notifications.create(`mediagrab:${job.browserDownloadIds.at(-1) ?? ''}`, {
      type: 'basic',
      iconUrl: extensionUrl('icon/128.png'),
      title: 'Download complete',
      message: name,
    });
  }

  ext.contextMenus.onClicked.addListener(
    afterReady((info: Browser.contextMenus.OnClickData, tab?: Browser.tabs.Tab) => {
      const clicked = clickedOn(info);
      // Without a tab, the menu was opened in one of the browser's own panels.
      return clicked && tab?.id != null ? quickGrab.save(tab.id, clicked) : undefined;
    }),
  );
  ext.commands.onCommand.addListener(
    afterReady((command: string) =>
      command === COMMANDS.downloads ? openManager('downloads') : undefined,
    ),
  );
  ext.runtime.onConnect.addListener((port) => ports.connect(port));
  ext.tabs.onRemoved.addListener(afterReady((tabId: number) => store.removeTab(tabId)));
  ext.tabs.onReplaced.addListener(
    afterReady((_added: number, removed: number) => store.removeTab(removed)),
  );
  ext.windows.onRemoved.addListener(afterReady(() => downloads.forgetPrivate()));
  ext.downloads.onChanged.addListener(
    afterReady((delta: Browser.downloads.DownloadDelta) =>
      downloads.onBrowserDownloadChanged(delta),
    ),
  );
  ext.permissions.onAdded.addListener(
    afterReady(() => {
      listenForNotificationClicks();
      return siteAccessChanged();
    }),
  );
  ext.permissions.onRemoved.addListener(afterReady(() => siteAccessChanged()));
  ext.storage.onChanged.addListener(
    afterReady((changes: Record<string, { newValue?: unknown }>, area: string) => {
      const change = changes[SETTINGS_STORAGE_KEY];
      if (area !== 'local' || !change) return;
      const { contextMenu } = settings.quickGrab;
      settings = migrateSettings(change.newValue);
      if (settings.quickGrab.contextMenu !== contextMenu) {
        void menu().catch(logError("change the browser's menu"));
      }
      stopDetectors(detection.applyRules());
      forgetOldMedia();
      if (!settings.privacy.keepEarlierMedia) store.forgetEarlier();
      void registration.sync().catch(logError('register the detector'));
      void applyHistoryRetention(settings).catch(logError('apply history retention'));
      for (const tabId of store.tabIds()) badge.schedule(tabId);
      ports.allTabsChanged();
    }),
  );

  /** The user allowed or took back access to websites, here or in the browser's own settings. */
  async function siteAccessChanged(): Promise<void> {
    await access.refresh();
    stopDetectors(detection.applyRules());
    await analyzer.accessChanged();
    await downloads.accessChanged();
    ports.allTabsChanged();
    await registration.sync();
  }

  /** Ends detection in pages that are already open. Their reports are refused from now on. */
  function stopDetectors(stopped: StoppedDetectors[]): void {
    for (const { tabId, documentIds } of stopped) {
      for (const documentId of documentIds) {
        ext.tabs.sendMessage(tabId, stopDetectorMessage(), { documentId }).catch(() => undefined); // The page is gone.
      }
    }
  }

  const webRequest = (ext as Partial<typeof ext>).webRequest;
  if (webRequest?.onHeadersReceived) {
    webRequest.onHeadersReceived.addListener(
      (details: Browser.webRequest.OnHeadersReceivedDetails) => {
        afterReady(() => detection.handleNetwork(details))();
        return undefined;
      },
      { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other', 'object'] },
      ['responseHeaders'],
    );
  }

  setInterval(afterReady(forgetOldMedia), RETENTION_CHECK_MS);
  listenForNotificationClicks();
}

/** The browser offers notifications only while the user allows them: called again when they do. */
function listenForNotificationClicks(): void {
  const notifications = (ext as Partial<typeof ext>).notifications;
  if (notifications && !notifications.onClicked.hasListener(showNotifiedFile)) {
    notifications.onClicked.addListener(showNotifiedFile);
  }
}

function showNotifiedFile(notificationId: string): void {
  const id = Number(notificationId.split(':')[1]);
  if (Number.isInteger(id)) ext.downloads.show(id);
  void ext.notifications.clear(notificationId);
}

async function applyHistoryRetention(settings: Settings): Promise<void> {
  if (settings.privacy.historyRetentionDays === 0) await clearHistory();
  else await pruneHistory(Date.now() - settings.privacy.historyRetentionDays * DAY_MS);
}

function logError(action: string) {
  return (error: unknown) => console.warn(`MediaGrab: failed to ${action}:`, error);
}
