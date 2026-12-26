import type { GrabNote } from '../core/api';
import { MAX_PIXEL_SIZE } from '../core/limits';
import { worthKeeping } from '../core/media/assets';
import { associate, playlistsOf } from '../core/media/association';
import {
  canonicalKey,
  freshestUrl,
  playlistKey,
  playlistKeys,
  playlistNames,
} from '../core/media/canonical';
import { embedKey, playerKey, unsupported, type ClassifiedMedia } from '../core/media/classify';
import {
  absorbRecord,
  askedAt,
  contentOf,
  createRecord,
  joinEmbed,
  mergeRecord,
  pageKeyOf,
  recordId,
  withoutFrame,
} from '../core/media/records';
import {
  LOADED_SOURCES,
  type MediaCategory,
  type MediaRecord,
  type PageMeta,
  type RejectionReason,
  type Rejections,
  type StreamAnalysis,
} from '../core/media/types';
import type { ScanStats } from '../core/messages';
import { pageAddress } from '../core/security/url';
import { applyStreamAnalysis } from '../core/streaming/apply';

/**
 * Per-tab media state.
 *
 * Each tab owns its own records, so media never mixes across tabs. A tab's
 * records belong to one page: when the top-level document changes (or a
 * single-page app changes route) they are cleared, and what could be saved of
 * them is kept apart, as media of an earlier page. State is written to
 * `storage.session` (memory only, never to disk) so it survives Manifest V3
 * service worker restarts, and it is bounded in size: the browser refuses to
 * store more than a fixed amount for an extension. State is written as text,
 * which takes about a third of the room of objects, and a tenth of the time.
 */

export interface Persistence {
  getAll(): Promise<Record<string, unknown>>;
  set(items: Record<string, string>): Promise<void>;
  remove(keys: string[]): Promise<void>;
}

/** In-memory persistence, used in unit tests and as a fallback. */
export class MemoryPersistence implements Persistence {
  private readonly data = new Map<string, unknown>();

  getAll(): Promise<Record<string, unknown>> {
    return Promise.resolve(Object.fromEntries(this.data));
  }

