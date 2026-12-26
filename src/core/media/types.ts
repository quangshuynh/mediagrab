import type { ProviderId } from './providers';

/**
 * MediaGrab's media data model.
 *
 * Unknown values are always `null`; the UI renders them as "Unknown". Nothing
 * in this model is guessed: estimates are explicitly flagged (`sizeIsEstimate`).
 */

export const MEDIA_CATEGORIES = ['video', 'audio', 'image', 'subtitle', 'stream'] as const;
export type MediaCategory = (typeof MEDIA_CATEGORIES)[number];

/** How a media reference was found. */
export type DetectionMethod = 'dom' | 'network' | 'resource-timing';

/** The kind of DOM reference that pointed at the media. */
export const DOM_SOURCES = [
  'video',
  'audio',
  /** Named for a media element, in which a script plays it. */
  'source',
  'img',
  'picture',
  'lazy',
  'track',
  'link',
  'meta',
  'embed',
  /** An <iframe> that embeds a video player. */
  'iframe',
] as const;
export type DomSource = (typeof DOM_SOURCES)[number];
/** Media elements that load what they were found with themselves. */
export const LOADED_SOURCES: ReadonlySet<DomSource> = new Set(['video', 'audio']);
/** The same, and those in which a script plays it. */
export const PLAYED_SOURCES: ReadonlySet<DomSource> = new Set([...LOADED_SOURCES, 'source']);

export type StreamProtocol = 'hls' | 'dash';

/** Whether and how a record can be downloaded. */
export type Capability = 'direct' | 'stream' | 'none';

export type UnsupportedCode =
  | 'blob-url'
  | 'data-url-too-large'
  | 'encrypted'
  | 'live-stream'
  | 'segmented-playback'
  | 'unsupported-stream-format'
  | 'unsupported-manifest'
  | 'empty-stream'
  /** The platform offers downloads only through its own tools. */
  | 'official-download'
  /** A player embedded from another site whose media MediaGrab cannot see. */
  | 'embedded-player'
  /** A player that has not loaded any media yet. */
  | 'player-not-started';

/** Why something that a page names or loads is not listed at all. */
export type RejectionReason =
  | 'not-media'
  | 'ambiguous-extension'
  | 'unknown-format'
  | 'scheme'
  | 'blob'
  | 'data-mime'
  | 'official-platform'
  | 'player-without-element'
  | 'not-a-player'
  | 'stream-part'
  | 'tracking-pixel'
  | 'piece-of-image';

/** How often each reason applied. */
export type Rejections = Partial<Record<RejectionReason, number>>;

export interface UnsupportedInfo {
  code: UnsupportedCode;
  message: string;
}

export interface QualityVariant {
  id: string;
  url: string;
  label: string;
  width: number | null;
  height: number | null;
  bitrate: number | null;
  mime: string | null;
  codecs: string | null;
}

export interface SubtitleInfo {
  kind: string | null;
  language: string | null;
  label: string | null;
}

export type StreamAnalysisState = 'pending' | 'analyzing' | 'ready' | 'failed' | 'unsupported';

export interface StreamRendition {
  id: string;
  type: 'video' | 'audio' | 'subtitle';
  label: string;
  /** Media playlist URL (HLS) or representation id (DASH). */
  uri: string;
  width: number | null;
  height: number | null;
  bitrate: number | null;
  codecs: string | null;
  mime: string | null;
  language: string | null;
  /** HLS variants that already contain audio do not need a separate audio track. */
  hasMuxedAudio: boolean;
  audioGroupId: string | null;
  estimatedSize: number | null;
  /** Marked as the default rendition by the manifest. */
  isDefault: boolean;
}

export interface StreamAnalysis {
  protocol: StreamProtocol;
  live: boolean;
  encrypted: boolean;
  encryption: string | null;
  duration: number | null;
  video: StreamRendition[];
  audio: StreamRendition[];
  subtitles: StreamRendition[];
  /** Addresses of playlists that hold only still pictures, for fast seeking. */
  previews?: string[];
}

/** Why a stream could not be read. */
export const STREAM_FAILURE_REASONS = [
  /** MediaGrab has no access to the server, so the browser withholds the answer. */
  'permission',
  /** The server answered that it does not give this out. */
  'refused',
  /** The address says that it worked only until a time that has passed. */
  'expired',
  'not-found',
  'rate-limited',
  'server-error',
  'timeout',
  'network',
  /** The answer is no manifest, or a broken one. */
  'invalid',
  /** MediaGrab's own reader of streams did not work. Nothing is known about the stream. */
  'internal',
] as const;
export type StreamFailureReason = (typeof STREAM_FAILURE_REASONS)[number];

export interface StreamFailure {
  reason: StreamFailureReason;
  /** HTTP status of the answer; null when there was none. */
  status: number | null;
  /** Origin of the request that failed: the manifest's, or that of a playlist it names. */
  origin: string | null;
  /** Whether MediaGrab had access to that origin. */
  access: boolean;
  at: number;
}

