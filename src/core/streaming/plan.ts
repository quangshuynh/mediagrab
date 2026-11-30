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
