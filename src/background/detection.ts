import type { DetectorAnswer } from '../core/detector-protocol';
import { classifyCandidate, type ClassifiedMedia } from '../core/media/classify';
import type { MediaCandidate } from '../core/media/candidate';
import type { Rejections } from '../core/media/types';
import { rawItemToCandidate, type DetectorMessage } from '../core/messages';
import { originOf } from '../core/media/status';
import { candidateFromResponse, type ResponseLike } from '../core/network';
import { isRestrictedPageUrl, pageAddress } from '../core/security/url';
import { isAutoDetectionAllowed, isSiteExcluded, type Settings } from '../core/settings/settings';
import type { Browser } from '../platform/browser';
import { ext } from '../platform/browser';
import type { TabState, TabStore } from './tab-store';

/** Identifies the document a detector runs in. */
function documentKey(sender: Browser.runtime.MessageSender): string {
  return sender.documentId ?? `frame:${sender.frameId ?? 0}`;
}

/** Answers that send the browser on to another address. */
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_OPEN_REDIRECTS = 100;

/** Largest data: URL kept in a media record (larger ones are listed as unsupported). */
const MAX_STORED_DATA_URL = 256 * 1024;

type Hello = Extract<DetectorMessage, { type: 'detector/hello' }>;
type Report = Extract<DetectorMessage, { type: 'detector/report' }>;

export interface NetworkDetails extends ResponseLike {
  /** The same for a request and those it is redirected to. */
  requestId: string;
  tabId: number;
  frameId: number;
  documentId?: string;
  documentLifecycle?: string;
  initiator?: string;
}

export interface DetectionDependencies {
  store: TabStore;
  settings: () => Settings;
  /** Whether the user allowed MediaGrab to read this address without a click. */
  hasAccess: (url: string) => boolean;
  /** `chrome-extension://<id>/`, to leave out MediaGrab's own requests. */
  extensionOrigin: string;
}

/** Documents of a tab whose detectors may no longer watch them. */
export interface StoppedDetectors {
  tabId: number;
  documentIds: string[];
}

/**
 * Turns detector reports and network observations into per-tab records,
 * applying the user's site rules, private-window policy and page boundaries.
 */
export class DetectionService {
  private readonly store: TabStore;
  /** The address a page asked for, by request, while servers send it on. */
  private readonly redirected = new Map<string, string>();

  constructor(private readonly deps: DetectionDependencies) {
    this.store = deps.store;
  }

  private classify(
    candidates: MediaCandidate[],
    documentUrl: string | null | undefined = null,
    documentTitle: string | null = null,
  ): { media: ClassifiedMedia[]; segments: number; rejected: Rejections } {
    const media: ClassifiedMedia[] = [];
    const rejected: Rejections = {};
    let segments = 0;
    for (const candidate of candidates) {
      const result = classifyCandidate(candidate, {
        maxDataUrlLength: MAX_STORED_DATA_URL,
        documentUrl,
        documentTitle,
      });
      if (result.kind === 'media') media.push(result);
      else if (result.kind === 'segment') segments += 1;
      else rejected[result.reason] = (rejected[result.reason] ?? 0) + 1;
    }
    return { media, segments, rejected };
  }

  private blocked(pageUrl: string, incognito: boolean, settings: Settings): boolean {
    return (
      (incognito && !settings.privacy.allowIncognito) ||
      isRestrictedPageUrl(pageUrl) ||
      isSiteExcluded(pageUrl, settings)
    );
  }

  /**
   * The address site rules are applied to. Frames use the tab's address when
   * MediaGrab can see it, otherwise the top origin the browser told the frame.
   */
  private topPageUrl(message: Hello, sender: Browser.runtime.MessageSender, tabId: number): string {
    if (message.isTop) return message.pageUrl;
    if (sender.tab?.url) return sender.tab.url;
    const stored = this.store.get(tabId)?.pageUrl;
    if (message.topOrigin) {
      return stored && originOf(stored) === message.topOrigin ? stored : `${message.topOrigin}/`;
    }
    return stored ?? message.pageUrl;
  }