export interface StreamInfo {
  protocol: StreamProtocol;
  state: StreamAnalysisState;
  error: string | null;
  /** Set while the state is "failed". */
  failure?: StreamFailure | null;
  /** Not checked by itself, because the server refused other streams of the page. */
  deferred?: boolean;
  analysis: StreamAnalysis | null;
  /** Segment requests attributed to this stream by the network observer. */
  observedSegments: number;
}

/**
 * A video or audio player whose media file is not directly visible: an
 * embedded player frame, or a media element that plays through Media Source
 * Extensions or has not loaded anything yet. Players are listed to explain
 * what MediaGrab can and cannot do; they are never downloaded themselves.
 */
export interface PlayerDetails {
  kind: 'embed' | 'element';
  /** The provider's public page for the video, when the embed address names it. */
  watchUrl: string | null;
  videoId: string | null;
  /** Playback has begun. Null when MediaGrab cannot tell (embedded frames). */
  started: boolean | null;
  /** The element uses Encrypted Media Extensions (DRM). */
  encrypted: boolean;
  /** The element plays through Media Source Extensions (a blob: address). */
  mediaSource: boolean;
  /** The title comes from the page (a label or attribute), not a generic name. */
  titleFromPage: boolean;
  /** Of an embedded player: its own frame calls the video so, not the page around it. */
  titleFromFrame?: boolean;
  /** When it went on to this video from another one (ms since the epoch). */
  wentOnAt?: number;
  /** When its title last gave way to another one from the same source (ms since the epoch). */
  renamedAt?: number;
}

/** The player that shows a stream, as far as the page lets MediaGrab tell. */
export interface PlayerLink {
  /** Ids of player records: the one that shows the stream, or all that may. */
  players: string[];
  /**
   * How MediaGrab knows: the page ties the two together, they are equally long,
   * or there is no other player and no other stream. Null while it does not know.
   */
  by: 'page' | 'length' | 'only' | null;
  /** What the player showed then. With something else it has gone on to the next video. */
  content: string | null;
  /** The stream took its title from the player. */
  named: boolean;
  /** It counts as an advertisement only because its player does. */
  ad: boolean;
}

/** A playlist that is probably a quality or track of another stream. */
export interface StreamPart {
  /** Id of that stream; null when it may belong to several. */
  stream: string | null;
}

/** Page-level metadata that a page exposes explicitly (never inferred). */
export interface PageMeta {
  siteName: string | null;
  author: string | null;
  publisher: string | null;
  license: string | null;
  licenseUrl: string | null;
}

export interface MediaRecord {
  /** Stable id within a tab: derived from tab id and canonical key. */
  id: string;
  /** Canonical deduplication key. */
  key: string;
  tabId: number;
  /** Identifies the page (navigation) this record belongs to. */
  pageKey: string;
  pageUrl: string;
  pageTitle: string;
  frameUrl: string | null;
  url: string;
  category: MediaCategory;
  mime: string | null;
  container: string | null;
  codecs: string | null;
  width: number | null;
  height: number | null;
  /** Seconds. */
  duration: number | null;
  /** Bytes. */
  size: number | null;
  sizeIsEstimate: boolean;
  /** Bits per second. */
  bitrate: number | null;
  methods: DetectionMethod[];
  domSources: DomSource[];
  detectedAt: number;
  lastSeenAt: number;
  capability: Capability;
  unsupported: UnsupportedInfo | null;
  thumbnailUrl: string | null;
  title: string | null;
  filename: string;
  variants: QualityVariant[];
  likelyAd: boolean;
  /** Set when this image is only a thumbnail linking to a larger image. */
  thumbnailOf: string | null;
  subtitle: SubtitleInfo | null;
  stream: StreamInfo | null;
  live: boolean | null;
  hidden: boolean;
  /** Higher values came from more trustworthy evidence (headers > hints > extension). */
  confidence: number;
  /** The platform that hosts or plays this media, when its address says so. */
  provider: ProviderId | null;
  /** Set for players (see `PlayerDetails`); null for media resources. */
  player: PlayerDetails | null;
  /** Only scripts of the page asked for this file, as a streaming player does for its pieces. */
  scripted?: boolean;
  /** The document that showed or requested it, when known. */
  documentId?: string | null;
  /** When the page first asked for it (ms since the epoch). MediaGrab may learn of it later. */
  requestedAt?: number | null;
  /** When it asked for it for what it shows now, if that was later: pages may come back to it. */
  requestedAgainAt?: number | null;
  /**
   * What a media element of the page plays: the player, its stream or files and
   * its subtitles share this until the element goes on to something else.
   */
  playback?: string | null;
  /** The same of other elements that play this file, and of what the element played before. */
  playedAlso?: string[];
  /** Playlists: what did not ask for it (see `playback`), as it had all of its video by then. */
  notFor?: string[];
  /** It plays without sound and controls, over and over or on a link, as previews do. */
  preview?: boolean;
  /** Streams: the player that shows it, or the players that may. */
  shownBy?: PlayerLink | null;
  /** Streams: this is probably not a video of its own. */
  partOf?: StreamPart | null;
  /**
   * It was on the page before the route changed, and may be about to leave it.
   * Null while only requests tell of it, which do not say so.
   */
  inherited?: boolean | null;
}
