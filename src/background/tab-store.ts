import { MAX_PIXEL_SIZE } from '../core/limits';
import { associate, contentOf, playlistsOf } from '../core/media/association';
import { canonicalKey, playlistKey, playlistKeys, playlistPath } from '../core/media/canonical';
import { embedKey, playerKey, unsupported, type ClassifiedMedia } from '../core/media/classify';
import {
  absorbRecord,
  askedAt,
  createRecord,
  joinEmbed,
  mergeRecord,
  recordId,
} from '../core/media/records';
import {
  PLAYED_SOURCES,
  type MediaCategory,
  type MediaRecord,
  type PageMeta,
} from '../core/media/types';
import type { ScanStats } from '../core/messages';

/**
 * Per-tab media state.
 *
 * Each tab owns its own records, so media never mixes across tabs. A tab's
 * records belong to one page: when the top-level document changes (or a
 * single-page app changes route) the records are cleared. State is written
 * to `storage.session` (memory only, never to disk) so it survives Manifest V3
 * service worker restarts, and it is bounded in size.
 */

export interface Persistence {
  getAll(): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
}

/** In-memory persistence, used in unit tests and as a fallback. */
export class MemoryPersistence implements Persistence {
  private readonly data = new Map<string, unknown>();

  getAll(): Promise<Record<string, unknown>> {
    return Promise.resolve(Object.fromEntries(this.data));
  }

  set(items: Record<string, unknown>): Promise<void> {
    for (const [key, value] of Object.entries(items)) this.data.set(key, structuredClone(value));
    return Promise.resolve();
  }

  remove(keys: string[]): Promise<void> {
    for (const key of keys) this.data.delete(key);
    return Promise.resolve();
  }
}

export interface TabState {
  tabId: number;
  documentId: string | null;
  pageKey: string;
  pageUrl: string;
  pageTitle: string;
  meta: PageMeta | null;
  records: Record<string, MediaRecord>;
  segmentCount: number;
  scanned: boolean;
  incognito: boolean;
  updatedAt: number;
  routeCounter: number;
  stats: ScanStats | null;
  /**
   * Media of the previous single-page-app route (canonical key -> expiry). Late network
   * responses for it are ignored briefly so it does not reappear on the new route.
   */
  previousRouteKeys?: Record<string, number>;
  /**
   * Media playlists named by an analysed master playlist (playlist key -> the
   * master's key). They are parts of that stream, so they are not listed again.
   */
  streamParts?: Record<string, string>;
  /** Names of numbered files that are pieces of a stream (see `foldPieces`). */
  pieces?: string[];
  /** Players in frames (key) that are listed as the embedded player around them (record id). */
  embedded?: Record<string, string>;
  /** Files that servers sent requests on to (canonical key -> key of the address asked for). */
  redirects?: Record<string, string>;
  /** Documents of the page (by document id) whose detector was accepted: only they may report. */
  detectors: Record<string, DetectorDocument>;
  /** Detection facts for diagnostics (optional: state saved by older versions lacks it). */
  diagnostics?: StoredDiagnostics;
}

export interface DetectorDocument {
  origin: string;
  /** Watched because the user allowed the site, rather than for one scan they asked for. */
  automatic: boolean;
  /** The route of the page on which it was accepted. */
  route?: number;
}

export interface StoredDiagnostics {
  /** Origins of frames embedded in the page, as its detector reported them. */
  frameOrigins: string[];
  rejected: Record<string, number>;
  lastScanAt: number | null;
  resourceBufferFull: boolean;
  startedLate: boolean;
}

const MAX_FRAME_ORIGINS = 50;
const MAX_REDIRECTS = 100;
const MAX_PIECE_NAMES = 100;
/** Formats in which players fetch a stream piece by piece. */
const PIECE_FORMATS = new Set(['mp4', 'm4v', 'm4a', 'webm', 'weba', 'aac', 'ac3', 'ec3']);
/** This many files that differ only in their numbers are pieces, not videos. */
const MIN_PIECES = 3;
/** Files this small hold the header of a stream, but no picture or sound. */
const MAX_HEADER_BYTES = 4096;
const MAX_DETECTOR_DOCUMENTS = 200;

export function emptyDiagnostics(): StoredDiagnostics {
  return {
    frameOrigins: [],
    rejected: {},
    lastScanAt: null,
    resourceBufferFull: false,
    startedLate: false,
  };
}

