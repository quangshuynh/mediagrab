import type { FrameAccess, HostAccess, TabStateResponse } from './api';
import { expiryOf } from './media/expiry';
import {
  isPreviewClip,
  isScriptTrack,
  mostActionable,
  originOf,
  pageStatus,
  playerStatus,
  STATUS_LABELS,
  type PageStatus,
  type PlayerStatus,
} from './media/status';
import type {
  DetectionMethod,
  MediaRecord,
  RejectionReason,
  StreamFailureReason,
  UnsupportedCode,
} from './media/types';
import { couldNotRead, needsAccess } from './streaming/failure';

/**
 * Diagnostics: why MediaGrab found (or did not find) media on a page.
 *
 * The summary is built from counts, origins and statuses only. The exported
 * report never contains page or media paths, query strings, titles, file
 * names or anything else from the page's content, so it can be shared.
 */

export type DetectorState = 'active' | 'not-started' | 'blocked';

export interface FrameSummary extends FrameAccess {
  /** MediaGrab can read the frame (a detector runs there or access was granted). */
  readable: boolean;
  /**
   * Status of the player embedded from this origin; null when no player on the
   * page comes from it (sign-in, comment or advertising frames, for example).
   */
  player: PlayerStatus | null;
}

/** `unchecked`: the server refused other streams of the page, so this one was not asked for. */
export type UnavailableReason = StreamFailureReason | UnsupportedCode | 'unchecked';

/** Files and streams that are listed but cannot be saved, all for the same reason. */
export interface UnavailableSummary {
  reason: UnavailableReason;
  label: string;
  /** The HTTP status that their servers answered with. */
  status: number | null;
  count: number;
}

export interface DiagnosticsSummary {
  status: PageStatus;
  statusLabel: string;
  pageOrigin: string | null;
  detector: DetectorState;
  permission: HostAccess;
  frames: FrameSummary[];
  counts: {
    players: number;
    direct: number;
    /** All playlists: those of streams, and `parts`. */
    manifests: number;
    /** Playlists for one quality or track of a stream, which are not listed as streams. */
    parts: number;
    unsupported: number;
    /** Hidden by the user, likely ads, thumbnails, parts of streams, and streaming fragments. */
    filtered: number;
    segments: number;
  };
  unavailable: UnavailableSummary[];
  methods: Partial<Record<DetectionMethod, number>>;
  rejections: Array<{ reason: RejectionReason; label: string; count: number }>;
  playerStatuses: Partial<Record<PlayerStatus, number>>;
  lastScanAt: number | null;
  resourceBufferFull: boolean;
  startedLate: boolean;
  /** A rescan (or reload) would likely find more, and why. Null when not needed. */
  rescan: string | null;
  /** A rescan also reads streams again that could not be read before. */
  recheck: boolean;
}

const REJECTION_LABELS: Record<RejectionReason, string> = {
  'not-media': 'Not a media type',
  'ambiguous-extension': 'Extension needs a media type to confirm it',
  'unknown-format': 'Unknown format',
  scheme: 'Address type not supported',
  blob: 'Media Source address outside a player',
  'data-mime': 'Embedded data that is not media',
  'official-platform': 'Platform media served only to its own player',
  'player-without-element': 'Player report without an element',
  'not-a-player': 'Invalid player report',
  'stream-part': 'Rendition playlist of a stream already listed',
  'tracking-pixel': 'Invisible image, such as a tracking pixel',
  'piece-of-image': 'Piece of an image, loaded by a script',
};

const UNAVAILABLE_LABELS: Record<UnavailableReason, string> = {
  permission: 'Site access is missing',
  refused: 'Refused by the server',
  expired: 'Address has expired',
  'not-found': 'Not on the server any more',
  'rate-limited': 'Too many requests',
  'server-error': 'Server error',
  timeout: 'No answer in time',
  network: 'Server could not be reached',
  invalid: 'Invalid stream manifest',
  internal: 'Not read, because of a problem in MediaGrab',
  unchecked: 'Not checked, as the server refused others',
  encrypted: 'Encrypted or protected by DRM',
  'live-stream': 'Live stream',
  'segmented-playback': 'Sent in fragments without a manifest',
  'unsupported-stream-format': 'Unsupported streaming format',
  'unsupported-manifest': 'Unsupported kind of stream',
  'empty-stream': 'Stream without video or sound',
  'data-url-too-large': 'Part of the page, and too large to save',
  'blob-url': 'Played by a script, without a file',
  'official-download': "Only with the platform's own tools",
  'embedded-player': 'Plays in a player of another site',
  'player-not-started': 'Playback has not started',
};

/** What stands in the way of saving a listed file or stream. Players have a status of their own. */
function obstacleOf(record: MediaRecord): Pick<UnavailableSummary, 'reason' | 'status'> | null {
  const { stream, unsupported } = record;
  if (record.player || record.partOf) return null;
  if (stream?.state === 'failed') {
    return { reason: stream.failure?.reason ?? 'invalid', status: stream.failure?.status ?? null };
  }
  if (stream?.state === 'pending' && stream.deferred) return { reason: 'unchecked', status: null };
  return unsupported ? { reason: unsupported.code, status: null } : null;
}

