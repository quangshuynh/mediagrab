import type { DetectorMessageInput, RawItem } from '../core/messages';
import { isStopDetectorMessage } from '../core/detector-protocol';
import { MAX_REPORT_ITEMS } from '../core/limits';
import { classifyScheme, stripHash } from '../core/security/url';
import { ext } from '../platform/browser';
import { extractPageMeta } from './page-meta';
import {
  AdContainerCache,
  collectMediaElements,
  contentShadowRootGetter,
  frameOriginsOf,
  reportKey,
  scanElement,
  scanOpenGraph,
} from './scan';

/**
 * Detector runtime. Runs in the isolated world of pages the user allowed
 * (registered content script, from the start of page load) or of the active
 * tab when the popup opens.
 *
 * Performance: scanning is time-sliced into idle periods, mutations are
 * debounced, only changed items are re-sent, the per-page total is bounded,
 * and nothing runs at all on pages where detection is not active.
 */

const MUTATION_DEBOUNCE_MS = 350;
const MUTATION_MAX_WAIT_MS = 1500;
const FLUSH_DEBOUNCE_MS = 300;
const FLUSH_MAX_WAIT_MS = 1500;
const MAX_ITEMS_PER_PAGE = 3000;
const MAX_PENDING_ELEMENTS = 5000;
const SLICE_BUDGET_MS = 8;
const MANUAL_SCAN_WINDOW_MS = 10_000;
/** New titles followed per route: some pages count down in their title, or make it blink. */
const MAX_TITLE_UPDATES = 10;
const OBSERVED_ATTRIBUTES = [
  'src',
  'srcset',
  'href',
  'poster',
  'type',
  'data-src',
  'data-srcset',
  'data-lazy-src',
  'data-original',
];
const MUTATION_OPTIONS: MutationObserverInit = {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: OBSERVED_ATTRIBUTES,
};
const MEDIA_EVENTS = ['loadedmetadata', 'load'] as const;
const RESOURCE_INITIATORS = new Set([
  'video',
  'audio',
  'xmlhttprequest',
  'fetch',
  'other',
  'link',
  'track',
]);
/** Media elements load files themselves; streaming players fetch them from script. */
function initiatorOf(type: string): 'media' | 'script' | null {
  if (type === 'video' || type === 'audio' || type === 'track') return 'media';
  if (type === 'xmlhttprequest' || type === 'fetch') return 'script';
  return null;
}
const RESOURCE_PATTERN =
  /\.(m3u8|mpd|mp4|m4v|webm|mov|mkv|mp3|m4a|aac|oga|ogg|opus|flac|wav|vtt|srt|ttml)(?:$|[?#;])/i;
/**
 * Browsers keep only this many resource timing entries unless the page asks for
 * more. Entries beyond it reach observers that already exist, but are lost to a
 * detector that starts later (for example when the popup opens).
 */
const DEFAULT_RESOURCE_BUFFER_SIZE = 250;
const MAX_FRAME_ORIGINS = 50;

interface DetectorHandle {
  rescan(): void;
  stop(): void;
}

type DetectorGlobal = typeof globalThis & {
  __mediagrabDetector?: DetectorHandle;
  __mediagrabManualScan?: number;
};

const scope = globalThis as DetectorGlobal;

function schedule(callback: () => void): void {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(callback, { timeout: 500 });
  else setTimeout(callback, 16);
}

/** The top page's origin as the browser reports it to this frame (frames only). */
function topOrigin(): string | null {
  const ancestors = (location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
  const top = ancestors && ancestors.length > 0 ? ancestors[ancestors.length - 1] : null;
  return top && /^https?:\/\//.test(top) ? top : null;
}

function isManualScanRecent(): boolean {
  return Date.now() - (scope.__mediagrabManualScan ?? 0) < MANUAL_SCAN_WINDOW_MS;
}

function domReady(): Promise<void> {
  if (document.readyState !== 'loading') return Promise.resolve();
  return new Promise((resolve) => {
    document.addEventListener('DOMContentLoaded', () => resolve(), { once: true });
  });
}

/** Browsers load likely next pages in advance: resolves once the user really opens this one. */
function shown(): Promise<void> {
  if (!(document as Document & { prerendering?: boolean }).prerendering) return Promise.resolve();
  return new Promise((resolve) => {
    document.addEventListener('prerenderingchange', () => resolve(), { once: true });
  });
}

class Detector implements DetectorHandle {
  private readonly isTop = window === window.top;
  private readonly sent = new Map<string, string>();
  private readonly ads = new AdContainerCache();
  private queue: RawItem[] = [];
  private pending = new Set<Element>();
  private mutationTimer: ReturnType<typeof setTimeout> | null = null;
  private mutationFirstAt = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushFirstAt = 0;
  private observer: MutationObserver | null = null;
  private resourceObserver: PerformanceObserver | null = null;
  private stopped = false;
  /** Nothing is sent about a page the user has not opened yet. */
  private visible = false;
  private currentUrl = stripHash(location.href);
  /** When the current route of a single-page app began (0: the page's first one). */
  private routeStartedAt = 0;
  /** The page's title as MediaGrab was last told. */
  private title = '';
  private titleUpdates = 0;
  /** Players reported on this route: the page's title may name them. */
  private readonly players = new Map<string, RawItem>();
  private scanMs = 0;
  private scannedElements = 0;
  /** Started for a scan the user asked for (popup), rather than by site access. */
  private manual = isManualScanRecent();
  private readonly startedLate = document.readyState === 'complete';
  private resourceBufferFull = false;
  private readonly getShadowRoot = contentShadowRootGetter();
  private readonly watchedShadowRoots = new WeakSet<ShadowRoot>();
  private shadowRootCount = 0;
  private readonly frameOrigins = new Set<string>();
  private readonly cleanups: Array<() => void> = [];

  async start(): Promise<void> {
    // Observe resource timing before anything else: the browser hands entries past
    // its buffer limit only to observers that already exist.
    this.observeResources();
    this.listenForStop();
    await shown();
    if (this.stopped) return;
    this.visible = true;
    if (this.queue.length > 0) this.scheduleFlush();
    // The hello carries page metadata only once the document has been parsed.
    const parsedAtHello = document.readyState !== 'loading';
    const response = await this.hello(false);
    if (!response?.active || this.stopped) {
      this.stop();
      return;
    }
    await domReady();
    if (this.stopped) return;
    // Parsing often finishes while the first hello is answered: send the title and
    // metadata whenever that hello went out without them.
    if (!parsedAtHello && this.isTop) void this.hello(false);
    this.observeMutations();
    this.listen();
    this.fullScan();
  }

  rescan(): void {
    if (this.stopped) return;
    if (isManualScanRecent()) {
      // A manual scan of a page that was already being watched: report everything again.
      this.manual = true;
      this.sent.clear();
      const url = stripHash(location.href);
      const navigated = url !== this.currentUrl;
      if (navigated) this.enterRoute(url);
      void this.hello(this.isTop && navigated);
      // Players rarely request a stream twice. Requests of earlier routes are over.
      this.noteResources(
        performance
          .getEntriesByType('resource')
          .filter((entry) => entry.startTime >= this.routeStartedAt),
      );
    }
    this.fullScan();
  }

  stop(): void {
    this.stopped = true;
    this.observer?.disconnect();
    this.resourceObserver?.disconnect();
    if (this.mutationTimer) clearTimeout(this.mutationTimer);
    if (this.flushTimer) clearTimeout(this.flushTimer);
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.queue = [];
    this.pending.clear();
    if (scope.__mediagrabDetector === this) delete scope.__mediagrabDetector;
  }

  private base(): string {
    return document.baseURI || location.href;
  }

  private async send(message: DetectorMessageInput): Promise<{ active?: boolean } | undefined> {
    try {
      return await ext.runtime.sendMessage<DetectorMessageInput, { active?: boolean } | undefined>(
        message,
      );
    } catch {
      // The extension was reloaded or removed: this context can no longer talk to it.
      this.stop();
      return undefined;
    }
  }

  private hello(navigation: boolean) {
    this.title = document.title;
    return this.send({
      type: 'detector/hello',
      pageUrl: location.href,
      pageTitle: document.title,
      frameUrl: location.href,
      isTop: this.isTop,
      topOrigin: this.isTop ? null : topOrigin(),
      navigation,
      manual: this.manual,
      meta:
        this.isTop && document.readyState !== 'loading'
          ? extractPageMeta(document, this.base())
          : null,
    });
  }

  private enqueue(items: RawItem[]): void {
    for (const item of items) {
      const signature = JSON.stringify([
        item.url,
        item.width,
        item.height,
        item.duration,
        item.live,
        item.title,
        item.thumbnailUrl,
        item.variants.length,
        item.ad,
        item.thumbnailOf,
        item.player,
      ]);
      const id = reportKey(item);
      if (this.sent.get(id) === signature) continue;
      if (!this.sent.has(id) && this.sent.size >= MAX_ITEMS_PER_PAGE) continue;
      this.sent.set(id, signature);
      if (item.player) this.players.set(id, item);
      this.queue.push(item);
    }
    if (this.queue.length > 0) this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (!this.visible) return;
    const now = Date.now();
    if (!this.flushTimer) this.flushFirstAt = now;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    const wait =
      this.queue.length >= 100 || now - this.flushFirstAt >= FLUSH_MAX_WAIT_MS
        ? 0
        : FLUSH_DEBOUNCE_MS;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, wait);
  }

  private flush(): void {
    if (this.stopped || this.queue.length === 0) return;
    void this.report(this.queue.splice(0, MAX_REPORT_ITEMS));
    if (this.queue.length > 0) this.scheduleFlush();
  }

  /**
   * Sends what was found. A refusal means MediaGrab does not know this page (its
   * list was cleared) or may no longer read it: asking again tells which.
   */
  private async report(items: RawItem[]): Promise<void> {
    const message: DetectorMessageInput = {
      type: 'detector/report',
      pageUrl: location.href,
      pageTitle: document.title,
      frameUrl: location.href,
      isTop: this.isTop,
      items,
      frameOrigins: [...this.frameOrigins],
      stats: this.stats(),
    };
    const response = await this.send(message);
    if (this.stopped || response?.active !== false) return;
    const again = await this.hello(false);
    if (this.stopped) return;
    if (again?.active) await this.send({ ...message, pageTitle: document.title });
    else this.stop();
  }

  private stats() {
    return {
      scanMs: Math.round(this.scanMs * 10) / 10,
      elements: this.scannedElements,
      shadowRoots: this.shadowRootCount,
      resourceBufferFull: this.resourceBufferFull,
      startedLate: this.startedLate,
    };
  }

  private fullScan(): void {
    const started = performance.now();
    const { elements, shadowRoots } = collectMediaElements(document, this.getShadowRoot);
    this.watchShadowRoots(shadowRoots);
    this.enqueue(scanOpenGraph(document, this.base()));
    this.processElements(elements, started);
  }

  /**
   * Mutations and media events inside shadow roots do not reach the document,
   * so each shadow root found is observed on its own.
   */
  private watchShadowRoots(roots: ShadowRoot[]): void {
    for (const root of roots) {
      if (this.watchedShadowRoots.has(root)) continue;
      this.watchedShadowRoots.add(root);
      this.shadowRootCount += 1;
      this.observer?.observe(root, MUTATION_OPTIONS);
      this.listenForMediaEvents(root);
    }
  }

  private processElements(elements: Element[], started = performance.now()): void {
    let index = 0;
    let busy = performance.now() - started;
    const step = () => {
      if (this.stopped) return;
      const sliceStart = performance.now();
      const sliceFrom = index;
      const base = this.base();
      const found: RawItem[] = [];
      while (index < elements.length && performance.now() - sliceStart < SLICE_BUDGET_MS) {
        const element = elements[index++];
        if (element?.isConnected) found.push(...scanElement(element, base, this.ads));
      }
      busy += performance.now() - sliceStart;
      this.noteFrames(elements.slice(sliceFrom, index));
      this.enqueue(found);
      if (index < elements.length) {
        schedule(step);
      } else {
        this.scanMs = busy;
        this.scannedElements = elements.length;
        if (this.queue.length === 0 && this.isTop) this.reportEmptyScan();
      }
    };
    schedule(step);
  }

  private noteFrames(elements: Element[]): void {
    for (const origin of frameOriginsOf(elements, this.base())) {
      if (this.frameOrigins.size >= MAX_FRAME_ORIGINS) return;
      this.frameOrigins.add(origin);
    }
  }

  /** Lets the popup distinguish "scanned, nothing found" from "not scanned yet". */
  private reportEmptyScan(): void {
    void this.report([]);
  }

  private observeMutations(): void {
    this.observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === 'attributes') {
          this.addPending(mutation.target as Element);
        } else {
          for (const node of Array.from(mutation.addedNodes)) {
            if (node.nodeType === Node.ELEMENT_NODE) this.addPending(node as Element);
          }
        }
      }
      this.scheduleMutationScan();
    });
    this.observer.observe(document.documentElement, MUTATION_OPTIONS);
  }

  private addPending(element: Element): void {
    if (this.pending.size >= MAX_PENDING_ELEMENTS) return;
    const name = element.localName;
    // <source>/<track> changes are reported through their media element.
    if ((name === 'source' || name === 'track') && element.parentElement) {
      this.pending.add(element.parentElement);
    }
    this.pending.add(element);
  }

  private scheduleMutationScan(): void {
    const now = Date.now();
    if (!this.mutationTimer) this.mutationFirstAt = now;
    if (this.mutationTimer) clearTimeout(this.mutationTimer);
    const wait = now - this.mutationFirstAt >= MUTATION_MAX_WAIT_MS ? 0 : MUTATION_DEBOUNCE_MS;
    this.mutationTimer = setTimeout(() => {
      this.mutationTimer = null;
      this.checkUrl();
      this.checkTitle();
      const roots = [...this.pending];
      this.pending.clear();
      const elements = new Set<Element>();
      for (const root of roots) {
        if (!root.isConnected) continue;
        const found = collectMediaElements(root, this.getShadowRoot);
        this.watchShadowRoots(found.shadowRoots);
        for (const element of found.elements) elements.add(element);
      }
      if (elements.size > 0) this.processElements([...elements]);
    }, wait);
  }

  private observeResources(): void {
    if (typeof PerformanceObserver !== 'function') return;
    try {
      this.resourceBufferFull =
        performance.getEntriesByType('resource').length >= DEFAULT_RESOURCE_BUFFER_SIZE;
      this.resourceObserver = new PerformanceObserver((list) =>
        this.noteResources(list.getEntries()),
      );
      this.resourceObserver.observe({ type: 'resource', buffered: true });
    } catch {
      this.resourceObserver = null;
    }
  }

  /** Requests for media files, as the browser recorded them. */
  private noteResources(entries: PerformanceEntryList): void {
    const items: RawItem[] = [];
    for (const entry of entries as PerformanceResourceTiming[]) {
      if (!RESOURCE_INITIATORS.has(entry.initiatorType) || !RESOURCE_PATTERN.test(entry.name)) {
        continue;
      }
      if (classifyScheme(entry.name) !== 'http' || entry.name.length > 8192) continue;
      items.push({
        url: entry.name,
        source: 'resource',
        mime: null,
        width: null,
        height: null,
        duration: null,
        live: false,
        title: null,
        thumbnailUrl: null,
        track: null,
        variants: [],
        ad: false,
        thumbnailOf: null,
        element: null,
        player: null,
        initiator: initiatorOf(entry.initiatorType),
        // Chromium 109+ and Firefox expose the status; cross-origin entries report 0.
        partial: (entry as { responseStatus?: number }).responseStatus === 206,
      });
    }
    if (items.length > 0) this.enqueue(items);
  }

  private readonly onMediaEvent = (event: Event) => {
    const target = event.target as Element | null;
    if (!target || this.stopped) return;
    const name = target.localName;
    if (name === 'video' || name === 'audio' || name === 'img') {
      this.enqueue(scanElement(target, this.base(), this.ads));
    }
  };

  /** The background tells detectors to stop when their site is no longer allowed. */
  private listenForStop(): void {
    const onMessage = (message: unknown) => {
      if (isStopDetectorMessage(message)) this.stop();
    };
    ext.runtime.onMessage.addListener(onMessage);
    this.cleanups.push(() => ext.runtime.onMessage.removeListener(onMessage));
  }

  private listenForMediaEvents(root: Document | ShadowRoot): void {
    for (const type of MEDIA_EVENTS) {
      root.addEventListener(type, this.onMediaEvent, { capture: true, passive: true });
    }
    this.cleanups.push(() => {
      for (const type of MEDIA_EVENTS) {
        root.removeEventListener(type, this.onMediaEvent, { capture: true });
      }
    });
  }

  private listen(): void {
    this.listenForMediaEvents(document);

    const onNavigate = () => this.checkUrl();
    window.addEventListener('popstate', onNavigate);
    this.cleanups.push(() => window.removeEventListener('popstate', onNavigate));
    const navigation = (window as { navigation?: EventTarget }).navigation;
    if (navigation) {
      navigation.addEventListener('navigatesuccess', onNavigate);
      this.cleanups.push(() => navigation.removeEventListener('navigatesuccess', onNavigate));
    }

    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      // Restored from the back/forward cache: the background treated this page as gone.
      this.sent.clear();
      void this.hello(true).then((response) => this.continueAfterNavigation(response));
    };
    window.addEventListener('pageshow', onPageShow);
    this.cleanups.push(() => window.removeEventListener('pageshow', onPageShow));
  }

  private enterRoute(url: string): void {
    this.currentUrl = url;
    this.routeStartedAt = performance.now();
    this.titleUpdates = 0;
    this.players.clear();
  }

  /**
   * Pages that change without reloading often set their title after their
   * address. It names the page's media, and the players of video sites.
   */
  private checkTitle(): void {
    if (document.title === this.title || this.titleUpdates >= MAX_TITLE_UPDATES) return;
    this.titleUpdates += 1;
    if (this.isTop) void this.hello(false);
    this.title = document.title;
    this.queue.push(...this.players.values());
    if (this.queue.length > 0) this.scheduleFlush();
  }

  private checkUrl(): void {
    const url = stripHash(location.href);
    if (url === this.currentUrl) return;
    this.enterRoute(url);
    if (!this.isTop) return;
    // Same-document navigation (single-page app), such as the next lesson of a
    // course: start a fresh page. A detector the user started keeps its manual
    // status, so the new route is scanned without reopening the popup.
    this.sent.clear();
    void this.hello(true).then((response) => this.continueAfterNavigation(response));
  }

  private continueAfterNavigation(response: { active?: boolean } | undefined): void {
    if (this.stopped) return;
    if (!response?.active) {
      // The new address is excluded or no longer allowed.
      this.stop();
      return;
    }
    this.fullScan();
  }
}

export function startDetector(): void {
  const existing = scope.__mediagrabDetector;
  if (existing) {
    existing.rescan();
    return;
  }
  const detector = new Detector();
  scope.__mediagrabDetector = detector;
  void detector.start();
}