function noteRejected(tab: TabState, reason: string): void {
  const diagnostics = (tab.diagnostics ??= emptyDiagnostics());
  diagnostics.rejected[reason] = (diagnostics.rejected[reason] ?? 0) + 1;
}

/** An image that shows nothing, such as those that count visits. */
function isTrackingPixel(item: ClassifiedMedia): boolean {
  return (
    item.category === 'image' &&
    item.width != null &&
    item.height != null &&
    Math.max(item.width, item.height) <= MAX_PIXEL_SIZE
  );
}

/** Looks a playlist up in keys such as those of `streamParts`. */
function lookUp<T>(keys: Record<string, T> | undefined, playlistUrl: string): T | undefined {
  if (!keys) return undefined;
  const path = playlistPath(playlistUrl);
  return keys[playlistKey(playlistUrl)] ?? (path == null ? undefined : keys[path]);
}

function isStreamPart(tab: TabState, playlistUrl: string): boolean {
  return lookUp(tab.streamParts, playlistUrl) != null;
}

/** A late answer for what the route before showed, which should not reappear on this one. */
function isOfPreviousRoute(tab: TabState, item: ClassifiedMedia, now: number): boolean {
  const known = tab.previousRouteKeys;
  const until = known?.[item.key] ?? (item.stream ? lookUp(known, item.url) : undefined);
  return until != null && until > now;
}

/** Whether both records name the same video of the same site. */
function isSameVideo(a: MediaRecord, b: MediaRecord): boolean {
  const video = a.player?.videoId;
  return video != null && a.provider === b.provider && video === b.player?.videoId;
}

/** A file that a media element plays, rather than an advertisement or a file only requested. */
function isPlayedFile(record: MediaRecord): boolean {
  return (
    !record.player &&
    !record.likelyAd &&
    record.capability === 'direct' &&
    (record.category === 'video' || record.category === 'audio') &&
    record.domSources.some((source) => PLAYED_SOURCES.has(source))
  );
}

export interface PageStart {
  documentId: string | null;
  pageUrl: string;
  pageTitle: string;
  incognito: boolean;
}

export interface TabStoreOptions {
  maxRecordsPerTab: number;
  maxTabs: number;
  now: () => number;
  flushDelayMs: number;
}

const KEY_PREFIX = 'tab:';
const SEGMENTED_KEY_PREFIX = 'segmented:';
const ROUTE_CHANGE_GRACE_MS = 5000;
const EVICTION_ORDER: MediaCategory[] = ['image', 'subtitle', 'audio', 'video', 'stream'];

export class TabStore {
  private readonly tabs = new Map<number, TabState>();
  private readonly dirty = new Set<number>();
  private readonly removed = new Set<number>();
  private readonly listeners = new Set<(tabId: number) => void>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private navigationCounter = 0;

  constructor(
    private readonly persistence: Persistence,
    private readonly options: TabStoreOptions,
  ) {}

  /** Restores persisted state. Tabs not in `existingTabIds` (when given) are discarded. */
  async load(existingTabIds?: Set<number>): Promise<void> {
    const stored = await this.persistence.getAll();
    const stale: string[] = [];
    for (const [key, value] of Object.entries(stored)) {
      if (!key.startsWith(KEY_PREFIX)) continue;
      const state = value as Partial<TabState> | null;
      const valid =
        state != null &&
        typeof state.tabId === 'number' &&
        typeof state.pageKey === 'string' &&
        typeof state.records === 'object' &&
        state.records != null;
      if (!valid || (existingTabIds && !existingTabIds.has(state.tabId as number))) {
        stale.push(key);
        continue;
      }
      if (!this.tabs.has(state.tabId as number)) {
        this.tabs.set(state.tabId as number, {
          ...(state as TabState),
          detectors: state.detectors ?? {},
        });
      }
    }
    if (stale.length > 0) await this.persistence.remove(stale);
  }

