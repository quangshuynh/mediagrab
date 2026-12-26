import type { DetectionMethod, DomSource, SubtitleInfo } from './types';

/** Player state reported for embedded frames and media elements without a visible file. */
export interface CandidatePlayer {
  started: boolean | null;
  encrypted: boolean;
  mediaSource: boolean;
  audio: boolean;
}

/** A srcset or <picture> alternative reported by the DOM detector. */
export interface CandidateVariant {
  url: string;
  width: number | null;
  density: number | null;
  mime: string | null;
}

/**
 * A raw, untrusted observation of a possible media resource. Produced by the
 * DOM detector, resource timing observer or network observer, then turned into
 * a `MediaRecord` by the classification pipeline.
 */
export interface MediaCandidate {
  url: string;
  method: DetectionMethod;
  domSource: DomSource | null;
  /** MIME type from a `type` attribute or a response header. */
  mimeHint: string | null;
  /** True when `mimeHint` came from an HTTP response header. */
  mimeFromHeader: boolean;
  /** Total resource size in bytes when known exactly. */
  size: number | null;
  contentDisposition: string | null;
  /** webRequest resource type (`media`, `xmlhttprequest`, `other`, ...). */
  requestType: string | null;
  /** The response covered only part of the resource (HTTP 206). */
  partialResponse: boolean;
  width: number | null;
  height: number | null;
  duration: number | null;
  title: string | null;
  thumbnailUrl: string | null;
  frameUrl: string | null;
  track: SubtitleInfo | null;
  variants: CandidateVariant[];
  /** The element sits inside an advertisement-like container. */
  adHint: boolean;
  /** This image is a thumbnail that links to the given (larger) media URL. */
  thumbnailOf: string | null;
  /** The document that shows or requested it, when known. */
  documentId: string | null;
  /** When it was requested (ms since the epoch), if that is known. */
  requestedAt: number | null;
  /** When it was requested for what was loaded with it last, if that was later. */
  requestedAgainAt: number | null;
  /** Identifies the media element within its document (players, their sources and streams). */
  elementKey: string | null;
  /** Counts what that element has played. */
  play: number | null;
  /** What did not ask for this playlist (see `MediaRecord.notFor`). */
  notFor: Array<{ element: string; play: number }>;
  /** The element plays as previews do. Null when no media element shows it. */
  preview: boolean | null;
  /** It was on the page before its current route began. Null when that is not known. */
  inherited: boolean | null;
  /** Set when the observation is a player rather than a media resource. */
  player: CandidatePlayer | null;
}

export function emptyCandidate(url: string, method: DetectionMethod): MediaCandidate {
  return {
    url,
    method,
    domSource: null,
    mimeHint: null,
    mimeFromHeader: false,
    size: null,
    contentDisposition: null,
    requestType: null,
    partialResponse: false,
    width: null,
    height: null,
    duration: null,
    title: null,
    thumbnailUrl: null,
    frameUrl: null,
    track: null,
    variants: [],
    adHint: false,
    thumbnailOf: null,
    documentId: null,
    requestedAt: null,
    requestedAgainAt: null,
    elementKey: null,
    play: null,
    notFor: [],
    preview: null,
    inherited: null,
    player: null,
  };
}