  /**
   * A detector asks whether it may watch its document. It may on sites the user
   * allowed, or for a scan the user asked for, unless a rule forbids it. One in
   * a frame that has stayed learns when the page around it changed its route.
   */
  handleHello(message: Hello, sender: Browser.runtime.MessageSender): DetectorAnswer {
    const tabId = sender.tab?.id;
    if (tabId == null || tabId < 0) return { active: false };
    // Only what the user sees: not a page the browser prepares or keeps in the background.
    if (sender.documentLifecycle && sender.documentLifecycle !== 'active') return { active: false };
    const settings = this.deps.settings();
    const incognito = sender.tab?.incognito ?? false;
    const topPageUrl = this.topPageUrl(message, sender, tabId);
    const documentUrl = sender.url ?? message.frameUrl ?? message.pageUrl;
    if (this.blocked(topPageUrl, incognito, settings)) return { active: false };
    if (isSiteExcluded(documentUrl, settings)) return { active: false };
    const automatic =
      isAutoDetectionAllowed(topPageUrl, settings) && this.deps.hasAccess(documentUrl);
    // A forged "manual" flag can only enable passive, local detection; exclusions,
    // restricted pages and the private-window policy are enforced above regardless.
    if (!automatic && !message.manual) return { active: false };

    const known = this.store.get(tabId);
    if (message.isTop && sender.frameId === 0) {
      this.store.startPage(
        tabId,
        {
          documentId: sender.documentId ?? null,
          pageUrl: message.pageUrl,
          pageTitle: message.pageTitle,
          incognito,
        },
        {
          // A scan the user asked for may have started the new route already.
          force:
            message.navigation &&
            pageAddress(known?.pageUrl ?? '') !== pageAddress(message.pageUrl),
          startedAt: message.routeStartedAt,
        },
      );
      if (message.meta) this.store.updatePage(tabId, { meta: message.meta });
    } else if (!known || known.left || this.isAnotherPage(known, topPageUrl)) {
      this.store.startPage(tabId, {
        documentId: null,
        pageUrl: topPageUrl,
        pageTitle: sender.tab?.title ?? '',
        incognito,
      });
    }
    const routeStartedAt = this.store.acceptDetector(tabId, documentKey(sender), {
      origin: originOf(documentUrl) ?? '',
      automatic,
    });
    return routeStartedAt == null || message.isTop
      ? { active: true }
      : { active: true, routeStartedAt };
  }

  /** Whether a frame is on another page than the known one. The page itself may be out of sight. */
  private isAnotherPage({ documentId, pageUrl }: TabState, topPageUrl: string): boolean {
    if (originOf(pageUrl) !== originOf(topPageUrl)) return true;
    return documentId == null && pageAddress(pageUrl) !== pageAddress(topPageUrl);
  }

  /**
   * A page was left. What the tab shows next may be out of MediaGrab's sight.
   * Only the document tells whose message this is: the browser may have put the
   * page aside by now, and then its frame is no longer number 0.
   */
  handleLeft(sender: Browser.runtime.MessageSender): { active: boolean } {
    if (sender.tab?.id != null) this.store.leavePage(sender.tab.id, sender.documentId ?? null);
    return { active: false };
  }

  /**
   * The user asked to scan a tab: settles which page it shows before the
   * detectors of its documents answer, in whatever order they do.
   */
  beginScan(tab: Browser.tabs.Tab, documents: { top: string | null; all: string[] }): void {
    if (tab.id == null || !tab.url || !documents.top) return;
    const known = this.store.get(tab.id);
    this.store.startPage(
      tab.id,
      {
        documentId: documents.top,
        pageUrl: tab.url,
        pageTitle: tab.title ?? '',
        incognito: tab.incognito,
      },
      {
        force:
          known?.documentId === documents.top &&
          pageAddress(known.pageUrl) !== pageAddress(tab.url),
        liveDocuments: documents.all,
      },
    );
  }

  /**
   * Applies the current site access and site rules to pages that are already
   * open. What was found on a site that is excluded now is forgotten. Returns
   * the documents whose detectors have to stop.
   */
  applyRules(): StoppedDetectors[] {
    const settings = this.deps.settings();
    const stopped: StoppedDetectors[] = [];
    for (const tabId of this.store.tabIds()) {
      const tab = this.store.get(tabId);
      if (!tab) continue;
      const blocked = this.blocked(tab.pageUrl, tab.incognito, settings);
      const automatic = isAutoDetectionAllowed(tab.pageUrl, settings);
      const documentIds = Object.entries(tab.detectors)
        .filter(
          ([, detector]) =>
            blocked ||
            isSiteExcluded(detector.origin, settings) ||
            (detector.automatic && !(automatic && this.deps.hasAccess(detector.origin))),
        )
        .map(([documentId]) => documentId);
      if (documentIds.length > 0) stopped.push({ tabId, documentIds });
      if (blocked) {
        this.store.removeTab(tabId);
        continue;
      }
      this.store.dropDetectors(tabId, documentIds);
      this.store.removeRecords(
        tabId,
        ({ frameUrl, pageUrl }) =>
          (frameUrl != null && isSiteExcluded(frameUrl, settings)) ||
          (pageUrl !== tab.pageUrl && isSiteExcluded(pageUrl, settings)),
      );
    }
    return stopped;
  }

