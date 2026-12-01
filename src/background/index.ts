import type { ScanResponse } from '../core/api';
import type { DownloadJob } from '../core/download/types';
import { isExtensionPageSender, parseDetectorMessage, parseUiRequest } from '../core/messages';
import { OFFSCREEN_PATH, parseOffscreenEvent } from '../core/offscreen-protocol';
import { applyStreamAnalysis, applyStreamFailure } from '../core/streaming/apply';
import { isRestrictedPageUrl } from '../core/security/url';
import {
  DEFAULT_SETTINGS,
  isSiteExcluded,
  migrateSettings,
  SETTINGS_STORAGE_KEY,
  type Settings,
} from '../core/settings/settings';
import {
  ext,
  extensionOrigin,
  extensionUrl,
  lastErrorMessage,
  type Browser,
} from '../platform/browser';
import { addHistoryEntry, clearHistory, pruneHistory, putInventoryItem } from '../platform/db';
import { hasNotificationsPermission } from '../platform/permissions';
import { loadSettings, SessionPersistence } from '../platform/storage';
import { BadgeUpdater } from './badge';
import { DetectionService, type NetworkDetails } from './detection';
import { DownloadManager } from './downloads';
import { injectDetector, syncDetectorRegistration } from './injection';
import { PortHub } from './ports';
import { buildJobs, buildLibrary, buildTabState } from './requests';
import { StreamCoordinator } from './streams';
import { TabStore } from './tab-store';