  subscribe(listener: (tabId: number) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get(tabId: number): TabState | undefined {
    return this.tabs.get(tabId);
  }

  tabIds(): number[] {
    return [...this.tabs.keys()];
  }

  records(tabId: number): MediaRecord[] {
    const tab = this.tabs.get(tabId);
    return tab ? Object.values(tab.records) : [];
  }

  find(tabId: number, mediaId: string): MediaRecord | null {
    return this.tabs.get(tabId)?.records[mediaId] ?? null;
  }

  allRecords(): MediaRecord[] {
    return [...this.tabs.values()].flatMap((tab) => Object.values(tab.records));
  }

  /**
   * Starts (or confirms) the page shown in a tab. A different document id
   * starts a new page and clears its records; `force` does the same for
   * same-document route changes in single-page apps.
   *
   * The frames of an allowed player may have reported before the page around
   * them was known. When one of those frames is among the `liveDocuments` of
   * the tab, this is the page they reported for: its records are kept.
   */
  startPage(
    tabId: number,
    page: PageStart,
    options: { force?: boolean; liveDocuments?: readonly string[] } = {},
  ): TabState {
    const existing = this.tabs.get(tabId);
    if (
      existing?.documentId === null &&
      options.liveDocuments?.some((id) => existing.detectors[id] != null)
    ) {
      existing.documentId = page.documentId;
      for (const [id, record] of Object.entries(existing.records)) {
        existing.records[id] = { ...record, pageUrl: page.pageUrl, pageTitle: page.pageTitle };
      }
    }
    const sameDocument =
      existing != null && page.documentId != null && existing.documentId === page.documentId;
    if (existing && sameDocument && !options.force) {
      existing.pageUrl = page.pageUrl;
      this.retitle(existing, page.pageTitle);
      existing.updatedAt = this.options.now();
      this.changed(tabId);
      return existing;
    }
    const routeCounter = sameDocument && existing ? existing.routeCounter + 1 : 0;
    const baseKey = page.documentId ?? `nav-${++this.navigationCounter}-${this.options.now()}`;
    const state: TabState = {
      tabId,
      documentId: page.documentId,
      pageKey: routeCounter > 0 ? `${baseKey}#${routeCounter}` : baseKey,
      pageUrl: page.pageUrl,
      pageTitle: page.pageTitle,
      meta: existing && sameDocument ? existing.meta : null,
      records: {},
      segmentCount: 0,
      scanned: false,
      incognito: page.incognito,
      updatedAt: this.options.now(),
      routeCounter,
      stats: null,
      // A route change keeps the document and its frames, and their detectors.
      detectors: existing && sameDocument ? existing.detectors : {},
      diagnostics: emptyDiagnostics(),
      previousRouteKeys: existing && sameDocument ? this.keysOfRoute(existing) : {},
    };
    this.tabs.set(tabId, state);
    this.evictTabs(tabId);
    this.changed(tabId);
    return state;
  }

  /** What a route showed, with the time until which late answers for it are ignored. */
  private keysOfRoute(tab: TabState): Record<string, number> {
    const now = this.options.now();
    const keys = [
      ...Object.values(tab.records).map((record) => record.key),
      ...Object.keys(tab.streamParts ?? {}),
    ];
    const recent = Object.entries(tab.previousRouteKeys ?? {}).filter(([, until]) => until > now);
    return Object.fromEntries([
      ...recent,
      ...keys.map((key) => [key, now + ROUTE_CHANGE_GRACE_MS] as const),
    ]);
  }

  updatePage(
    tabId: number,
    update: {
      pageTitle?: string;
      meta?: PageMeta | null;
      scanned?: boolean;
      stats?: ScanStats | null;
    },
  ): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    if (update.pageTitle) this.retitle(tab, update.pageTitle);
    if (update.meta !== undefined) tab.meta = update.meta;
    if (update.scanned) tab.scanned = true;
    if (update.stats) tab.stats = update.stats;
    tab.updatedAt = this.options.now();
    this.changed(tabId);
  }

  /** Pages may set their title after their address: what was found belongs to the new one. */
  private retitle(tab: TabState, pageTitle: string): void {
    if (!pageTitle || pageTitle === tab.pageTitle) return;
    tab.pageTitle = pageTitle;
    for (const [id, record] of Object.entries(tab.records)) {
      tab.records[id] = { ...record, pageTitle };
    }
  }

