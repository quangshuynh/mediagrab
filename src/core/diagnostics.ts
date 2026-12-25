import type { FrameAccess, HostAccess, TabStateResponse } from './api';
import {
  mostActionable,
  originOf,
  pageStatus,
  playerStatus,
  STATUS_LABELS,
  type PageStatus,
  type PlayerStatus,
} from './media/status';
import type { DetectionMethod, MediaRecord } from './media/types';
import { needsAccess } from './streaming/failure';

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
    manifests: number;
    unsupported: number;
    /** Hidden by the user, likely ads, thumbnails, and streaming fragments. */
    filtered: number;
    segments: number;
  };
  methods: Partial<Record<DetectionMethod, number>>;
  rejections: Array<{ reason: string; label: string; count: number }>;
  playerStatuses: Partial<Record<PlayerStatus, number>>;
  lastScanAt: number | null;
  resourceBufferFull: boolean;
  startedLate: boolean;
  /** A rescan (or reload) would likely find more, and why. Null when not needed. */
  rescan: string | null;
}

const REJECTION_LABELS: Record<string, string> = {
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
};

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
  return record.hidden || record.likelyAd || record.thumbnailOf != null;
}

export function summarizeDiagnostics(state: TabStateResponse): DiagnosticsSummary {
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
  const status: PageStatus = state.scanned ? pageStatus(context) : 'no-media';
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
      unsupported: records.filter((record) => record.capability === 'none' && !record.player)
        .length,
      filtered: records.filter(isFiltered).length + state.segmentCount,
      segments: state.segmentCount,
    },
    methods,
    rejections: Object.entries(state.diagnostics.rejected)
      .map(([reason, count]) => ({ reason, label: REJECTION_LABELS[reason] ?? reason, count }))
      .sort((a, b) => b.count - a.count),
    playerStatuses,
    lastScanAt: state.diagnostics.lastScanAt,
    resourceBufferFull: state.diagnostics.resourceBufferFull,
    startedLate: state.diagnostics.startedLate,
    rescan: rescanReason(state, status, frames, playerStatuses),
  };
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
  if (
    state.diagnostics.resourceBufferFull &&
    state.diagnostics.startedLate &&
    status !== 'stream'
  ) {
    return 'The page made more requests than the browser keeps before MediaGrab started, so a stream may have been missed. Allow MediaGrab on this site and reload the page.';
  }
  return null;
}

export interface DiagnosticsEnvironment {
  extensionVersion: string;
  /** Browser brands with major versions only (for example "Chromium 158"). */
  browser: string[];
  now: Date;
}

/** A shareable report: statuses, counts and origins only. */
export function diagnosticsReport(state: TabStateResponse, environment: DiagnosticsEnvironment) {
  const summary = summarizeDiagnostics(state);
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