function summarizeUnavailable(records: MediaRecord[]): UnavailableSummary[] {
  const found = new Map<string, UnavailableSummary>();
  for (const record of records) {
    const obstacle = obstacleOf(record);
    if (!obstacle) continue;
    const key = `${obstacle.reason} ${obstacle.status}`;
    const entry = found.get(key);
    if (entry) entry.count += 1;
    else found.set(key, { ...obstacle, label: UNAVAILABLE_LABELS[obstacle.reason], count: 1 });
  }
  return [...found.values()].sort((a, b) => b.count - a.count);
}

export function canReadOrigin(state: TabStateResponse, origin: string): boolean {
  if (state.hostAccess === 'all') return true;
  if (origin === originOf(state.pageUrl)) return state.hostAccess !== 'none' || state.scanned;
  const frame = state.diagnostics.frames.find((entry) => entry.origin === origin);
  return frame != null && (frame.detector || frame.access);
}

export function statusContext(state: TabStateResponse) {
  return {
    records: state.records,
    canReadOrigin: (origin: string) => canReadOrigin(state, origin),
  };
}

function isFiltered(record: MediaRecord): boolean {
  return (
    record.hidden ||
    record.likelyAd ||
    record.thumbnailOf != null ||
    record.partOf != null ||
    isScriptTrack(record)
  );
}

/**
 * What there is to say about a page. With `isListEmpty`, nothing that was found
 * is in the list: the settings leave out small pictures, for example.
 */
export function summarizeDiagnostics(
  state: TabStateResponse,
  isListEmpty = false,
): DiagnosticsSummary {
  const context = statusContext(state);
  const records = state.records;
  const methods: Partial<Record<DetectionMethod, number>> = {};
  const playerStatuses: Partial<Record<PlayerStatus, number>> = {};
  for (const record of records) {
    for (const method of record.methods) methods[method] = (methods[method] ?? 0) + 1;
    const status = playerStatus(record, context);
    if (status) playerStatuses[status] = (playerStatuses[status] ?? 0) + 1;
  }
  const frames = state.diagnostics.frames.map((frame) => ({
    ...frame,
    readable: canReadOrigin(state, frame.origin),
    player: mostActionable(
      records
        .filter(
          (record) => record.player?.kind === 'embed' && originOf(record.url) === frame.origin,
        )
        .map((record) => playerStatus(record, context)),
    ),
  }));
  const found: PageStatus = state.scanned ? pageStatus(context) : 'no-media';
  const status: PageStatus = found === 'media' && isListEmpty ? 'no-media' : found;
  const blocked = state.restricted || state.excluded || state.incognitoBlocked;
  return {
    status,
    statusLabel: STATUS_LABELS[status],
    pageOrigin: originOf(state.pageUrl),
    detector: blocked ? 'blocked' : state.scanned ? 'active' : 'not-started',
    permission: state.hostAccess,
    frames,
    counts: {
      players: records.filter((record) => record.player).length,
      direct: records.filter((record) => record.capability === 'direct').length,
      manifests: records.filter((record) => record.stream != null).length,
      parts: records.filter((record) => record.partOf != null).length,
      unsupported: records.filter((record) => record.capability === 'none' && !record.player)
        .length,
      filtered: records.filter(isFiltered).length + state.segmentCount,
      segments: state.segmentCount,
    },
    unavailable: summarizeUnavailable(records),
    methods,
    rejections: (Object.entries(state.diagnostics.rejected) as Array<[RejectionReason, number]>)
      .map(([reason, count]) => ({ reason, label: REJECTION_LABELS[reason], count }))
      .sort((a, b) => b.count - a.count),
    playerStatuses,
    lastScanAt: state.diagnostics.lastScanAt,
    resourceBufferFull: state.diagnostics.resourceBufferFull,
    startedLate: state.diagnostics.startedLate,
    rescan: rescanReason(state, status, frames, playerStatuses),
    recheck: records.some((record) => !record.partOf && couldNotRead(record.stream)),
  };
}

/**
 * What lets MediaGrab see all that a page loads, on a page that it came to late: a stream that the
 * page had loaded by then can have gone unseen. Null when it was there from the beginning.
 */
export function howToSeeAll(
  page: Pick<TabStateResponse, 'autoDetect' | 'hostAccess' | 'diagnostics'>,
): string | null {
  if (!page.diagnostics.startedLate) return null;
  if (page.autoDetect) return 'reload the page';
  return page.hostAccess === 'none'
    ? 'choose "Detect automatically here", then reload the page'
    : 'turn on automatic detection for this site in Settings, then reload the page';
}

