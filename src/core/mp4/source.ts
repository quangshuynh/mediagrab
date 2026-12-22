import type { Mp4Sample, Mp4TrackDescription, Mp4TrackKind } from './muxer';

/** Thrown when a stream cannot be put into an MP4 file without re-encoding it. */
export class RemuxError extends Error {
  constructor(
    message: string,
    readonly code: 'unsupported' | 'invalid' = 'unsupported',
  ) {
    super(message);
    this.name = 'RemuxError';
  }
}

export interface SourceTrack {
  kind: Mp4TrackKind;
  timescale: number;
}

export interface SampleChunk {
  /** Index of the track in its source's `tracks`. */
  track: number;
  samples: Mp4Sample[];
  /** The samples' data, back to back. */
  data: Uint8Array<ArrayBuffer>;
  /** Decode time of the first sample on the source clock, in seconds. Orders chunks of different sources. */
  time: number;
  /**
   * Ticks between the end of the track's previous chunk and this one. Its last
   * sample is held longer for them, or cut short when they are negative.
   */
  gap?: number;
}

/** Reads the samples of a downloaded stream in decode order, one chunk at a time. */
export interface ChunkSource {
  /** Tracks found so far; complete once `next()` has returned null. */
  readonly tracks: readonly SourceTrack[];
  /** Input bytes consumed so far. */
  readonly bytesRead: number;
  next(): Promise<SampleChunk | null>;
  /** How a track is described in the output; available once `next()` has returned null. */
  describe(track: number): Mp4TrackDescription;
}

/** Media time sanity limit: gaps longer than this are treated as timeline breaks. */
export const MAX_GAP_SECONDS = 5;