  set(items: Record<string, string>): Promise<void> {
    for (const [key, value] of Object.entries(items)) this.data.set(key, value);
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
  /** Pages that the tab showed before, the latest last. */
  earlier?: EarlierPage[];
  /** What this page had shown when it was open before (ids of records). */
  own?: string[];
  /** The page was left, and nothing is known yet about the one that the tab shows now. */
  left?: boolean;
  segmentCount: number;
  /** Until then, segments may be those of a player that has gone, so they are not counted. */
  segmentsFrom?: number;
  scanned: boolean;
  incognito: boolean;
  updatedAt: number;
  routeCounter: number;
  /** When this route began: with the click that led to it, if the page knows of one. */
  routeStartedAt?: number;
  /** When the page was opened, or changed its address last without being loaded anew. */
  routeChangedAt?: number;
  stats: ScanStats | null;
  /**
   * Media of the previous single-page-app route (canonical key -> expiry). Late network
   * responses for it are ignored briefly so it does not reappear on the new route.
   */
  previousRouteKeys?: Record<string, number>;
  /** Streams of earlier routes (keys) that no player on the page can be showing. */
  outlived?: string[];
  /**
   * Media playlists named by an analysed master playlist (playlist key -> the
   * master's key). They are parts of that stream, so they are not listed again.
   */
  streamParts?: Record<string, string>;
  /** Names of files that are pieces of a stream, without their numbers (see `foldPieces`). */
  pieces?: string[];
  /** How the addresses of files begin that belong to a quality of a stream (see `placesOf`). */
  piecePlaces?: string[];
  /** Players in frames (key) that are listed as the embedded player around them (record id). */
  embedded?: Record<string, string>;
  /** Files that servers sent requests on to (canonical key -> key of the address asked for). */
  redirects?: Record<string, string>;
  /** Documents of the page (by document id) whose detector was accepted: only they may report. */
  detectors: Record<string, DetectorDocument>;
  /** Detection facts for diagnostics (optional: state saved by older versions lacks it). */
  diagnostics?: StoredDiagnostics;
  /** Belongs to this page, and is gone once the user has seen it. */
  note?: GrabNote | null;
}

/** What can still be saved of a page that a tab no longer shows. */
export interface EarlierPage {
  pageUrl: string;
  meta: PageMeta | null;
  records: MediaRecord[];
}

/** Media of one page of a tab: the one it shows, or an earlier one. */
export interface PageMedia extends EarlierPage {
  earlier: boolean;
}

export interface DetectorDocument {
  origin: string;
  /** Watched because the user allowed the site, rather than for one scan they asked for. */
  automatic: boolean;
  /** The route of the page on which it was accepted first. */
  since?: number;
  /** The last one of which it was told. */
  route?: number;
}

export interface StoredDiagnostics {
  /** Origins of frames embedded in the page, as its detector reported them. */
  frameOrigins: string[];
  rejected: Rejections;
  lastScanAt: number | null;
  resourceBufferFull: boolean;
  startedLate: boolean;
}

const MAX_FRAME_ORIGINS = 50;
const MAX_REDIRECTS = 100;
const MAX_PIECE_NAMES = 100;
const MAX_PIECE_PLACES = 200;
const MAX_OUTLIVED = 100;
/** Formats in which players fetch a stream piece by piece. */
const PIECE_FORMATS = new Set(['mp4', 'm4v', 'm4a', 'webm', 'weba', 'aac', 'ac3', 'ec3']);
/** This many files that differ only in their numbers are pieces, not videos. */
const MIN_PIECES = 3;
/** Files this small hold the header of a stream, but no picture or sound. */
const MAX_HEADER_BYTES = 4096;
const MAX_DETECTOR_DOCUMENTS = 200;
/** Files that are written into the page are all in their addresses. This much is kept for a tab. */
const MAX_ADDRESSES_LENGTH = 2 * 1024 * 1024;

export function emptyDiagnostics(): StoredDiagnostics {
  return {
    frameOrigins: [],
    rejected: {},
    lastScanAt: null,
    resourceBufferFull: false,
    startedLate: false,
  };
}

function noteRejected(tab: TabState, reason: RejectionReason, times = 1): void {
  const { rejected } = (tab.diagnostics ??= emptyDiagnostics());
  rejected[reason] = (rejected[reason] ?? 0) + times;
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

const knownPlaylistNames = new WeakMap<StreamAnalysis, string>();

/** The playlists that a stream names, in one text. The same stream under another address has the same. */
function playlistNamesOf(record: MediaRecord): string {
  const analysis = record.stream?.analysis;
  if (!analysis) return '';
  let names = knownPlaylistNames.get(analysis);
  if (names == null) {
    names = playlistKeys(playlistsOf(record)).sort().join('\n');
    knownPlaylistNames.set(analysis, names);
  }
  return names;
}

/** Names that every stream may give its playlists, so that each needs a folder of its own. */
const COMMON_NAME = /\/(?:(?:prog[-_]?)?index|playlist|main|media|stream|video|audio)\.m3u8$/i;

const withoutQuery = (url: string) => url.replace(/[?#].*$/, '');
const upToLast = (mark: '/' | '.', address: string) =>
  address.slice(0, address.lastIndexOf(mark) + 1);

/**
 * How the addresses begin of files that belong to a quality or sound track of a
 * stream. Where each has one file, this is called like its playlist, or lies in
 * the folder of a playlist with a common name.
 */
function placesOf(stream: MediaRecord): string[] {
  const { video = [], audio = [] } = stream.stream?.analysis ?? {};
  const own = upToLast('/', withoutQuery(stream.url));
  return [...video, ...audio].flatMap(({ uri }) => {
    const address = withoutQuery(uri);
    const folder = upToLast('/', address);
    const name = upToLast('.', address);
    if (!/^https?:/i.test(address) || name.length <= folder.length) return [];
    return COMMON_NAME.test(address) && folder !== own ? folder : name;
  });
}

/** Looks a playlist up in keys such as those of `streamParts`. */
function lookUp<T>(keys: Record<string, T> | undefined, playlistUrl: string): T | undefined {
  if (!keys) return undefined;
  const { key, path } = playlistNames(playlistUrl);
  return keys[key] ?? (path == null ? undefined : keys[path]);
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

/**
 * Whether something was there already when the page changed its route, and only
 * goes on; null when nobody can tell. The page's own detector knows. One in a
 * frame that has stayed is told of the new route when the user looks at the
 * page. What no page has shown before is new, even if the frame had it by then.
 * That is not certain of a playlist, which is answered some time after it was
 * asked for, unless the frame says that it is for a video that no page has had.
 */
function isInherited(tab: TabState, item: ClassifiedMedia): boolean | null {
  const { documentId, stream, inherited, playback, requestedAt } = item;
  const frame = documentId === tab.documentId ? undefined : tab.detectors[documentId ?? ''];
  if (!frame) return inherited;
  if (frame.since === tab.routeCounter) return false;
  if (frame.route === tab.routeCounter && inherited === false) return false;
  if (wasShownBefore(tab, item)) return true;
  // The browser tells of an answer, not of when it was asked for.
  if (inherited == null) return null;
  if (playback != null || !stream) return false;
  const isLate = (requestedAt ?? Infinity) + CLOCK_TOLERANCE_MS < (tab.routeStartedAt ?? 0);
  return isLate ? true : null;
}

/** Whether an earlier page has shown it, or the video that it is for. */
function wasShownBefore(tab: TabState, item: ClassifiedMedia | MediaRecord): boolean {
  const { key, stream, url, playback } = item;
  const known = tab.previousRouteKeys;
  if (known?.[key] != null || (stream && lookUp(known, url) != null)) return true;
  return (tab.earlier ?? []).some(({ records }) =>
    records.some(
      (record) => record.key === key || (playback != null && record.playback === playback),
    ),
  );
}

/** Whether a frame came to the page on its current route. */
function isNewFrame(tab: TabState, documentId: string | null | undefined): boolean {
  if (documentId == null || documentId === tab.documentId) return false;
  return tab.detectors[documentId]?.since === tab.routeCounter;
}

/** Whether the frame that told what an embedded player shows has gone. */
function hasLostFrame(tab: TabState, { id, player, documentId }: MediaRecord): boolean {
  if (player?.kind !== 'embed' || documentId == null || documentId === tab.documentId) return false;
  return !Object.values(tab.embedded ?? {}).includes(id);
}

/** Something that a frame of the route before showed. It goes over to the new frame that shows it. */
function takeOver(tab: TabState, record: MediaRecord, by: ClassifiedMedia): MediaRecord {
  const { documentId } = record;
  if (documentId == null || documentId === tab.documentId) return record;
  if (hasLostFrame(tab, record)) {
    // Under another name it is there for another video. A known site has an address for each.
    const isRenamed = by.player?.titleFromPage === true && by.title !== record.title;
    return isRenamed && record.provider == null ? withoutFrame(record, tab.documentId) : record;
  }
  if (!isNewFrame(tab, by.documentId) || isNewFrame(tab, documentId)) return record;
  return { ...record, documentId: by.documentId };
}

/** A stream, or a player that is fed by a script: they load segments. */
function loadsSegments({ category, key, player }: MediaRecord): boolean {
  return category === 'stream'
    ? !key.startsWith(SEGMENTED_KEY_PREFIX)
    : player?.mediaSource === true;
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
    record.domSources.some((source) => LOADED_SOURCES.has(source))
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
  /** How much media of its earlier pages is kept for each tab. */
  maxEarlierPerTab: number;
  maxTabs: number;
  /** How many bytes the state of all tabs may take where it is stored. */
  maxStoredBytes: number;
  /** Whether the user wants media of earlier pages to be kept. */
  keepEarlier: () => boolean;
  now: () => number;
  flushDelayMs: number;
}

const KEY_PREFIX = 'tab:';
const SEGMENTED_KEY_PREFIX = 'segmented:';
const ROUTE_CHANGE_GRACE_MS = 5000;
/** So much two documents may differ in the time of the same moment. */
const CLOCK_TOLERANCE_MS = 10;
const EVICTION_ORDER: MediaCategory[] = ['image', 'subtitle', 'audio', 'video', 'stream'];

const isSamePage = (a: { pageUrl: string }, b: { pageUrl: string }) =>
  pageAddress(a.pageUrl) === pageAddress(b.pageUrl);

const keyOf = (tabId: number) => `${KEY_PREFIX}${tabId}`;
const idOf = ({ id }: MediaRecord) => id;

const encoder = new TextEncoder();
const bytesOf = (text: string) => encoder.encode(text).length;

const addressLength = ({ url, thumbnailUrl }: MediaRecord) =>
  url.length + (thumbnailUrl?.length ?? 0);

/** A file that is written into the page: all of it is in its address. */
const isWritten = (url: string | null) => url?.startsWith('data:') === true;

/** Which of two records makes room first. */
const byWorth = (a: MediaRecord, b: MediaRecord) =>
  Number(b.partOf != null) - Number(a.partOf != null) ||
  Number(b.likelyAd) - Number(a.likelyAd) ||
  EVICTION_ORDER.indexOf(a.category) - EVICTION_ORDER.indexOf(b.category);

/** A record of an earlier page, with its latest address and what was read of it since. */
function withLatest(record: MediaRecord, seen: MediaRecord | undefined): MediaRecord {
  if (!seen) return record;
  const url = freshestUrl(record.url, seen.url);
  const latest = { ...record, url, lastSeenAt: seen.lastSeenAt };
  const analysis = seen.stream?.analysis;
  return analysis ? applyStreamAnalysis(latest, analysis) : latest;
}

/** Reads stored state, or returns null when it is none. */
function parseState(value: unknown): TabState | null {
  if (typeof value !== 'string') return null;
  let state: Partial<TabState> | null;
  try {
    state = JSON.parse(value) as Partial<TabState> | null;
  } catch {
    return null;
  }
  const valid =
    typeof state?.tabId === 'number' &&
    typeof state.pageKey === 'string' &&
    typeof state.records === 'object' &&
    state.records != null;
  return valid ? { ...(state as TabState), detectors: state?.detectors ?? {} } : null;
}

/** The worker was stopped while it read these streams, so nobody waits for them any more. */
function resumeChecks(tab: TabState): void {
  const pages = [Object.values(tab.records), ...(tab.earlier ?? []).map((page) => page.records)];
  for (const { stream } of pages.flat())
    if (stream?.state === 'analyzing') stream.state = 'pending';
}

export class TabStore {
  private readonly tabs = new Map<number, TabState>();
  private readonly dirty = new Set<number>();
  private readonly removed = new Set<number>();
  /** Bytes that each tab takes where it is stored. */
  private readonly sizes = new Map<number, number>();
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
      const state = parseState(value);
      if (!state || (existingTabIds && !existingTabIds.has(state.tabId))) {
        stale.push(key);
        continue;
      }
      if (this.tabs.has(state.tabId)) continue;
      resumeChecks(state);
      this.tabs.set(state.tabId, state);
      this.sizes.set(state.tabId, bytesOf(value as string));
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

  /** The page that a tab shows, then those it showed before. Media that several have is with the first. */
  pages(tabId: number): PageMedia[] {
    const tab = this.tabs.get(tabId);
    if (!tab) return [];
    const { pageUrl, meta, records } = tab;
    return [
      { pageUrl, meta, records: Object.values(records), earlier: false },
      ...(tab.earlier ?? []).map((page) => ({
        ...page,
        records: page.records.filter((record) => !records[record.id]),
        earlier: true,
      })),
    ];
  }

  /** Media of pages that the tab showed before, unless the page it shows now has it too. */
  earlier(tabId: number): MediaRecord[] {
    return this.pages(tabId).flatMap((page) => (page.earlier ? page.records : []));
  }

  find(tabId: number, mediaId: string): MediaRecord | null {
    const current = this.tabs.get(tabId)?.records[mediaId];
    return current ?? this.earlier(tabId).find((record) => record.id === mediaId) ?? null;
  }

  /** What the page on which something was found says about itself. */
  metaOf(record: MediaRecord): PageMeta | null {
    const page = this.pages(record.tabId).find(({ records }) =>
      records.some(({ id }) => id === record.id),
    );
    return page?.meta ?? null;
  }

  allRecords(): MediaRecord[] {
    return this.tabIds().flatMap((tabId) => this.pages(tabId).flatMap((page) => page.records));
  }

  /**
   * Starts (or confirms) the page shown in a tab. A different document id
   * starts a new page and clears its records; `force` does the same for
   * same-document route changes in single-page apps.
   *
   * The frames of an allowed player may have reported before the page around
   * them was known. When one of those frames is among the `liveDocuments` of
   * the tab, this is the page they reported for: what they found is kept. The
   * other frames belonged to an earlier page.
   */
  startPage(
    tabId: number,
    page: PageStart,
    options: {
      force?: boolean;
      startedAt?: number | null;
      liveDocuments?: readonly string[];
    } = {},
  ): TabState {
    const existing = this.tabs.get(tabId);
    if (
      existing?.documentId === null &&
      options.liveDocuments?.some((id) => existing.detectors[id] != null)
    ) {
      const live = new Set(options.liveDocuments);
      this.setAside(existing, (id) => !live.has(id));
      existing.documentId = page.documentId;
      for (const [id, record] of Object.entries(existing.records)) {
        existing.records[id] = { ...record, pageUrl: page.pageUrl, pageTitle: page.pageTitle };
      }
    }
    const sameDocument =
      existing != null && page.documentId != null && existing.documentId === page.documentId;
    if (existing && sameDocument && !options.force) {
      if (existing.left) this.comeBack(existing);
      existing.pageUrl = page.pageUrl;
      this.retitle(existing, page.pageTitle);
      existing.updatedAt = this.options.now();
      this.changed(tabId);
      return existing;
    }
    /** The page before, when only its address has changed. */
    const before = existing && sameDocument ? existing : null;
    const now = this.options.now();
    const routeCounter = before ? before.routeCounter + 1 : 0;
    const baseKey = page.documentId ?? `nav-${++this.navigationCounter}-${now}`;
    const state: TabState = {
      tabId,
      documentId: page.documentId,
      pageKey: pageKeyOf(baseKey, routeCounter),
      pageUrl: page.pageUrl,
      pageTitle: page.pageTitle,
      meta: before?.meta ?? null,
      records: {},
      segmentCount: 0,
      scanned: false,
      incognito: page.incognito,
      updatedAt: now,
      routeCounter,
      // The page may know that it began earlier, but not before the one before it.
      routeStartedAt: Math.min(
        now,
        Math.max(options.startedAt ?? now, before?.routeStartedAt ?? now),
      ),
      routeChangedAt: now,
      stats: null,
      // A route change keeps the document and its frames, and their detectors.
      detectors: before?.detectors ?? {},
      diagnostics: emptyDiagnostics(),
      previousRouteKeys: before ? this.keysOfRoute(before) : {},
      earlier: existing ? this.earlierPages(existing, page) : [],
    };
    if (before) {
      const isThis = (known: EarlierPage) => isSamePage(known, page);
      state.own = before.earlier?.find(isThis)?.records.map(idOf);
      state.pieces = before.pieces;
      state.piecePlaces = before.piecePlaces;
      state.outlived = before.outlived;
      const streamed = before.segmentCount > 0 || Object.values(before.records).some(loadsSegments);
      state.segmentsFrom = streamed ? now + ROUTE_CHANGE_GRACE_MS : before.segmentsFrom;
    }
    this.tabs.set(tabId, state);
    this.evictTabs(tabId);
    this.changed(tabId);
    return state;
  }

  /**
   * The pages before the next one. Each page is there once, as it was last
   * seen: opening or reloading it again replaces what was kept of it. A player
   * that stayed over several routes belongs to the one on which it began. Of a
   * page that is known by its frames alone, often only the site is known.
   */
  private earlierPages(left: TabState, next: PageStart | null = null): EarlierPage[] {
    if (left.incognito || next?.incognito || !this.options.keepEarlier()) return [];
    const before = new Set((left.earlier ?? []).flatMap(({ records }) => records.map(idOf)));
    const kept = worthKeeping(Object.values(left.records));
    const records = kept.filter(({ id, inherited }) => !inherited || !before.has(id));
    const seenAgain = new Set(records.map(idOf));
    const stayed = new Map(kept.map((record) => [record.id, record]));
    let excess = -this.options.maxEarlierPerTab;
    const pages = [
      ...(left.earlier ?? []).map((page) => ({
        ...page,
        records: page.records
          .filter((record) => !seenAgain.has(record.id))
          .map((record) => withLatest(record, stayed.get(record.id))),
      })),
      { pageUrl: left.pageUrl, meta: left.meta, records },
    ].filter((known) => next?.documentId == null || !isSamePage(known, next));
    for (const page of pages) excess += page.records.length;
    for (const page of pages) {
      // The oldest make room.
      const removed = page.records.splice(0, Math.max(0, excess));
      excess -= removed.length;
    }
    return pages.filter((page) => page.records.length > 0);
  }

  /** The document that a tab showed is gone. The next one may be out of MediaGrab's sight. */
  leavePage(tabId: number, documentId: string | null): void {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.left || documentId == null) return;
    if (tab.documentId !== documentId) {
      // A frame says nothing about the page around it, unless frames are all that is known of it.
      if (tab.documentId != null) {
        this.leaveFrame(tab, documentId);
        return;
      }
      if (!tab.detectors[documentId]) return;
      this.setAside(tab, (id) => id === documentId);
      if (Object.keys(tab.detectors).length > 0) {
        this.changed(tabId);
        return;
      }
    }
    tab.earlier = this.earlierPages(tab);
    tab.records = {};
    tab.detectors = {};
    tab.note = null;
    tab.left = true;
    this.changed(tabId);
  }

  /**
   * A frame has gone while the page around it stays, or shows another document
   * now. Its players cannot be used any more. What they played was found on
   * this page and stays.
   */
  private leaveFrame(tab: TabState, documentId: string): void {
    delete tab.detectors[documentId];
    for (const [key, id] of Object.entries(tab.embedded ?? {})) {
      if (tab.records[id]?.documentId === documentId) delete tab.embedded?.[key];
    }
    for (const record of Object.values(tab.records)) {
      if (record.documentId !== documentId || record.player?.kind !== 'element') continue;
      delete tab.records[record.id];
    }
    this.associate(tab);
    this.updateSegmentedPlayback(tab, this.options.now());
    this.changed(tab.tabId);
  }

  /** What these frames showed belongs to an earlier page. The others have stayed. */
  private setAside(tab: TabState, hasGone: (documentId: string) => boolean): void {
    const gone = Object.values(tab.records).filter(
      ({ documentId }) => documentId != null && hasGone(documentId),
    );
    const records = Object.fromEntries(gone.map((record) => [record.id, record]));
    tab.earlier = this.earlierPages({ ...tab, records });
    for (const { id } of gone) delete tab.records[id];
    for (const id of Object.keys(tab.detectors)) if (hasGone(id)) delete tab.detectors[id];
    if (gone.some(loadsSegments)) this.forgetSegments(tab);
    this.associate(tab);
  }

  /** The browser shows a page again that it had kept, with all that it has loaded. */
  private comeBack(tab: TabState): void {
    const isThis = (known: EarlierPage) => isSamePage(known, tab);
    const records = tab.earlier?.find(isThis)?.records ?? [];
    tab.records = Object.fromEntries(records.map((record) => [record.id, record]));
    tab.earlier = tab.earlier?.filter((page) => !isThis(page));
    tab.left = false;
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

  /** Leaves a note on the page that a tab shows, or takes it away. */
  setNote(tabId: number, note: GrabNote | null): void {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.left || (!tab.note && !note)) return;
    tab.note = note;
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
    for (const found of items) {
      if (options.fromNetwork && isOfPreviousRoute(tab, found, now)) continue;
      const id = recordId(tabId, found.key);
      // The user may come back to the page on which a player began that is still there.
      const isOwn = tab.own?.includes(id) === true;
      const item = { ...found, inherited: isOwn ? false : isInherited(tab, found) };
      if (item.inherited && tab.outlived?.includes(item.key)) continue;
      if (item.category === 'stream' && isStreamPart(tab, item.url)) {
        noteRejected(tab, 'stream-part');
        continue;
      }
      if (isTrackingPixel(item)) {
        // Its size is known only now if it was still loading when the page was read.
        delete tab.records[id];
        noteRejected(tab, 'tracking-pixel');
        continue;
      }
      if (!item.player && item.elementKey && item.domSource && LOADED_SOURCES.has(item.domSource)) {
        // The element now has a media file of its own: it is no longer just a player.
        const player = playerKey(item, item.elementKey);
        delete tab.records[recordId(tabId, player)];
        delete tab.embedded?.[player];
      }
      if (options.requestedUrl) {
        const keyOf = item.category === 'stream' ? playlistKey : canonicalKey;
        this.noteRedirect(tab, keyOf(options.requestedUrl), item.key);
      }
      const existing = tab.records[id];
      tab.records[id] = existing
        ? mergeRecord(takeOver(tab, existing, item), item, now)
        : createRecord(item, {
            tabId,
            pageKey: tab.pageKey,
            pageUrl: tab.pageUrl,
            pageTitle: tab.pageTitle,
            now,
          });
    }
    this.joinRedirected(tab);
    this.joinEmbeds(tab);
    const pieces = this.foldPieces(tab);
    if (now >= (tab.segmentsFrom ?? 0)) tab.segmentCount += segments + pieces;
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
   * before, or never had: requests do not tell what they are for. Media that
   * was found on the current route stays. So does a video that began just
   * before the address changed, once it was shown for a while.
   */
  leave(tabId: number, items: ClassifiedMedia[]): void {
    const tab = this.tabs.get(tabId);
    if (!tab || items.length === 0) return;
    const now = this.options.now();
    const justChanged = now - (tab.routeChangedAt ?? 0) < ROUTE_CHANGE_GRACE_MS;
    const gone = new Set(items.map((item) => recordId(tabId, item.key)));
    /** Frames, and whether one is taken away with the route on which it came. */
    const frames = new Map<string, boolean>();
    for (const { key, player, inherited } of items) {
      if (player?.kind === 'embed') frames.set(key, inherited === true && justChanged);
    }
    let streamed = false;
    for (const record of Object.values(tab.records)) {
      const { id, player, inherited, frameUrl, documentId, playback, domSources } = record;
      const isForeign = record.methods.every((method) => method === 'network');
      const isShown = playback != null || domSources.length > 0;
      const stayed = !justChanged && isShown && !wasShownBefore(tab, record);
      const isOwn = inherited === false || stayed;
      const isNew = isOwn && !isForeign && player?.kind !== 'element';
      const goes = gone.has(id) && !isNew;
      // What a frame still showed goes with it, and what it loaded in its last moments. Another
      // frame with the same address may be in its place already.
      const ofFrame = frameUrl != null && !isNewFrame(tab, documentId);
      const inFrame = ofFrame ? frames.get(embedKey(frameUrl)) : undefined;
      if (!goes && (inFrame == null || !(inherited || inFrame))) continue;
      delete tab.records[id];
      this.updateEarlier(tab, id, (earlier) => withLatest(earlier, record));
      streamed ||= inherited === true && loadsSegments(record);
    }
    if (streamed) this.forgetSegments(tab);
    this.associate(tab);
    this.updateSegmentedPlayback(tab, now);
    this.changed(tabId);
  }

  /** Once nothing on the page loads segments, those counted so far say nothing about it. */
  private forgetSegments(tab: TabState): void {
    if (Object.values(tab.records).some(loadsSegments)) return;
    tab.segmentCount = 0;
    tab.segmentsFrom = this.options.now() + ROUTE_CHANGE_GRACE_MS;
  }

  /** The documents of a tab whose detector was accepted, by document id. */
  detectors(tabId: number): Readonly<Record<string, DetectorDocument>> {
    return this.tabs.get(tabId)?.detectors ?? {};
  }

  /**
   * Lets a document report. The oldest frames make room; if still there, they
   * are asked again. Returns when the page changed its route, if the document
   * has been there for longer.
   */
  acceptDetector(tabId: number, documentId: string, detector: DetectorDocument): number | null {
    const tab = this.tabs.get(tabId);
    if (!tab) return null;
    const route = tab.routeCounter;
    const { since = route } = tab.detectors[documentId] ?? {};
    tab.detectors[documentId] = { ...detector, since, route };
    const documents = Object.keys(tab.detectors);
    for (const id of documents.filter(
      (known) => known !== tab.documentId && known !== documentId,
    )) {
      if (Object.keys(tab.detectors).length <= MAX_DETECTOR_DOCUMENTS) break;
      delete tab.detectors[id];
    }
    this.changed(tabId);
    return since === route ? null : (tab.routeStartedAt ?? null);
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
    for (const record of removed) delete tab.records[record.id];
    const forgotten = this.keepEarlierIf(tab, (record) => !matches(record));
    if (removed.length > 0 || forgotten) this.changed(tabId);
  }

  /** Forgets the media of earlier pages, except what `keep` accepts. Returns whether any was. */
  private keepEarlierIf(tab: TabState, keep: (record: MediaRecord) => boolean): boolean {
    const count = (pages: EarlierPage[] = []) =>
      pages.reduce((sum, { records }) => sum + records.length, 0);
    const before = count(tab.earlier);
    tab.earlier = (tab.earlier ?? [])
      .map((page) => ({ ...page, records: page.records.filter(keep) }))
      .filter((page) => page.records.length > 0);
    return count(tab.earlier) !== before;
  }

  /** The user no longer wants media of earlier pages to be kept. */
  forgetEarlier(): void {
    for (const tab of this.tabs.values()) {
      if (this.keepEarlierIf(tab, () => false)) this.changed(tab.tabId);
    }
  }

  /** Records detection facts for the diagnostics panel. */
  noteDiagnostics(
    tabId: number,
    facts: {
      frameOrigins?: string[];
      rejected?: Rejections;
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
      noteRejected(tab, reason as RejectionReason, count);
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
      this.updateEarlier(tab, id, (earlier) => ({ ...earlier, hidden }));
    }
    this.changed(tabId);
  }

  private updateEarlier(
    tab: TabState,
    id: string,
    update: (record: MediaRecord) => MediaRecord,
  ): MediaRecord | null {
    for (const { records } of tab.earlier ?? []) {
      const index = records.findIndex((record) => record.id === id);
      const record = records[index];
      if (record) return (records[index] = update(record));
    }
    return null;
  }

  updateRecord(
    tabId: number,
    id: string,
    update: (record: MediaRecord) => MediaRecord,
  ): MediaRecord | null {
    const tab = this.tabs.get(tabId);
    if (!tab) return null;
    const record = tab.records[id];
    if (!record) {
      const earlier = this.updateEarlier(tab, id, update);
      if (earlier) this.changed(tabId);
      return earlier;
    }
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
    this.dropOutlived(tab);
  }

  /**
   * While it is not known which player loaded a stream, one that stays over a
   * change of route may be showing it. When the lengths rule that out, it was
   * for a player that has gone, and belongs to the page before alone.
   */
  private dropOutlived(tab: TabState): void {
    const records = Object.values(tab.records);
    if (!records.some(({ player }) => player?.mediaSource)) return;
    for (const record of records) {
      const { id, key, stream, inherited, playback, domSources, shownBy, partOf } = record;
      const isUncertain = playback == null && domSources.length === 0;
      if (!inherited || !isUncertain || !stream?.analysis || shownBy || partOf) continue;
      if (!wasShownBefore(tab, record)) continue;
      delete tab.records[id];
      this.updateEarlier(tab, id, (earlier) => withLatest(earlier, record));
      tab.outlived = [...(tab.outlived ?? []), key].slice(-MAX_OUTLIVED);
    }
  }

  /**
   * When MediaGrab can read the frame of an embedded player, both the page
   * around it and the frame itself report the player: it is listed once. A
   * frame that plays a file shows that file instead of the player, under the
   * title the page gives the player when the file has none. Of several frames
   * with one address only the first is joined, as the others may play something
   * else, unless they name the same video.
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
        const isSame = isSameVideo(embed, record);
        if (frameKey !== embed.key && !isSame) continue;
        if (!record.player) {
          files.push(record);
          continue;
        }
        const isTaken = Object.values(embedded).includes(embed.id);
        const isOther = !isSame && record.documentId !== joined.documentId;
        if (isTaken && isOther) continue;
        // What the frame before told of its player says nothing about this one.
        if (isOther && hasLostFrame(tab, joined)) joined = withoutFrame(joined, tab.documentId);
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
   * listed, also after the player has gone. Others have one file for each
   * quality, which its playlist tells (see `placesOf`). A file that the page
   * itself shows, and any other single file, may be anything else and stays.
   * Returns their number.
   */
  private foldPieces(tab: TabState): number {
    const records = Object.values(tab.records);
    const byScript =
      records.some((record) => record.stream) && records.some((r) => r.player?.mediaSource);
    const byBrowser = records.some(
      (r) => r.stream && r.domSources.some((s) => LOADED_SOURCES.has(s)),
    );
    const known = (tab.pieces ??= []);
    const places = tab.piecePlaces ?? [];
    if (!byScript && !byBrowser && known.length === 0 && places.length === 0) return 0;
    let count = 0;
    const byName = new Map<string, MediaRecord[]>();
    for (const record of records) {
      if (record.methods.includes('dom') || !PIECE_FORMATS.has(record.container ?? '')) continue;
      const address = withoutQuery(record.url);
      if (places.some((place) => address.startsWith(place))) {
        delete tab.records[record.id];
        count += 1;
        continue;
      }
      const name = address.replace(/\d+/g, '0');
      if (!(record.scripted ? byScript : byBrowser) && !known.includes(name)) continue;
      byName.set(name, [...(byName.get(name) ?? []), record]);
    }
    for (const [name, files] of byName) {
      const header = files.some((file) => file.size != null && file.size <= MAX_HEADER_BYTES);
      if ((header || files.length >= MIN_PIECES) && !known.includes(name)) known.push(name);
      if (!known.includes(name)) continue;
      for (const file of files) delete tab.records[file.id];
      count += files.length;
    }
    known.splice(0, known.length - MAX_PIECE_NAMES);
    return count;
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
    const own = playlistNames(master.url);
    for (const key of playlists) if (key !== own.key && key !== own.path) parts[key] = master.key;
    const places = [...new Set([...(tab.piecePlaces ?? []), ...placesOf(master)])];
    tab.piecePlaces = places.slice(-MAX_PIECE_PLACES);
    tab.segmentCount += this.foldPieces(tab);
    const names = playlistNamesOf(master);
    for (const record of Object.values(tab.records)) {
      if (record.category !== 'stream' || record.id === master.id) continue;
      if (isStreamPart(tab, record.url)) {
        delete tab.records[record.id];
        noteRejected(tab, 'stream-part');
      } else if (playlists.length > 0 && playlistNamesOf(record) === names) {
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
    this.sizes.delete(tabId);
    this.removed.add(tabId);
    this.scheduleFlush();
    this.notify(tabId);
  }

  clearAll(): void {
    for (const tabId of this.tabs.keys()) this.removed.add(tabId);
    this.tabs.clear();
    this.dirty.clear();
    this.sizes.clear();
    this.scheduleFlush();
    for (const tabId of this.removed) this.notify(tabId);
  }

  /** Forgets records not seen for `maxAgeMs`. */
  prune(maxAgeMs: number): void {
    const cutoff = this.options.now() - maxAgeMs;
    for (const tabId of this.tabs.keys()) {
      this.removeRecords(tabId, (record) => record.lastSeenAt < cutoff);
    }
  }

  async flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const texts = new Map<number, string>();
    const write = (tab: TabState) => {
      const text = JSON.stringify(tab);
      texts.set(tab.tabId, text);
      this.sizes.set(tab.tabId, bytesOf(text));
    };
    for (const tabId of this.dirty) {
      const tab = this.tabs.get(tabId);
      if (tab) write(tab);
    }
    this.makeRoom(write);
    const removed = [...this.removed];
    for (const tabId of removed) texts.delete(tabId);
    this.removed.clear();
    this.dirty.clear();
    try {
      if (removed.length > 0) await this.persistence.remove(removed.map(keyOf));
      const items = [...texts].map(([tabId, text]) => [keyOf(tabId), text] as const);
      if (items.length > 0) await this.persistence.set(Object.fromEntries(items));
    } catch (error) {
      // The next time that something changes they are written along with it.
      for (const tabId of removed) if (!this.tabs.has(tabId)) this.removed.add(tabId);
      for (const tabId of texts.keys()) if (this.tabs.has(tabId)) this.dirty.add(tabId);
      throw error;
    }
  }

  /**
   * Keeps all tabs together within what can be stored. Media of earlier pages
   * makes room first, then whole tabs: those in which nothing has happened for
   * the longest time. MediaGrab scans their pages again when it is opened there.
   */
  private makeRoom(write: (tab: TabState) => void): void {
    const isTooMuch = () => {
      let bytes = 0;
      for (const size of this.sizes.values()) bytes += size;
      return bytes > this.options.maxStoredBytes;
    };
    if (!isTooMuch()) return;
    const oldestFirst = [...this.tabs.values()].sort((a, b) => a.updatedAt - b.updatedAt);
    for (const tab of oldestFirst) {
      if (!isTooMuch()) return;
      if (!this.keepEarlierIf(tab, () => false)) continue;
      write(tab);
      this.notify(tab.tabId);
    }
    for (const { tabId } of oldestFirst.slice(0, -1)) {
      if (!isTooMuch()) return;
      this.removeTab(tabId);
    }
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
      (record) => record.category === 'stream' && loadsSegments(record),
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
        notFor: [],
        documentId: null,
        requestedAt: null,
        requestedAgainAt: null,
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
    if (excess > 0) {
      records.sort((a, b) => byWorth(a, b) || a.lastSeenAt - b.lastSeenAt);
      for (const record of records.splice(0, excess)) delete tab.records[record.id];
    }
    this.shortenAddresses(tab, records);
  }

  /**
   * Keeps files that are written into the page within what is stored for a tab.
   * Preview pictures go first, then whole files, the longest of each before the
   * others. What only has an address like any other makes no room, so it stays.
   */
  private shortenAddresses(tab: TabState, records: MediaRecord[]): void {
    let excess = records.reduce((sum, record) => sum + addressLength(record), 0);
    excess -= MAX_ADDRESSES_LENGTH;
    if (excess <= 0) return;
    const previews = records
      .filter(({ thumbnailUrl }) => isWritten(thumbnailUrl))
      .sort((a, b) => (b.thumbnailUrl?.length ?? 0) - (a.thumbnailUrl?.length ?? 0));
    for (const { id, thumbnailUrl } of previews) {
      if (excess <= 0) return;
      const record = tab.records[id];
      if (record) tab.records[id] = { ...record, thumbnailUrl: null };
      excess -= thumbnailUrl?.length ?? 0;
    }
    const files = Object.values(tab.records).sort(
      (a, b) =>
        Number(isWritten(b.url)) - Number(isWritten(a.url)) ||
        byWorth(a, b) ||
        addressLength(b) - addressLength(a),
    );
    for (const record of files) {
      if (excess <= 0) return;
      delete tab.records[record.id];
      excess -= addressLength(record);
    }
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