  /**
   * Adds classified media and streaming-segment observations to a tab.
   * `fromNetwork` marks observations that come only from network requests;
   * `requestedUrl` is the address a page asked for when the server sent the
   * request on to another one.
   */
  ingest(
    tabId: number,
    items: ClassifiedMedia[],
    segments: number,
    options: { fromNetwork?: boolean; requestedUrl?: string | null } = {},
  ): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const now = this.options.now();
    for (const item of items) {
      if (options.fromNetwork && isOfPreviousRoute(tab, item, now)) continue;
      if (item.category === 'stream' && isStreamPart(tab, item.url)) {
        noteRejected(tab, 'stream-part');
        continue;
      }
      if (isTrackingPixel(item)) {
        // Its size is known only now if it was still loading when the page was read.
        delete tab.records[recordId(tabId, item.key)];
        noteRejected(tab, 'tracking-pixel');
        continue;
      }
      if (!item.player && item.elementKey && item.domSource && PLAYED_SOURCES.has(item.domSource)) {
        // The element now has a media file of its own: it is no longer just a player.
        const player = playerKey(item.frameUrl, item.elementKey);
        delete tab.records[recordId(tabId, player)];
        delete tab.embedded?.[player];
      }
      if (options.requestedUrl) {
        const keyOf = item.category === 'stream' ? playlistKey : canonicalKey;
        this.noteRedirect(tab, keyOf(options.requestedUrl), item.key);
      }
      const id = recordId(tabId, item.key);
      const existing = tab.records[id];
      tab.records[id] = existing
        ? mergeRecord(existing, item, now)
        : createRecord(item, {
            tabId,
            pageKey: tab.pageKey,
            pageUrl: tab.pageUrl,
            pageTitle: tab.pageTitle,
            now,
          });
    }
    tab.segmentCount += segments;
    this.joinRedirected(tab);
    this.joinEmbeds(tab);
    this.foldPieces(tab);
    this.associate(tab);
    this.updateSegmentedPlayback(tab, now);
    this.linkThumbnails(tab);
    this.evictRecords(tab);
    tab.updatedAt = now;
    this.changed(tabId);
  }

  /**
   * Something is no longer on the page. Players are forgotten, as they cannot
   * be used any more, and so is what the page still showed from the route
   * before. Media that was found on the current route stays.
   */
  leave(tabId: number, items: ClassifiedMedia[]): void {
    const tab = this.tabs.get(tabId);
    if (!tab || items.length === 0) return;
    const frames = new Set<string>();
    for (const item of items) {
      if (item.player?.kind === 'embed') frames.add(item.key);
      const record = tab.records[recordId(tabId, item.key)];
      if (record?.inherited || record?.player?.kind === 'element') delete tab.records[record.id];
    }
    // What a frame showed goes with it.
    this.removeRecords(
      tabId,
      ({ frameUrl, inherited }) =>
        inherited === true && frameUrl != null && frames.has(embedKey(frameUrl)),
    );
    this.associate(tab);
    this.updateSegmentedPlayback(tab, this.options.now());
    this.changed(tabId);
  }

  /** The documents of a tab whose detector was accepted, by document id. */
  detectors(tabId: number): Readonly<Record<string, DetectorDocument>> {
    return this.tabs.get(tabId)?.detectors ?? {};
  }

  /** Lets a document report. The oldest frames make room; if still there, they are asked again. */
  acceptDetector(tabId: number, documentId: string, detector: DetectorDocument): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    tab.detectors[documentId] = { ...detector, route: tab.routeCounter };
    const documents = Object.keys(tab.detectors);
    for (const id of documents.filter(
      (known) => known !== tab.documentId && known !== documentId,
    )) {
      if (Object.keys(tab.detectors).length <= MAX_DETECTOR_DOCUMENTS) break;
      delete tab.detectors[id];
    }
    this.changed(tabId);
  }

  /** Accepts nothing more from these documents. */
  dropDetectors(tabId: number, documentIds: readonly string[]): void {
    const tab = this.tabs.get(tabId);
    if (!tab || documentIds.length === 0) return;
    for (const id of documentIds) delete tab.detectors[id];
    this.changed(tabId);
  }

  /** Forgets the records of a tab that match. */
  removeRecords(tabId: number, matches: (record: MediaRecord) => boolean): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const removed = Object.values(tab.records).filter(matches);
    if (removed.length === 0) return;
    for (const record of removed) delete tab.records[record.id];
    this.changed(tabId);
  }

  /** Records detection facts for the diagnostics panel. */
  noteDiagnostics(
    tabId: number,
    facts: {
      frameOrigins?: string[];
      rejected?: Record<string, number>;
      scanned?: { resourceBufferFull: boolean; startedLate: boolean } | null;
    },
  ): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const diagnostics = (tab.diagnostics ??= emptyDiagnostics());
    for (const origin of facts.frameOrigins ?? []) {
      if (diagnostics.frameOrigins.length >= MAX_FRAME_ORIGINS) break;
      if (!diagnostics.frameOrigins.includes(origin)) diagnostics.frameOrigins.push(origin);
    }
    for (const [reason, count] of Object.entries(facts.rejected ?? {})) {
      diagnostics.rejected[reason] = (diagnostics.rejected[reason] ?? 0) + count;
    }
    if (facts.scanned) {
      diagnostics.lastScanAt = this.options.now();
      diagnostics.resourceBufferFull ||= facts.scanned.resourceBufferFull;
      diagnostics.startedLate ||= facts.scanned.startedLate;
    }
    this.changed(tabId);
  }

  setHidden(tabId: number, ids: string[], hidden: boolean): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    for (const id of ids) {
      const record = tab.records[id];
      if (record) tab.records[id] = { ...record, hidden };
    }
    this.changed(tabId);
  }

  updateRecord(
    tabId: number,
    id: string,
    update: (record: MediaRecord) => MediaRecord,
  ): MediaRecord | null {
    const tab = this.tabs.get(tabId);
    const record = tab?.records[id];
    if (!tab || !record) return null;
    const next = update(record);
    tab.records[id] = next;
    if (next.stream?.analysis && next.stream.analysis !== record.stream?.analysis) {
      this.foldStreamParts(tab, next);
      this.associate(tab);
    }
    this.changed(tabId);
    return tab.records[id] ?? next;
  }

  /** Ties streams to their players, which give them their names, and qualities to their streams. */
  private associate(tab: TabState): void {
    for (const [id, record] of associate(Object.values(tab.records))) tab.records[id] = record;
  }

  /**
   * When MediaGrab can read the frame of an embedded player, both the page
   * around it and the frame itself report the player: it is listed once. A
   * frame that plays a file shows that file instead of the player, under the
   * title the page gives the player when the file has none.
   */
  private joinEmbeds(tab: TabState): void {
    const records = Object.values(tab.records);
    const embeds = records.filter((record) => record.player?.kind === 'embed');
    if (embeds.length === 0) return;
    const framed = records
      .filter((record) => record.player?.kind === 'element' || isPlayedFile(record))
      .flatMap((record) =>
        record.frameUrl ? [{ record, frameKey: embedKey(record.frameUrl) }] : [],
      );
    const embedded = (tab.embedded ??= {});
    for (const embed of embeds) {
      let joined = embed;
      const files: MediaRecord[] = [];
      for (const { record, frameKey } of framed) {
        // Players may change the address of their frame. The video is still the same.
        if (frameKey !== embed.key && !isSameVideo(embed, record)) continue;
        if (!record.player) {
          files.push(record);
          continue;
        }
        joined = joinEmbed(joined, record);
        embedded[record.key] = embed.id;
        delete tab.records[record.id];
        this.relink(tab, record, joined);
      }
      tab.records[embed.id] = joined;
      const official = embed.unsupported?.code === 'official-download';
      if (files.length === 0 || official || Object.values(embedded).includes(embed.id)) continue;
      delete tab.records[embed.id];
      if (!joined.player?.titleFromPage) continue;
      for (const file of files) {
        tab.records[file.id] = { ...file, title: file.title ?? joined.title };
      }
    }
    for (const [key, id] of Object.entries(embedded)) if (!tab.records[id]) delete embedded[key];
  }

  /** The streams of a player that is now listed as another one are shown by that. */
  private relink(tab: TabState, from: MediaRecord, to: MediaRecord): void {
    for (const [id, stream] of Object.entries(tab.records)) {
      const link = stream.shownBy;
      if (!link?.players.includes(from.id)) continue;
      const players = link.players.map((player) => (player === from.id ? to.id : player));
      const content = link.content === contentOf(from) ? contentOf(to) : link.content;
      tab.records[id] = {
        ...stream,
        shownBy: { ...link, players: [...new Set(players)], content },
      };
    }
  }

  /** Remembers where a request led. The oldest make room. */
  private noteRedirect(tab: TabState, requestedKey: string, finalKey: string): void {
    if (requestedKey === finalKey) return;
    const redirects = (tab.redirects ??= {});
    delete redirects[finalKey];
    redirects[finalKey] = requestedKey;
    for (const oldest of Object.keys(redirects).slice(0, -MAX_REDIRECTS)) delete redirects[oldest];
  }

  /** A file the page names by one address and the server sent from another is listed once. */
  private joinRedirected(tab: TabState): void {
    for (const [finalKey, requestedKey] of Object.entries(tab.redirects ?? {})) {
      const final = tab.records[recordId(tab.tabId, finalKey)];
      const requested = tab.records[recordId(tab.tabId, requestedKey)];
      if (!final || !requested) continue;
      tab.records[requested.id] = absorbRecord(requested, final);
      delete tab.records[final.id];
    }
  }

  /**
   * Some streams come as numbered files with the names and types of whole
   * videos. These play only when joined: where a script fetches them for a
   * player, or the browser for a stream it plays itself, they are counted, not
   * listed. A file that the page itself shows, and a single file, may be
   * anything else and stays.
   */
  private foldPieces(tab: TabState): void {
    const records = Object.values(tab.records);
    const byScript =
      records.some((record) => record.stream) && records.some((r) => r.player?.mediaSource);
    const byBrowser = records.some(
      (r) => r.stream && r.domSources.some((s) => PLAYED_SOURCES.has(s)),
    );
    if (!byScript && !byBrowser) return;
    const byName = new Map<string, MediaRecord[]>();
    for (const record of records) {
      if (record.methods.includes('dom') || !PIECE_FORMATS.has(record.container ?? '')) continue;
      if (!(record.scripted ? byScript : byBrowser)) continue;
      const name = record.url.replace(/[?#].*$/, '').replace(/\d+/g, '0');
      byName.set(name, [...(byName.get(name) ?? []), record]);
    }
    const known = (tab.pieces ??= []);
    for (const [name, files] of byName) {
      const header = files.some((file) => file.size != null && file.size <= MAX_HEADER_BYTES);
      if ((header || files.length >= MIN_PIECES) && !known.includes(name)) known.push(name);
      if (!known.includes(name)) continue;
      for (const file of files) delete tab.records[file.id];
      tab.segmentCount += files.length;
    }
    known.splice(0, known.length - MAX_PIECE_NAMES);
  }

  /**
   * A master playlist names its renditions' media playlists, which players
   * fetch as well. Once the master is analysed those playlists are parts of
   * its stream, not streams of their own: they are removed, and later
   * sightings are dropped. A page may also load the master itself again, for
   * example with a new token: then only the later one is kept.
   */
  private foldStreamParts(tab: TabState, master: MediaRecord): void {
    const playlists = playlistKeys(playlistsOf(master));
    const parts = (tab.streamParts ??= {});
    const own = [playlistKey(master.url), playlistPath(master.url)];
    for (const key of playlists) if (!own.includes(key)) parts[key] = master.key;
    const names = (record: MediaRecord) => playlistKeys(playlistsOf(record)).sort().join('\n');
    for (const record of Object.values(tab.records)) {
      if (record.category !== 'stream' || record.id === master.id) continue;
      if (isStreamPart(tab, record.url)) {
        delete tab.records[record.id];
        noteRejected(tab, 'stream-part');
      } else if (playlists.length > 0 && names(record) === names(master)) {
        const [earlier, later] =
          askedAt(record) > askedAt(master) ? [master, record] : [record, master];
        delete tab.records[earlier.id];
        const known = later.title == null ? earlier : later;
        tab.records[later.id] = {
          ...later,
          title: known.title,
          shownBy: known.shownBy,
          playback: later.playback ?? earlier.playback,
          inherited: later.inherited === true && earlier.inherited === true,
        };
        noteRejected(tab, 'stream-part');
      }
    }
  }

  removeTab(tabId: number): void {
    if (!this.tabs.delete(tabId)) return;
    this.dirty.delete(tabId);
    this.removed.add(tabId);
    this.scheduleFlush();
    this.notify(tabId);
  }

  clearAll(): void {
    for (const tabId of this.tabs.keys()) this.removed.add(tabId);
    this.tabs.clear();
    this.dirty.clear();
    this.scheduleFlush();
    for (const tabId of this.removed) this.notify(tabId);
  }

  /** Forgets records not seen for `maxAgeMs`. */
  prune(maxAgeMs: number): void {
    const cutoff = this.options.now() - maxAgeMs;
    for (const tab of this.tabs.values()) {
      let changed = false;
      for (const [id, record] of Object.entries(tab.records)) {
        if (record.lastSeenAt < cutoff) {
          delete tab.records[id];
          changed = true;
        }
      }
      if (changed) this.changed(tab.tabId);
    }
  }

  async flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const removedKeys = [...this.removed].map((tabId) => `${KEY_PREFIX}${tabId}`);
    const items: Record<string, unknown> = {};
    for (const tabId of this.dirty) {
      const tab = this.tabs.get(tabId);
      if (tab) items[`${KEY_PREFIX}${tabId}`] = tab;
    }
    this.removed.clear();
    this.dirty.clear();
    if (removedKeys.length > 0) await this.persistence.remove(removedKeys);
    if (Object.keys(items).length > 0) await this.persistence.set(items);
  }

  private changed(tabId: number): void {
    this.dirty.add(tabId);
    this.removed.delete(tabId);
    this.scheduleFlush();
    this.notify(tabId);
  }

  private notify(tabId: number): void {
    for (const listener of this.listeners) listener(tabId);
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush().catch((error: unknown) =>
        console.warn('MediaGrab: could not persist tab state', error),
      );
    }, this.options.flushDelayMs);
  }

  private updateSegmentedPlayback(tab: TabState, now: number): void {
    const syntheticKey = `${SEGMENTED_KEY_PREFIX}${tab.pageKey}`;
    const syntheticId = recordId(tab.tabId, syntheticKey);
    const hasStream = Object.values(tab.records).some(
      (record) => record.category === 'stream' && !record.key.startsWith(SEGMENTED_KEY_PREFIX),
    );
    if (hasStream || tab.segmentCount === 0) {
      delete tab.records[syntheticId];
      return;
    }
    if (tab.records[syntheticId]) {
      tab.records[syntheticId] = { ...tab.records[syntheticId], lastSeenAt: now };
      return;
    }
    tab.records[syntheticId] = createRecord(
      {
        kind: 'media',
        key: syntheticKey,
        url: tab.pageUrl,
        method: 'network',
        domSource: null,
        category: 'stream',
        mime: null,
        container: null,
        codecs: null,
        width: null,
        height: null,
        duration: null,
        size: null,
        capability: 'none',
        unsupported: unsupported('segmented-playback'),
        thumbnailUrl: null,
        title: 'Segmented playback',
        filename: 'Segmented stream',
        variants: [],
        likelyAd: false,
        thumbnailOf: null,
        subtitle: null,
        stream: null,
        live: null,
        frameUrl: null,
        confidence: 0,
        provider: null,
        player: null,
        elementKey: null,
        playback: null,
        documentId: null,
        requestedAt: null,
        preview: null,
        inherited: null,
        scripted: false,
      },
      {
        tabId: tab.tabId,
        pageKey: tab.pageKey,
        pageUrl: tab.pageUrl,
        pageTitle: tab.pageTitle,
        now,
      },
    );
  }

  private linkThumbnails(tab: TabState): void {
    for (const record of Object.values(tab.records)) {
      if (!record.thumbnailOf) continue;
      const target = tab.records[recordId(tab.tabId, canonicalKey(record.thumbnailOf))];
      if (target && !target.thumbnailUrl) {
        tab.records[target.id] = { ...target, thumbnailUrl: record.url };
      }
    }
  }

  private evictRecords(tab: TabState): void {
    const records = Object.values(tab.records);
    const excess = records.length - this.options.maxRecordsPerTab;
    if (excess <= 0) return;
    const victims = records
      .sort(
        (a, b) =>
          Number(b.partOf != null) - Number(a.partOf != null) ||
          Number(b.likelyAd) - Number(a.likelyAd) ||
          EVICTION_ORDER.indexOf(a.category) - EVICTION_ORDER.indexOf(b.category) ||
          a.lastSeenAt - b.lastSeenAt,
      )
      .slice(0, excess);
    for (const victim of victims) delete tab.records[victim.id];
  }

  private evictTabs(keepTabId: number): void {
    while (this.tabs.size > this.options.maxTabs) {
      let oldest: TabState | null = null;
      for (const tab of this.tabs.values()) {
        if (tab.tabId === keepTabId) continue;
        if (!oldest || tab.updatedAt < oldest.updatedAt) oldest = tab;
      }
      if (!oldest) return;
      this.removeTab(oldest.tabId);
    }
  }
}