function rescanReason(
  state: TabStateResponse,
  status: PageStatus,
  frames: FrameSummary[],
  playerStatuses: Partial<Record<PlayerStatus, number>>,
): string | null {
  if (state.restricted || state.excluded || state.incognitoBlocked) return null;
  if (!state.scanned) return 'The page has not been scanned yet.';
  if (playerStatuses['permission-required']) {
    return 'Some players are embedded from sites MediaGrab may not read. Allow access to them, then scan again.';
  }
  if (state.records.some((record) => needsAccess(record.stream))) {
    return 'The server of a stream is on a site MediaGrab may not read. Allow access to it: the stream is then checked again.';
  }
  if (status === 'not-started') return 'Start playback, then scan again.';
  if (
    status === 'stream-unavailable' &&
    state.records.some((record) => record.stream?.failure?.reason === 'expired')
  ) {
    return 'The address of a stream has expired. Reload the page or start the video again.';
  }
  // Frames that hold no recognised player (sign-in, comments, ads) matter only
  // when nothing else was found: an unrecognised player may play inside one.
  if (status === 'no-media' && frames.some((frame) => !frame.readable && frame.player == null)) {
    return "If the video plays inside an embedded frame, allow access to that frame's site, then scan again.";
  }
  const remedy = howToSeeAll(state);
  const { resourceBufferFull } = state.diagnostics;
  if (remedy && (status === 'source-unavailable' || (resourceBufferFull && status !== 'stream'))) {
    const cause = resourceBufferFull
      ? 'The page made more requests than the browser keeps before MediaGrab started'
      : 'MediaGrab started after the page had loaded';
    return `${cause}, so a stream may have been missed. To find it, ${remedy}.`;
  }
  return null;
}

export interface DiagnosticsEnvironment {
  extensionVersion: string;
  /** Browser brands with major versions only (for example "Chromium 158"). */
  browser: string[];
  now: Date;
}

/** What an address says about its own end; null when it says nothing. */
function timeLimit(url: string, now: Date): 'passed' | 'ahead' | null {
  const end = expiryOf(url);
  if (end == null) return null;
  return end <= now.getTime() ? 'passed' : 'ahead';
}

/** What is known about a stream, and why it could not be read. */
function streamReport({ stream, partOf, shownBy }: MediaRecord) {
  if (!stream) return null;
  const { state, deferred, failure } = stream;
  return {
    state,
    unchecked: deferred === true,
    failure: failure
      ? {
          reason: failure.reason,
          status: failure.status,
          server: failure.origin,
          access: failure.access,
        }
      : null,
    /** A quality or track of another stream. */
    part: partOf != null,
    /** What ties it to its player: see `PlayerLink`. */
    playerBy: shownBy?.by ?? null,
  };
}

/** A shareable report: statuses, counts and origins only. */
export function diagnosticsReport(
  state: TabStateResponse,
  environment: DiagnosticsEnvironment,
  summary: DiagnosticsSummary = summarizeDiagnostics(state),
) {
  const context = statusContext(state);
  return {
    format: 'mediagrab-diagnostics/1',
    generatedAt: environment.now.toISOString(),
    extension: { version: environment.extensionVersion },
    browser: environment.browser,
    page: {
      origin: summary.pageOrigin,
      status: summary.status,
      restricted: state.restricted,
      excluded: state.excluded,
      incognitoBlocked: state.incognitoBlocked,
      permission: summary.permission,
      autoDetect: state.autoDetect,
    },
    detector: {
      state: summary.detector,
      lastScanAt: summary.lastScanAt != null ? new Date(summary.lastScanAt).toISOString() : null,
      startedLate: summary.startedLate,
      resourceBufferFull: summary.resourceBufferFull,
      documents: state.diagnostics.detectorFrames,
      scanMs: state.stats?.scanMs ?? null,
      elements: state.stats?.elements ?? null,
      shadowRoots: state.stats?.shadowRoots ?? null,
    },
    frames: summary.frames.map(({ origin, detector, access, readable, player }) => ({
      origin,
      detector,
      access,
      readable,
      player,
    })),
    counts: summary.counts,
    unavailable: summary.unavailable.map(({ reason, status, count }) => ({
      reason,
      status,
      count,
    })),
    methods: summary.methods,
    rejections: Object.fromEntries(summary.rejections.map((entry) => [entry.reason, entry.count])),
    rescanNeeded: summary.rescan != null,
    items: state.records.map((record) => ({
      category: record.category,
      capability: record.capability,
      status: playerStatus(record, context),
      unsupported: record.unsupported?.code ?? null,
      provider: record.provider,
      player: record.player ? record.player.kind : null,
      protocol: record.stream?.protocol ?? null,
      stream: streamReport(record),
      timeLimit: timeLimit(record.url, environment.now),
      preview: isPreviewClip(record),
      container: record.container,
      methods: record.methods,
      sources: record.domSources,
      host: originOf(record.url),
      inFrame: record.frameUrl != null,
      hidden: record.hidden,
      likelyAd: record.likelyAd,
    })),
  };
}

export type DiagnosticsReport = ReturnType<typeof diagnosticsReport>;