const DAY_MS = 86_400_000;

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
    maxTabs: 40,
    now: Date.now,
    flushDelayMs: 250,
  });
  const streams = new StreamCoordinator();
  const downloads = new DownloadManager({
    settings: () => settings,
    streams,
    now: Date.now,
    recordHistory: addHistoryEntry,
    recordInventory: putInventoryItem,
    notifyComplete,
  });
  const detection = new DetectionService(store, () => settings, origin);
  const badge = new BadgeUpdater(store, () => settings);
  const ports = new PortHub({
    store,
    downloads,
    settings: () => settings,
    extensionId: ext.runtime.id,
    extensionOrigin: origin,
  });
  store.subscribe((tabId) => {
    badge.schedule(tabId);
    ports.tabChanged(tabId);
  });
  downloads.subscribe(() => ports.downloadsChanged());

  const ready = (async () => {
    settings = await loadSettings();
    const tabs = await ext.tabs.query({});
    await store.load(new Set(tabs.flatMap((tab) => (tab.id != null ? [tab.id] : []))));
    store.prune(settings.privacy.mediaRetentionMinutes * 60_000);
    await downloads.load();
    await syncDetectorRegistration(settings).catch(logError('register the detector'));
    await applyHistoryRetention(settings).catch(logError('apply history retention'));
  })();
  ready.catch(logError('start'));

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
      return ready.then(() => {
        if (parsed.type === 'detector/hello') return detection.handleHello(parsed, sender);
        detection.handleReport(parsed, sender);
        return { ok: true };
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
        return scanTab(request.tabId);
      case 'media/set-hidden':
        store.setHidden(request.tabId, request.mediaIds, request.hidden);
        return { ok: true };
      case 'download/start': {
        const result = buildJobs(request.items, request.saveAs, {
          store,
          settings,
          now: Date.now(),
          newId: () => crypto.randomUUID(),
          language: navigator.language,
        });
        downloads.enqueue(result.jobs);
        return result;
      }
      case 'download/action':
        await downloads.action(request.jobId, request.action);
        return { ok: true };
      case 'download/clear-finished':
        downloads.clearFinished();
        return { ok: true };
      case 'downloads/list':
        return { jobs: downloads.list() };
      case 'stream/analyze':
        return analyzeStream(request.tabId, request.mediaId);
      case 'library/list':
        return { records: buildLibrary(store) };
      case 'records/clear-all':
        store.clearAll();
        await store.flush();
        return { ok: true };
      case 'permissions/sync':
        await syncDetectorRegistration(settings);
        return { ok: true };
    }
  }

  async function scanTab(tabId: number): Promise<ScanResponse> {
    let tab: Browser.tabs.Tab | undefined;
    try {
      tab = await ext.tabs.get(tabId);
    } catch {
      return { ok: false, reason: 'error', message: 'The tab no longer exists.' };
    }
    if (tab.url && isRestrictedPageUrl(tab.url)) {
      return {
        ok: false,
        reason: 'restricted',
        message: 'Browser pages, extension stores and local files cannot be scanned.',
      };
    }
    if (tab.url && isSiteExcluded(tab.url, settings)) {
      return { ok: false, reason: 'excluded', message: 'This site is excluded in your settings.' };
    }
    if (tab.incognito && !settings.privacy.allowIncognito) {
      return {
        ok: false,
        reason: 'incognito',
        message: 'MediaGrab is turned off in private windows. You can change this in Settings.',
      };
    }
    return injectDetector(tabId);
  }

  async function analyzeStream(tabId: number, mediaId: string): Promise<unknown> {
    const record = store.get(tabId)?.records[mediaId];
    if (!record?.stream) return { error: 'This stream is no longer available.' };
    store.updateRecord(tabId, mediaId, (current) =>
      current.stream
        ? { ...current, stream: { ...current.stream, state: 'analyzing', error: null } }
        : current,
    );
    const result = await streams
      .analyze(record.url, record.stream.protocol)
      .catch((error: unknown) => ({
        ok: false as const,
        error: lastErrorMessage(error),
        code: 'network',
      }));
    const updated = store.updateRecord(tabId, mediaId, (current) =>
      result.ok
        ? applyStreamAnalysis(current, result.analysis)
        : applyStreamFailure(current, result.error),
    );
    return { record: updated };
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

  ext.runtime.onConnect.addListener((port) => {
    ready.then(() => ports.connect(port)).catch(logError('connect a page'));
  });
  ext.tabs.onRemoved.addListener(afterReady((tabId: number) => store.removeTab(tabId)));
  ext.tabs.onReplaced.addListener(
    afterReady((_added: number, removed: number) => store.removeTab(removed)),
  );
  ext.downloads.onChanged.addListener(
    afterReady((delta: Browser.downloads.DownloadDelta) =>
      downloads.onBrowserDownloadChanged(delta),
    ),
  );
  ext.permissions.onAdded.addListener(afterReady(() => syncAfterPermissionChange()));
  ext.permissions.onRemoved.addListener(afterReady(() => syncAfterPermissionChange()));
  ext.storage.onChanged.addListener(
    afterReady((changes: Record<string, { newValue?: unknown }>, area: string) => {
      const change = changes[SETTINGS_STORAGE_KEY];
      if (area !== 'local' || !change) return;
      settings = migrateSettings(change.newValue);
      void syncDetectorRegistration(settings).catch(logError('register the detector'));
      void applyHistoryRetention(settings).catch(logError('apply history retention'));
      for (const tabId of store.tabIds()) badge.schedule(tabId);
      ports.allTabsChanged();
    }),
  );

  async function syncAfterPermissionChange(): Promise<void> {
    await syncDetectorRegistration(settings);
    ports.allTabsChanged();
  }

  const webRequest = (ext as Partial<typeof ext>).webRequest;
  if (webRequest?.onHeadersReceived) {
    webRequest.onHeadersReceived.addListener(
      (details: Browser.webRequest.OnHeadersReceivedDetails) => {
        afterReady(() => detection.handleNetwork(details as unknown as NetworkDetails))();
        return undefined;
      },
      { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other', 'object'] },
      ['responseHeaders'],
    );
  }

  const notifications = (ext as Partial<typeof ext>).notifications;
  notifications?.onClicked.addListener((notificationId: string) => {
    const id = Number(notificationId.split(':')[1]);
    if (Number.isInteger(id)) ext.downloads.show(id);
    void notifications.clear(notificationId);
  });
}

async function applyHistoryRetention(settings: Settings): Promise<void> {
  if (settings.privacy.historyRetentionDays === 0) await clearHistory();
  else await pruneHistory(Date.now() - settings.privacy.historyRetentionDays * DAY_MS);
}

function logError(action: string) {
  return (error: unknown) => console.warn(`MediaGrab: failed to ${action}:`, error);
}