  /**
   * Records what a detector found. A refused report makes the detector ask
   * again: the list may have been cleared, or its site may no longer be allowed.
   */
  handleReport(message: Report, sender: Browser.runtime.MessageSender): { active: boolean } {
    const tabId = sender.tab?.id;
    if (tabId == null || tabId < 0) return { active: false };
    const settings = this.deps.settings();
    const incognito = sender.tab?.incognito ?? false;
    const tab = this.store.get(tabId);
    if (!tab?.detectors[documentKey(sender)]) return { active: false };
    if (this.blocked(tab.pageUrl, incognito, settings)) return { active: false };
    const { media, segments, rejected } = this.classifyReport(message, message.items, sender, tab);
    this.store.ingest(tabId, media, segments);
    // Last: what has left one place of the page may be shown in another. A file whose address
    // was signed anew is still there.
    const latest = new Map(media.map(({ key, url }) => [key, url]));
    const gone = this.classifyReport(message, message.gone, sender, tab).media;
    this.store.leave(
      tabId,
      gone.filter(({ key, url }) => (latest.get(key) ?? url) === url),
    );
    this.store.noteDiagnostics(tabId, {
      rejected,
      frameOrigins: message.isTop ? message.frameOrigins : [],
      scanned: message.isTop && message.stats ? message.stats : null,
    });
    if (message.isTop) {
      this.store.updatePage(tabId, {
        pageTitle: message.pageTitle,
        scanned: true,
        stats: message.stats,
      });
    } else {
      this.store.updatePage(tabId, { scanned: true });
    }
    return { active: true };
  }

  private classifyReport(
    message: Report,
    items: Report['items'],
    sender: Browser.runtime.MessageSender,
    tab: TabState,
  ) {
    const frameUrl = message.isTop ? null : message.frameUrl;
    const documentId = sender.documentId ?? null;
    return this.classify(
      items.map((item) => rawItemToCandidate(item, frameUrl, documentId)),
      message.isTop ? tab.pageUrl : message.frameUrl,
      // The reporting document's own title (the frame's, for frames).
      message.pageTitle,
    );
  }

  async handleNetwork(details: NetworkDetails): Promise<void> {
    const settings = this.deps.settings();
    if (!settings.detection.networkDetection || details.tabId < 0) return;
    // Only the page the user sees: not prerendering, cached or unloading documents.
    if (details.documentLifecycle && details.documentLifecycle !== 'active') return;
    if (details.initiator && `${details.initiator}/`.startsWith(this.deps.extensionOrigin)) return;
    if (details.initiator && isSiteExcluded(details.initiator, settings)) return;
    const { requestId } = details;
    const requestedUrl = this.redirected.get(requestId) ?? null;
    const tab = this.store.get(details.tabId);
    if (REDIRECTS.has(details.statusCode)) {
      if (tab && this.blocked(tab.pageUrl, tab.incognito, settings)) return;
      this.redirected.set(requestId, requestedUrl ?? details.url);
      for (const oldest of [...this.redirected.keys()].slice(0, -MAX_OPEN_REDIRECTS)) {
        this.redirected.delete(oldest);
      }
      return;
    }
    this.redirected.delete(requestId);
    const candidate = candidateFromResponse(details);
    if (!candidate) return;

    const newTopDocument =
      details.frameId === 0 &&
      details.documentId != null &&
      tab != null &&
      tab.documentId != null &&
      tab.documentId !== details.documentId;
    if (!tab || tab.left || newTopDocument) {
      const tabInfo = await ext.tabs.get(details.tabId).catch(() => null);
      if (!tabInfo) return; // The tab no longer exists.
      const pageUrl = tabInfo.url ?? details.initiator ?? details.url;
      if (this.blocked(pageUrl, tabInfo.incognito, settings)) return;
      if (!isAutoDetectionAllowed(pageUrl, settings)) return;
      this.store.startPage(details.tabId, {
        documentId: details.frameId === 0 ? (details.documentId ?? null) : null,
        pageUrl,
        pageTitle: tabInfo.title ?? '',
        incognito: tabInfo.incognito,
      });
    } else if (
      this.blocked(tab.pageUrl, tab.incognito, settings) ||
      !isAutoDetectionAllowed(tab.pageUrl, settings)
    ) {
      return;
    }
    const documentId = details.documentId ?? null;
    // A file that a tab opens is a page of its own, whatever page led there.
    const askedFrom =
      details.type === 'main_frame'
        ? null
        : this.store.get(details.tabId)?.detectors[documentId ?? '']?.origin || details.initiator;
    const { media, segments, rejected } = this.classify([{ ...candidate, documentId }], askedFrom);
    this.store.ingest(details.tabId, media, segments, { fromNetwork: true, requestedUrl });
    if (Object.keys(rejected).length > 0) this.store.noteDiagnostics(details.tabId, { rejected });
  }
}
