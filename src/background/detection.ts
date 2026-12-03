import { classifyCandidate, type ClassifiedMedia } from '../core/media/classify';
import type { MediaCandidate } from '../core/media/candidate';
import { rawItemToCandidate, type DetectorMessage } from '../core/messages';
import { candidateFromResponse, type ResponseLike } from '../core/network';
import { isRestrictedPageUrl } from '../core/security/url';
import { isAutoDetectionAllowed, isSiteExcluded, type Settings } from '../core/settings/settings';
import type { Browser } from '../platform/browser';
import { ext } from '../platform/browser';
import type { TabStore } from './tab-store';

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Largest data: URL kept in a media record (larger ones are listed as unsupported). */
const MAX_STORED_DATA_URL = 256 * 1024;

type Hello = Extract<DetectorMessage, { type: 'detector/hello' }>;
type Report = Extract<DetectorMessage, { type: 'detector/report' }>;

export interface NetworkDetails extends ResponseLike {
  tabId: number;
  frameId: number;
  documentId?: string;
  documentLifecycle?: string;
  initiator?: string;
}

/**
 * Turns detector reports and network observations into per-tab records,
 * applying the user's site rules, private-window policy and page boundaries.
 */
export class DetectionService {
  constructor(
    private readonly store: TabStore,
    private readonly settings: () => Settings,
    private readonly extensionOrigin: string,
  ) {}

  private classify(
    candidates: MediaCandidate[],
    documentUrl: string | null = null,
    documentTitle: string | null = null,
  ): { media: ClassifiedMedia[]; segments: number; rejected: Record<string, number> } {
    const media: ClassifiedMedia[] = [];
    const rejected: Record<string, number> = {};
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

  handleHello(message: Hello, sender: Browser.runtime.MessageSender): { active: boolean } {
    const tabId = sender.tab?.id;
    if (tabId == null || tabId < 0) return { active: false };
    const settings = this.settings();
    const incognito = sender.tab?.incognito ?? false;
    const topPageUrl = this.topPageUrl(message, sender, tabId);
    if (this.blocked(topPageUrl, incognito, settings)) return { active: false };
    // A forged "manual" flag can only enable passive, local detection; exclusions,
    // restricted pages and the private-window policy are enforced above regardless.
    const active = message.manual || isAutoDetectionAllowed(topPageUrl, settings);
    if (!active) return { active: false };

    const detectorOrigin = originOf(message.frameUrl ?? message.pageUrl);
    if (message.isTop && sender.frameId === 0) {
      this.store.startPage(
        tabId,
        {
          documentId: sender.documentId ?? null,
          pageUrl: message.pageUrl,
          pageTitle: message.pageTitle,
          incognito,
        },
        { force: message.navigation },
      );
      if (message.meta) this.store.updatePage(tabId, { meta: message.meta });
    } else if (!this.store.get(tabId)) {
      this.store.startPage(tabId, {
        documentId: null,
        pageUrl: topPageUrl,
        pageTitle: sender.tab?.title ?? '',
        incognito,
      });
    }
    if (detectorOrigin) {
      this.store.noteDiagnostics(tabId, {
        detector: {
          origin: detectorOrigin,
          document: sender.documentId ?? `frame:${sender.frameId ?? 0}`,
        },
      });
    }
    return { active: true };
  }

  handleReport(message: Report, sender: Browser.runtime.MessageSender): void {
    const tabId = sender.tab?.id;
    if (tabId == null || tabId < 0) return;
    const settings = this.settings();
    const incognito = sender.tab?.incognito ?? false;
    const tab = this.store.get(tabId);
    if (!tab) return; // Reports are only accepted after an accepted hello.
    if (this.blocked(tab.pageUrl, incognito, settings)) return;
    const frameUrl = message.isTop ? null : message.frameUrl;
    const { media, segments, rejected } = this.classify(
      message.items.map((item) => rawItemToCandidate(item, frameUrl)),
      message.isTop ? tab.pageUrl : message.frameUrl,
      // The reporting document's own title (the frame's, for frames).
      message.pageTitle,
    );
    this.store.ingest(tabId, media, segments);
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
  }

  async handleNetwork(details: NetworkDetails): Promise<void> {
    const settings = this.settings();
    if (!settings.detection.networkDetection || details.tabId < 0) return;
    // Only the page the user sees: not prerendering, cached or unloading documents.
    if (details.documentLifecycle && details.documentLifecycle !== 'active') return;
    if (details.initiator && `${details.initiator}/`.startsWith(this.extensionOrigin)) return;
    const candidate = candidateFromResponse(details);
    if (!candidate) return;

    const tab = this.store.get(details.tabId);
    const newTopDocument =
      details.frameId === 0 &&
      details.documentId != null &&
      tab != null &&
      tab.documentId != null &&
      tab.documentId !== details.documentId;
    if (!tab || newTopDocument) {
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
    const { media, segments, rejected } = this.classify([candidate]);
    this.store.ingest(details.tabId, media, segments, { fromNetwork: true });
    if (Object.keys(rejected).length > 0) this.store.noteDiagnostics(details.tabId, { rejected });
  }
}
