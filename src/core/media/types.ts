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
  'source',
  'img',
  'picture',
  'lazy',
  'track',
  'link',
  'meta',
  'embed',
] as const;
export type DomSource = (typeof DOM_SOURCES)[number];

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
  | 'empty-stream';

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
}

export interface StreamInfo {
  protocol: StreamProtocol;
  state: StreamAnalysisState;
  error: string | null;
  analysis: StreamAnalysis | null;
  /** Segment requests attributed to this stream by the network observer. */
  observedSegments: number;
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
}
