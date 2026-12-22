export interface ByteRange {
  offset: number;
  length: number;
}
export interface SegmentRef {
  url: string;
  byteRange: ByteRange | null;
  /** Starts a new timeline (HLS discontinuity): timestamps may jump here. */
  discontinuity?: boolean;
}
export interface SegmentPlan {
  container: 'ts' | 'fmp4' | 'webm' | 'aac' | 'mp3' | 'vtt' | 'raw';
  extension: string;
  init: SegmentRef | null;
  segments: SegmentRef[];
  /** Time on the media's own clock, in seconds, at which the presentation starts. */
  timeOffset: number;
  duration: number | null;
  estimatedSize: number | null;
}

/**
 * Whether the audio and video tracks of a download can be copied into one MP4
 * file: a transport stream (remuxed), or separate video and audio tracks that
 * are both transport streams or both fragmented MP4 (merged). A single
 * fragmented MP4 track is already an MP4 file.
 */
export function remuxable(containers: ReadonlyArray<SegmentPlan['container']>): boolean {
  const [first, second, ...rest] = containers;
  if (rest.length > 0 || !first) return false;
  if (!second) return first === 'ts';
  return first === second && (first === 'ts' || first === 'fmp4');
}

/**
 * Media type of an assembled output. Downloads of blobs take their type from
 * here; without it the browser guesses from the temporary file name and may
 * rename the file (for example .ts, which some systems map to text).
 */
export function outputMime(
  plan: SegmentPlan,
  role: 'video' | 'audio' | 'subtitle' | 'muxed',
): string {
  switch (plan.container) {
    case 'ts':
      return 'video/mp2t';
    case 'fmp4':
      return role === 'audio' ? 'audio/mp4' : 'video/mp4';
    case 'webm':
      return role === 'audio' ? 'audio/webm' : 'video/webm';
    case 'aac':
      return 'audio/aac';
    case 'mp3':
      return 'audio/mpeg';
    case 'vtt':
      return 'text/vtt';
    case 'raw':
      return plan.extension === 'ttml' ? 'application/ttml+xml' : 'application/octet-stream';
  }
}
