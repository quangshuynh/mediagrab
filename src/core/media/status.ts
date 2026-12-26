import { isUnavailable, needsAccess } from '../streaming/failure';
import { PROVIDERS } from './providers';
import { contentOf, documentOf } from './records';
import type { MediaRecord } from './types';

/**
 * What MediaGrab can tell the user about a page or a player. Statuses are
 * derived from records and frame access only, so the popup, the diagnostics
 * panel and the exported report always agree.
 */
export type PlayerStatus =
  | 'permission-required'
  | 'not-started'
  | 'stream'
  | 'stream-unavailable'
  | 'source-unavailable'
  | 'official-download'
  | 'protected';

export type PageStatus = 'no-media' | 'media' | 'player' | PlayerStatus;

export const STATUS_LABELS: Record<PageStatus, string> = {
  'no-media': 'No media detected',
  media: 'Media detected',
  player: 'Video player detected',
  'permission-required': 'Additional site permission required',
  'not-started': 'Playback has not started',
  stream: 'Stream detected',
  'stream-unavailable': 'Stream found, but not available',
  'source-unavailable': 'Media source unavailable',
  'official-download': 'Official download required',
  protected: 'Protected media unsupported',
};

export interface StatusContext {
  records: MediaRecord[];
  /** Whether MediaGrab can read frames of an origin (a detector runs there, or access was granted). */
  canReadOrigin: (origin: string) => boolean;
}

export function originOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : null;
  } catch {
    return null;
  }
}

/** A few seconds of sound at most. */
const MAX_INTERFACE_SOUND_BYTES = 64 * 1024;

/**
 * The clicks and chimes of a page's buttons, rather than something to listen
 * to. Scripts load them, or a player that is not part of the page: nothing on
 * the page shows them or links to them.
 */
export function isInterfaceSound(record: MediaRecord): boolean {
  return (
    record.category === 'audio' &&
    !record.methods.includes('dom') &&
    record.size != null &&
    record.size <= MAX_INTERFACE_SOUND_BYTES
  );
}

/** Kinds of tracks that are for viewers. Browsers take any other for data of the page's scripts. */
const VIEWER_TRACKS = new Set(['subtitles', 'captions', 'descriptions', 'chapters']);
/** What pages call the tracks that tell which picture to show above the seek bar. */
const PICTURE_TRACK = /thumb|storyboard|sprite|preview/i;

/**
 * A track that the page made for its scripts: there is nothing in it to read.
 * Some players show the lines of such a track themselves. Those have a language
 * or a name that says so.
 */
export function isScriptTrack({ subtitle }: MediaRecord): boolean {
  if (!subtitle?.kind || VIEWER_TRACKS.has(subtitle.kind.toLowerCase())) return false;
  const { label, language } = subtitle;
  return label ? PICTURE_TRACK.test(label) : !language;
}

/** Longer ones may be the video itself, on a page that mutes and repeats it. */
const MAX_PREVIEW_SECONDS = 60;

/** A short clip that plays by itself without sound or controls, as pages show it in place of a picture. */
export function isPreviewClip(record: MediaRecord): boolean {
  return (
    record.preview === true && (record.duration == null || record.duration <= MAX_PREVIEW_SECONDS)
  );
}

/** Playlists that are only parts of streams say nothing about whether a stream can be had. */
function isStream(record: MediaRecord): boolean {
  return record.capability === 'stream' && !record.likelyAd && !record.partOf;
}

/** A stream that can be saved, or that nothing is known to stand in the way of. */
function isPlayableStream(record: MediaRecord): boolean {
  return isStream(record) && !isUnavailable(record.stream) && !needsAccess(record.stream);
}

/** Something the user can save: a file, or a stream whose server has not refused it. */
export function isDownloadable(record: MediaRecord): boolean {
  if (record.capability === 'stream') {
    return !isUnavailable(record.stream) && !needsAccess(record.stream);
  }
  return record.capability === 'direct';
}

/** Whether a player still shows this stream. Players of other pages may have the same number. */
export function isShowing(player: MediaRecord, stream: MediaRecord): boolean {
  return documentOf(player) === documentOf(stream) && contentOf(player) === stream.shownBy?.content;
}

/** Whether a stream may be the one that a player shows, as far as is known. */
function mayShow(player: MediaRecord, stream: MediaRecord): boolean {
  const { shownBy } = stream;
  // What is embedded has players of its own, which are tied to the streams instead.
  if (player.player?.kind !== 'element' || !shownBy) return true;
  return shownBy.players.includes(player.id) && (!shownBy.by || isShowing(player, stream));
}

/** The status of one player record; null for media resources. */
export function playerStatus(record: MediaRecord, context: StatusContext): PlayerStatus | null {
  const player = record.player;
  if (!player) return null;
  if (player.encrypted) return 'protected';
  if (record.provider && PROVIDERS[record.provider].policy === 'official') {
    return 'official-download';
  }
  if (player.kind === 'embed') {
    const origin = originOf(record.url);
    if (origin && !context.canReadOrigin(origin)) return 'permission-required';
  }
  // A player without a source plays nothing yet, whatever other players on the page stream.
  if (player.started === false && !player.mediaSource) {
    return 'not-started';
  }
  // The stream is listed separately: it is what a Media Source player plays.
  const streams = context.records.filter((stream) => isStream(stream) && mayShow(record, stream));
  if (streams.some(isPlayableStream)) return 'stream';
  return streams.length > 0 ? 'stream-unavailable' : 'source-unavailable';
}

/** Most actionable first: what the user can change comes before what nobody can. */
const PLAYER_PRIORITY: PlayerStatus[] = [
  'permission-required',
  'not-started',
  'official-download',
  'protected',
  'stream-unavailable',
  'source-unavailable',
  'stream',
];

/** The most actionable of several player statuses; null when there is none. */
export function mostActionable(statuses: Iterable<PlayerStatus | null>): PlayerStatus | null {
  const found = new Set(statuses);
  return PLAYER_PRIORITY.find((status) => found.has(status)) ?? null;
}

/** One status that sums up the page. */
export function pageStatus(context: StatusContext): PageStatus {
  const records = context.records.filter((record) => !record.hidden);
  if (records.some(isPlayableStream)) return 'stream';
  const playable = records.filter(
    (record) =>
      !record.player &&
      record.category !== 'image' &&
      record.category !== 'subtitle' &&
      !record.likelyAd &&
      !record.partOf &&
      !isInterfaceSound(record),
  );
  if (playable.some((record) => record.capability === 'direct')) return 'media';
  if (playable.some((record) => record.unsupported?.code === 'encrypted')) return 'protected';
  const streams = records.filter(isStream);
  if (streams.some((record) => needsAccess(record.stream))) return 'permission-required';
  const status = mostActionable([
    ...records.map((record) => playerStatus(record, context)),
    streams.length > 0 ? 'stream-unavailable' : null,
  ]);
  if (status) return status;
  if (records.some((record) => record.player)) return 'player';
  return records.length > 0 ? 'media' : 'no-media';
}
