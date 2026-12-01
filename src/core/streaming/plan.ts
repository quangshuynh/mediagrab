export interface ByteRange {
  offset: number;
  length: number;
}
export interface SegmentRef {
  url: string;
  byteRange: ByteRange | null;
}
export interface SegmentPlan {
  container: 'ts' | 'fmp4' | 'webm' | 'aac' | 'mp3' | 'vtt' | 'raw';
  extension: string;
  init: SegmentRef | null;
  segments: SegmentRef[];
  duration: number | null;
  estimatedSize: number | null;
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
