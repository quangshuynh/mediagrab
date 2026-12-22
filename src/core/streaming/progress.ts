/** What is known about the size of a track while it is being fetched. */
export interface TrackProgress {
  /** From the bit rate in the manifest, which is often a peak value. */
  estimate: number | null;
  /** Stated by the server for a track that is a single file. */
  size: number | null;
  segments: number;
  segmentsDone: number;
  /** Bytes of the finished segments. */
  bytesDone: number;
}

/** From this many segments on, their average size says more than the manifest. */
const MEASURED_SEGMENTS = 3;

/** How many bytes the tracks will have together, as far as this can be told. */
export function expectedBytes(tracks: TrackProgress[]): number | null {
  let total = 0;
  for (const { estimate, size, segments, segmentsDone, bytesDone } of tracks) {
    const measured = segmentsDone >= Math.min(MEASURED_SEGMENTS, segments);
    const expected =
      size ?? (measured && segmentsDone > 0 ? (bytesDone / segmentsDone) * segments : estimate);
    if (expected == null) return null;
    total += expected;
  }
  return Math.round(total);
}
