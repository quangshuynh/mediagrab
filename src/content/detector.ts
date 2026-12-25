import type { DetectorMessageInput, RawItem } from '../core/messages';
import { isStopDetectorMessage, type DetectorAnswer } from '../core/detector-protocol';
import { MAX_REPORT_ITEMS } from '../core/limits';
import { playlistKey } from '../core/media/canonical';
import { classifyScheme, pageAddress } from '../core/security/url';
import { ext } from '../platform/browser';
import { describesFirstPage, extractPageMeta } from './page-meta';
import {
  isLeftOver,
  mayHaveBegunWith,
  PLAYLIST_PATTERN,
  PlaybackLog,
  type Content,
  type Playlist,
} from './playback';
import {
  AdContainerCache,
  collectMediaElements,
  contentShadowRootGetter,
  elementKeyOf,
  frameOriginsOf,
  isLoaded,
  isMediaElement,
  item,
  mayNameMedia,
  playingOf,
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
const MAX_ITEMS_PER_PAGE = 4000;
/** Pictures and the files that scripts load may be this many, so that there is room for videos. */
const MAX_MINOR_ITEMS_PER_PAGE = 3000;
/** When more has changed than this, the whole page is looked through again. */
const MAX_PENDING_ELEMENTS = 5000;
const SLICE_BUDGET_MS = 8;
const MANUAL_SCAN_WINDOW_MS = 10_000;
/** So much two clocks may differ that tell the same moment. */
const CLOCK_TOLERANCE_MS = 10;
/** A click that leads to another page may load its media this long before the address changes. */
const MAX_LEAD_MS = 10_000;
/** What may change without a word is read again after 1, 2, 4… seconds, at last every few minutes. */
const NEXT_LOOK_MS = 1000;
const MAX_LOOK_DOUBLINGS = 8;
/** What the browser has turned to by itself for so long is what the page shows now. */
const GONE_BACK_MS = 5000;
/** New titles followed per route: some pages count down in their title, or make it blink. */
const MAX_TITLE_UPDATES = 10;
const OBSERVED_ATTRIBUTES = [
  'content',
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
/** These name a player. On anything else they are of no interest, and may change all the time. */
const NAME_ATTRIBUTES = ['title', 'aria-label'];
const MUTATION_OPTIONS: MutationObserverInit = {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: [...OBSERVED_ATTRIBUTES, ...NAME_ATTRIBUTES],
};
const MEDIA_EVENTS = ['loadstart', 'loadedmetadata', 'durationchange', 'progress', 'load'] as const;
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
/** Players named for a playlist that they did not ask for. */
const MAX_RULED_OUT = 20;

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

/** How many items may be reported already when one like this is added. */
function limitOf({ player, source, url }: RawItem): number {
  const plays =
    player != null || ['video', 'audio', 'source'].includes(source) || PLAYLIST_PATTERN.test(url);
  return plays ? MAX_ITEMS_PER_PAGE : MAX_MINOR_ITEMS_PER_PAGE;
}

function isPlayer(element: Element): boolean {
  return isMediaElement(element) || element.localName === 'iframe';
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
  /** Players that an advertisement seemed to surround when they were looked at last. */
  private readonly inAds = new WeakSet<Element>();
  private queue: RawItem[] = [];
  /** What was reported and has left the page since. */
  private gone: RawItem[] = [];
  /** Files the page requested, with the time, until they are reported. */
  private requests: Array<{ item: RawItem; at: number }> = [];
  /** Elements to scan, with the time they came to the page (null: only an attribute changed). */
  private pending = new Map<Element, number | null>();
  /** Since when there have been more of them than are kept. */
  private overflowedAt: number | null = null;
  private readonly firstScannedAt = new WeakMap<Element, number>();
  private readonly playback = new PlaybackLog();
  /** The media elements on the page, by key. */
  private readonly mediaElements = new Map<string, Element>();
  /** When those left the page that were not looked for since. */
  private readonly removedAt = new Map<Element, number>();
  /** When elements came to the page or changed. The others were there from the start. */
  private readonly changedAt = new WeakMap<Element, number>();
  /**
   * What was found on this route in elements from before it, which may still
   * leave with it. The page around a frame can go on without the frame knowing,
   * so that anything it plays may be left over.
   */
  private readonly inherited = new Map<Element, RawItem[]>();
  private readonly inheritedPlaylists = new Map<string, RawItem>();
  /** Playlists that are for nothing on this page (key), and when the last answer came. */
  private readonly unwanted = new Map<string, number>();
  /** What the head of the page names, each with the address that was shown when it came there. */
  private inHead = new Map<string, { found: RawItem; page: string }>();
  private headChanged = false;
  private readonly looks = new WeakMap<Content, number>();
  private readonly lookTimers = new Map<Content, ReturnType<typeof setTimeout>>();
  private mutationTimer: ReturnType<typeof setTimeout> | null = null;
  private mutationFirstAt = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushFirstAt = 0;
  private observer: MutationObserver | null = null;
  private resourceObserver: PerformanceObserver | null = null;
  private stopped = false;
  /** Nothing is sent about a page the user has not opened yet. */
  private visible = false;
  private currentUrl = pageAddress(location.href);
  /** When the current route of a single-page app began (0: the page's first one). */
  private routeStartedAt = 0;
  private previousRouteStartedAt = 0;
  /** What the detector finds when it starts belongs to the page shown then, however old it is. */
  private startedAtRoute = 0;
  private clickedAt = -Infinity;
  /** The page's title as MediaGrab was last told. */
  private title = '';
  private titleUpdates = 0;
  /** Players reported on this route: the page's title may name them. */
  private readonly players = new Map<string, RawItem>();
  private scanMs = 0;
  private scannedElements = 0;
  /** Started for a scan the user asked for (popup), rather than by site access. */
  private manual = isManualScanRecent();
  /** In a frame that waits to hear about the page around it. */
  private asking = false;
  private readonly startedLate = document.readyState === 'complete';
  private resourceBufferFull = false;
  private readonly getShadowRoot = contentShadowRootGetter();
  private readonly watchedShadowRoots = new WeakSet<ShadowRoot>();
  /** Where media events are listened to. Pages drop components, which must not be kept alive. */
  private listeningTo: Array<WeakRef<Document | ShadowRoot>> = [];
  private shadowRootCount = 0;
  private readonly frameOrigins = new Set<string>();
  private readonly cleanups: Array<() => void> = [];

  async start(): Promise<void> {
    const settleRoute = this.startedLate ? this.observeSoftNavigations() : null;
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
    settleRoute?.();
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
    if (!isManualScanRecent()) {
      this.fullScan();
      return;
    }
    // A manual scan of a page that was already being watched: report everything again.
    this.manual = true;
    const url = pageAddress(location.href);
    const navigated = url !== this.currentUrl;
    if (navigated) this.enterRoute(url);
    const answer = this.hello(this.isTop && navigated);
    if (this.isTop) {
      this.reportAgain();
      return;
    }
    // The answer tells what of all this belongs to the page around the frame.
    this.asking = true;
    void answer.then((page) => {
      this.asking = false;
      if (page?.routeStartedAt != null) this.followPage(page.routeStartedAt);
      this.reportAgain();
    });
  }

  private reportAgain(): void {
    if (this.stopped) return;
    this.sent.clear();
    // Players rarely request a stream twice.
    this.noteResources(performance.getEntriesByType('resource'));
    this.fullScan();
  }

  /**
   * The page around this frame changed its route then. What began before may
   * only go on, or be over, and so may anything that waits to be reported.
   */
  private followPage(routeStartedAt: number): void {
    const startedAt = routeStartedAt - Date.now() + performance.now();
    // Told of the same route again, it may seem to have begun a little later.
    if (startedAt <= this.routeStartedAt + CLOCK_TOLERANCE_MS) return;
    this.previousRouteStartedAt = this.routeStartedAt;
    this.routeStartedAt = startedAt;
    this.queue = [];
  }

  stop(): void {
    this.stopped = true;
    this.observer?.disconnect();
    this.resourceObserver?.disconnect();
    if (this.mutationTimer) clearTimeout(this.mutationTimer);
    if (this.flushTimer) clearTimeout(this.flushTimer);
    for (const timer of this.lookTimers.values()) clearTimeout(timer);
    this.lookTimers.clear();
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    for (const root of this.listeningTo.splice(0)) {
      for (const type of MEDIA_EVENTS) {
        root.deref()?.removeEventListener(type, this.onMediaEvent, { capture: true });
      }
    }
    this.queue = [];
    this.gone = [];
    this.requests = [];
    this.pending.clear();
    this.mediaElements.clear();
    this.removedAt.clear();
    this.inherited.clear();
    this.inheritedPlaylists.clear();
    this.inHead.clear();
    if (scope.__mediagrabDetector === this) delete scope.__mediagrabDetector;
  }

  private base(): string {
    return document.baseURI || location.href;
  }

  private async send(message: DetectorMessageInput): Promise<Partial<DetectorAnswer> | undefined> {
    try {
      return await ext.runtime.sendMessage<
        DetectorMessageInput,
        Partial<DetectorAnswer> | undefined
      >(message);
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
      routeStartedAt: navigation ? epochOf(this.routeStartedAt) : null,
      manual: this.manual,
      meta:
        this.isTop && document.readyState !== 'loading'
          ? extractPageMeta(document, this.base())
          : null,
    });
  }

  private enqueue(items: RawItem[]): void {
    this.add(items);
    if (this.queue.length > 0) this.scheduleFlush();
  }

  private add(items: RawItem[], keyOf = reportKey): void {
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
        item.element,
        item.play,
        item.notFor,
        item.preview,
        item.inherited,
      ]);
      const id = keyOf(item);
      if (this.sent.get(id) === signature) continue;
      if (!this.sent.has(id) && this.sent.size >= limitOf(item)) continue;
      this.sent.set(id, signature);
      if (item.player) this.players.set(id, item);
      this.queue.push(item);
    }
  }

  /** What is no longer on the page. */
  private leave(items: RawItem[], keyOf = reportKey): void {
    for (const item of items) {
      this.sent.delete(keyOf(item));
      this.players.delete(keyOf(item));
      this.gone.push(item);
    }
    if (items.length > 0) this.scheduleFlush();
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
    if (this.stopped || this.asking) return;
    this.checkGone(performance.now());
    const requests = this.requests.splice(0).filter(({ at }) => at >= this.routeStartedAt);
    // Remembered apart: the element that shows a file says more about it than its request.
    this.add(
      requests.map(({ item }) => item),
      ({ url }) => `request:${url}`,
    );
    this.notePlaylists();
    if (this.queue.length === 0 && this.gone.length === 0) return;
    // An image or a file may still be shown elsewhere on the page.
    const shown = new Set([...this.inherited.values()].flat().map(reportKey));
    const gone = this.gone
      .splice(0, MAX_REPORT_ITEMS)
      .filter((item) => !shown.has(reportKey(item)));
    void this.report(this.queue.splice(0, MAX_REPORT_ITEMS), gone);
    if (this.queue.length > 0 || this.gone.length > 0) this.scheduleFlush();
  }

  /**
   * Reports the playlists that belong to what the page shows now, each with the
   * player it was loaded for when that is known. It is decided anew each time:
   * a player that begins a moment later can explain an earlier request.
   */
  private notePlaylists(): void {
    const playlists = this.playback.playlists();
    const isFromBefore = ({ content, possible, rendition, times }: Playlist) => {
      const began = (one: Content) => one.startedAt ?? this.startedAtRoute;
      if (content) return began(content) < this.routeStartedAt;
      // The player before goes on until the page has the next video, and may change its quality.
      const isItsLast = rendition && possible.length > 0;
      if (isItsLast && possible.every((one) => began(one) < this.routeStartedAt)) return true;
      return (times.at(-1) ?? 0) < this.routeStartedAt;
    };
    // Those whose stream is known, or that loaded something new since the route began, with when
    // that was asked for (0: since the route began).
    const served = new Map<Content, number>();
    for (const playlist of playlists) {
      const isNew = !isFromBefore(playlist);
      const at = isNew ? 0 : playlist.askedAt;
      const owners = playlist.content ? [playlist.content] : isNew ? playlist.possible : [];
      for (const one of owners) served.set(one, Math.min(at, served.get(one) ?? at));
    }
    const here = new Set<string>();
    for (const playlist of playlists) {
      const { url, content, finished, times, askedAt, answeredAt, rendition, forNothingAt } =
        playlist;
      const first = times.find((at) => at >= this.routeStartedAt) ?? times[0] ?? 0;
      const earlier = isFromBefore(playlist);
      const key = playlistKey(url);
      const found = item(url, 'resource', {
        element: content?.element ?? null,
        play: content?.play ?? null,
        notFor: content
          ? []
          : finished.slice(0, MAX_RULED_OUT).map(({ element, play }) => ({ element, play })),
        inherited: earlier,
        at: epochOf(first),
        againAt: askedAt > first ? epochOf(askedAt) : null,
      });
      if (!this.isShown(playlist, earlier, served)) {
        // The background has seen the answer as well, but cannot tell that it was for a player
        // that has gone on. For which one a script asked is not always certain.
        const isCertain = content ? playlist.byBrowser || rendition : earlier;
        const last = isCertain ? Math.max(answeredAt, forNothingAt ?? 0) : forNothingAt;
        const isNews = last != null && last >= this.routeStartedAt;
        if (isNews && this.unwanted.get(key) !== last) {
          this.unwanted.set(key, last);
          if (!this.inheritedPlaylists.has(key)) this.leave([found], () => key);
        }
        continue;
      }
      here.add(key);
      if (found.inherited || !this.isTop) this.inheritedPlaylists.set(key, found);
      else this.inheritedPlaylists.delete(key);
      this.add([found], () => key);
    }
    for (const [key, found] of this.inheritedPlaylists) {
      if (here.has(key)) continue;
      this.inheritedPlaylists.delete(key);
      this.leave([found], () => key);
    }
  }

  /** Whether a playlist belongs to the page as it is now. `earlier` ones began before its route. */
  private isShown(playlist: Playlist, earlier: boolean, served: Map<Content, number>): boolean {
    const { content, possible, times, askedAt } = playlist;
    if (content) return !isLeftOver(content) && (content.endedAt == null || !earlier);
    // It may be for a player on the page, unless that has a stream of its own by now. What it
    // asked for later is no proof: that may be a quality of this one.
    const isServed = (one: Content) => {
      const since = served.get(one);
      if (since == null) return false;
      return since <= askedAt || !mayHaveBegunWith(one, playlist);
    };
    if (possible.some((one) => one.endedAt == null && !(earlier && isServed(one)))) return true;
    const again = times.some((at) => at >= this.previousRouteStartedAt && at < this.routeStartedAt);
    return !earlier && !again;
  }

  /**
   * Sends what was found. A refusal means MediaGrab does not know this page (its
   * list was cleared) or may no longer read it: asking again tells which.
   */
  private async report(items: RawItem[], gone: RawItem[] = []): Promise<void> {
    const message: DetectorMessageInput = {
      type: 'detector/report',
      pageUrl: location.href,
      pageTitle: document.title,
      frameUrl: location.href,
      isTop: this.isTop,
      items,
      gone,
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
    this.scanHead();
    this.processElements(elements, started);
    // For the playlists that were requested before.
    this.scheduleFlush();
  }

  /**
   * Reports the media that the head of the page names. Pages that change
   * without reloading often leave it as it was, or bring it up to date later:
   * what it said already when another page was shown is about that one.
   */
  private scanHead(): void {
    this.headChanged = false;
    const before = this.inHead;
    this.inHead = new Map();
    const loaded = performance.getEntriesByType('navigation')[0]?.name ?? location.href;
    const isOfFirst = this.startedLate && describesFirstPage(document, loaded, location.href);
    const items: RawItem[] = [];
    for (const { tag, found } of scanOpenGraph(document, this.base())) {
      const key = reportKey(found);
      const since = this.changedAt.get(tag) ?? null;
      found.inherited = (since ?? this.startedAtRoute) < this.routeStartedAt;
      const earlier = found.inherited ? before.get(key)?.page : undefined;
      const first = since == null && isOfFirst ? pageAddress(loaded) : undefined;
      const page = earlier ?? first ?? this.currentUrl;
      this.inHead.set(key, { found, page });
      if (page === this.currentUrl) items.push(found);
    }
    this.enqueue(items);
    const gone = [...before].filter(
      ([key, { page }]) => page === this.currentUrl && !this.inHead.has(key),
    );
    this.leave(gone.map(([, { found }]) => found));
  }

  /**
   * Scans an element. Notes what a media element plays, and what was there
   * before the current route began. `loadedAt` is when the element told that it
   * loads something.
   */
  private scan(
    element: Element,
    loadedAt: number | null = null,
    ads = new AdContainerCache(),
  ): RawItem[] {
    if (!this.firstScannedAt.has(element)) this.firstScannedAt.set(element, performance.now());
    const base = this.base();
    let since = this.changedAt.get(element) ?? null;
    let content: Content | null = null;
    if (isMediaElement(element)) {
      const key = elementKeyOf(element);
      this.mediaElements.set(key, element);
      const at = loadedAt ?? since;
      const playing = playingOf(element, base);
      const chosen = playing.chosen || this.hasGoneBack(key);
      content = this.playback.noteElement(key, { ...playing, chosen, at });
      if (isLeftOver(content)) this.lookAgain(element);
      since = content.startedAt;
      this.playback.noteLoaded(key, isLoaded(element), performance.now());
    }
    const items = scanElement(element, base, ads, content);
    if (content) {
      if (items.some(({ ad }) => ad)) this.inAds.add(element);
      else this.inAds.delete(element);
    }
    const inherited = (since ?? this.startedAtRoute) < this.routeStartedAt;
    for (const found of items) {
      found.inherited = inherited;
      if (found.element) found.play = this.playback.contentOf(found.element)?.play ?? null;
    }
    const before = this.inherited.get(element);
    const files = content && !this.isTop ? items.filter(({ player }) => !player) : [];
    const mayGo = inherited ? items : files;
    if (mayGo.length > 0) this.inherited.set(element, mayGo);
    else this.inherited.delete(element);
    if (before) {
      const now = new Set(items.map(reportKey));
      this.leave(before.filter((found) => !now.has(reportKey(found))));
    }
    return items;
  }

  /** Whether an element has played what was left in the page for so long that the page means it. */
  private hasGoneBack(element: string): boolean {
    const content = this.playback.contentOf(element);
    if (!content || !isLeftOver(content)) return false;
    return performance.now() - (content.startedAt ?? 0) >= GONE_BACK_MS;
  }

  /** Notices what has left the page. */
  private checkGone(at: number): void {
    for (const [key, element] of this.mediaElements) {
      if (element.isConnected) continue;
      this.mediaElements.delete(key);
      this.playback.noteGone(key, this.removedAt.get(element) ?? at);
      const player = this.players.get(`player:${key}`);
      const follows = this.inherited.get(element)?.some((found) => found.player);
      if (player && !follows) this.leave([player]);
      // A playlist may have gone with it.
      this.scheduleFlush();
    }
    this.removedAt.clear();
    for (const [element, items] of this.inherited) {
      if (element.isConnected) continue;
      this.inherited.delete(element);
      this.leave(items);
    }
  }

  /** What replaces a player asks for its stream long before the page has calmed down. */
  private noteRemoved(at: number): void {
    for (const element of this.mediaElements.values()) {
      if (element.isConnected || this.removedAt.has(element)) continue;
      this.removedAt.set(element, at);
    }
  }

  /**
   * Mutations and media events inside shadow roots do not reach the document,
   * so each shadow root found is observed on its own.
   */
  private watchShadowRoots(roots: ShadowRoot[]): void {
    const found = roots.filter((root) => !this.watchedShadowRoots.has(root));
    if (found.length === 0) return;
    this.listeningTo = this.listeningTo.filter((root) => root.deref());
    for (const root of found) {
      this.watchedShadowRoots.add(root);
      this.shadowRootCount += 1;
      this.observer?.observe(root, MUTATION_OPTIONS);
      this.listenForMediaEvents(root);
    }
  }

  /**
   * Scans elements in small pieces, so that the page stays responsive. The first
   * piece is due now and begins with the players: some pages take their players
   * apart soon after loading, and the browser's next idle moment can be later.
   */
  private processElements(found: Element[], started = performance.now()): void {
    const plays = (element: Element) => isMediaElement(element) || element.localName === 'track';
    const elements = [...found.filter(plays), ...found.filter((element) => !plays(element))];
    let index = 0;
    let busy = performance.now() - started;
    const step = () => {
      if (this.stopped) return;
      const sliceStart = performance.now();
      const sliceFrom = index;
      const items: RawItem[] = [];
      const ads = new AdContainerCache();
      while (index < elements.length && performance.now() - sliceStart < SLICE_BUDGET_MS) {
        const element = elements[index++];
        if (element?.isConnected) items.push(...this.scan(element, null, ads));
      }
      busy += performance.now() - sliceStart;
      this.noteFrames(elements.slice(sliceFrom, index));
      this.enqueue(items);
      if (index < elements.length) {
        schedule(step);
      } else {
        this.scanMs = busy;
        this.scannedElements = elements.length;
        if (this.queue.length === 0 && this.isTop) this.reportEmptyScan();
      }
    };
    step();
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
      const now = performance.now();
      let isNews = false;
      let hasLost = false;
      for (const { type, target, attributeName, addedNodes, removedNodes } of mutations) {
        const isName = attributeName != null && NAME_ATTRIBUTES.includes(attributeName);
        if (isName && !isPlayer(target as Element)) continue;
        isNews = true;
        if (type === 'attributes') {
          // It does not begin anew with another name.
          if (!isName) this.changedAt.set(target as Element, now);
          this.addPending(target as Element, null);
          this.headChanged ||= mayNameMedia(target);
        } else {
          for (const node of Array.from(addedNodes)) {
            if (node.nodeType !== Node.ELEMENT_NODE) continue;
            if (mayNameMedia(node)) this.changedAt.set(node as Element, now);
            this.addPending(node as Element, now);
          }
          this.headChanged ||= [...addedNodes, ...removedNodes].some(mayNameMedia);
          hasLost ||= removedNodes.length > 0;
        }
      }
      if (hasLost) this.noteRemoved(now);
      if (isNews) this.scheduleMutationScan();
    });
    this.observer.observe(document.documentElement, MUTATION_OPTIONS);
  }

  private addPending(element: Element, addedAt: number | null): void {
    if (this.pending.size >= MAX_PENDING_ELEMENTS) {
      this.overflowedAt ??= performance.now();
      return;
    }
    const name = element.localName;
    // <source>/<track> changes are reported through their media element.
    if ((name === 'source' || name === 'track') && element.parentElement) {
      this.addPending(element.parentElement, null);
    }
    this.pending.set(element, addedAt ?? this.pending.get(element) ?? null);
  }

  /** The media elements in what changed, each noted with the time it came to the page. */
  private pendingElements(): Set<Element> {
    const elements = new Set<Element>();
    const collect = (root: ParentNode, addedAt: (element: Element) => number | null) => {
      const found = collectMediaElements(root, this.getShadowRoot);
      this.watchShadowRoots(found.shadowRoots);
      for (const element of found.elements) {
        elements.add(element);
        const at = addedAt(element);
        if (at != null && at > (this.changedAt.get(element) ?? 0)) this.changedAt.set(element, at);
      }
    };
    for (const [root, addedAt] of this.pending) if (root.isConnected) collect(root, () => addedAt);
    const { overflowedAt } = this;
    if (overflowedAt != null) {
      const isOlder = (element: Element) =>
        (this.firstScannedAt.get(element) ?? Infinity) < overflowedAt;
      collect(document, (element) => (isOlder(element) ? null : overflowedAt));
    }
    return elements;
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
      this.checkGone(performance.now());
      if (this.headChanged) this.scanHead();
      const elements = this.pendingElements();
      this.pending.clear();
      this.overflowedAt = null;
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

  /**
   * Started in a page that has changed its route before: the browser may have
   * noticed when the one shown now began, and with it which requests are older.
   * Returns a function that ends the observation.
   */
  private observeSoftNavigations(): () => void {
    const type = 'soft-navigation';
    if (typeof PerformanceObserver !== 'function') return () => undefined;
    if (!PerformanceObserver.supportedEntryTypes?.includes(type)) return () => undefined;
    const observer = new PerformanceObserver((list) => {
      for (const { startTime } of list.getEntries()) {
        this.previousRouteStartedAt = this.routeStartedAt;
        this.routeStartedAt = startTime;
        this.startedAtRoute = startTime;
      }
    });
    observer.observe({ type, buffered: true });
    return () => observer.disconnect();
  }

  /** Requests for media files, as the browser recorded them. */
  private noteResources(entries: PerformanceEntryList): void {
    for (const entry of entries as PerformanceResourceTiming[]) {
      const { name: url, initiatorType, startTime, responseEnd } = entry;
      if (!RESOURCE_INITIATORS.has(initiatorType) || !RESOURCE_PATTERN.test(url)) continue;
      if (classifyScheme(url) !== 'http' || url.length > 8192) continue;
      if (PLAYLIST_PATTERN.test(url)) {
        const byBrowser = initiatorOf(initiatorType) === 'media';
        this.playback.noteRequest(url, startTime, byBrowser, responseEnd || startTime);
      } else if (this.requests.length < MAX_MINOR_ITEMS_PER_PAGE) {
        const found = item(url, 'resource', {
          initiator: initiatorOf(initiatorType),
          // Chromium 109+ and Firefox expose the status; cross-origin entries report 0.
          partial: (entry as { responseStatus?: number }).responseStatus === 206,
        });
        this.requests.push({ item: found, at: startTime });
      }
      this.scheduleFlush();
    }
  }

  private readonly onMediaEvent = (event: Event) => {
    const target = event.target as Element | null;
    if (!target || this.stopped) return;
    // The length of a stream may become known little by little.
    if (event.type === 'durationchange') this.lookAgain(target);
    else if (event.type === 'progress') {
      if (!isMediaElement(target)) return;
      this.playback.noteLoaded(elementKeyOf(target), isLoaded(target), event.timeStamp);
      // The advertisement before a video ends without a word: only what is around it changes.
      if (this.inAds.has(target)) this.enqueue(this.scan(target));
    } else if (isMediaElement(target) || target.localName === 'img') {
      const cameAt = event.type === 'loadedmetadata' ? this.cameAt(target) : null;
      this.enqueue(this.scan(target, cameAt ?? event.timeStamp));
    }
  };

  /**
   * When an element came to the page, if it was not looked at since. One that began to load before
   * does not tell of that any more, only that it goes on.
   */
  private cameAt(element: Element): number | null {
    for (const [root, addedAt] of this.pending) {
      if (addedAt != null && root.contains(element)) return addedAt;
    }
    return null;
  }

  /** Reads a media element again after a while, and ever more rarely as long as it plays the same. */
  private lookAgain(element: Element): void {
    const content = this.playback.contentOf(elementKeyOf(element));
    if (!content || this.lookTimers.has(content)) return;
    const looks = this.looks.get(content) ?? 0;
    this.looks.set(content, looks + 1);
    const timer = setTimeout(
      () => {
        this.lookTimers.delete(content);
        if (element.isConnected) this.enqueue(this.scan(element));
      },
      NEXT_LOOK_MS * 2 ** Math.min(looks, MAX_LOOK_DOUBLINGS),
    );
    this.lookTimers.set(content, timer);
  }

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
    this.listeningTo.push(new WeakRef(root));
  }

  private listen(): void {
    this.listenForMediaEvents(document);

    const onClick = (event: MouseEvent) => {
      if (event.isTrusted) this.clickedAt = event.timeStamp;
    };
    window.addEventListener('click', onClick, { capture: true, passive: true });
    this.cleanups.push(() => window.removeEventListener('click', onClick, { capture: true }));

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
      this.startOver();
      void this.hello(true).then((response) => this.continueAfterNavigation(response));
    };
    window.addEventListener('pageshow', onPageShow);
    this.cleanups.push(() => window.removeEventListener('pageshow', onPageShow));

    // Nobody is here any more to receive an answer, or to learn that there is none.
    const onPageHide = () => {
      const message: DetectorMessageInput = { type: 'detector/left' };
      void ext.runtime.sendMessage(message).catch(() => undefined);
    };
    window.addEventListener('pagehide', onPageHide);
    this.cleanups.push(() => window.removeEventListener('pagehide', onPageHide));
  }

  private enterRoute(url: string): void {
    const now = performance.now();
    this.checkGone(now);
    this.pendingElements();
    this.currentUrl = url;
    this.previousRouteStartedAt = this.routeStartedAt;
    // What appeared since the click that led here belongs to the new route already.
    const clicked = now - this.clickedAt <= MAX_LEAD_MS && this.clickedAt > this.routeStartedAt;
    this.routeStartedAt = clicked ? this.clickedAt : now;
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
    const url = pageAddress(location.href);
    if (url === this.currentUrl) return;
    this.enterRoute(url);
    if (!this.isTop) return;
    // Same-document navigation (single-page app), such as the next lesson of a
    // course: start a fresh page. A detector the user started keeps its manual
    // status, so the new route is scanned without reopening the popup.
    this.startOver();
    void this.hello(true).then((response) => this.continueAfterNavigation(response));
  }

  /** The list is empty again: everything on the page has to be reported anew. */
  private startOver(): void {
    this.sent.clear();
    this.queue = [];
    this.gone = [];
    this.inherited.clear();
    this.inheritedPlaylists.clear();
    this.unwanted.clear();
  }

  private continueAfterNavigation(response: Partial<DetectorAnswer> | undefined): void {
    if (this.stopped) return;
    if (!response?.active) {
      // The new address is excluded or no longer allowed.
      this.stop();
      return;
    }
    this.fullScan();
  }
}

/** The time of the day for a time since the page began. The computer may have slept in between. */
function epochOf(time: number): number {
  return Math.max(0, Math.round(Date.now() - performance.now() + time));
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
