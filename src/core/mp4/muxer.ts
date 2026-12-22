import { box, ByteWriter, concatBytes, fourcc, fullBox, type Bytes } from './bytes';

/**
 * Writes a progressive (non-fragmented) MP4 file: `ftyp`, one `mdat` with the
 * sample data in the order it was added, then `moov` with the sample tables.
 *
 * The muxer never holds sample data: the caller appends each chunk's bytes to
 * the file right after registering it, so memory stays at one chunk. Only the
 * per-sample tables are kept (a few bytes per sample). When everything is
 * written, `finish()` returns the `moov` box to append and the `mdat` size to
 * patch into the header. Nothing is re-encoded.
 *
 * Each track starts at its own presentation time on the source clock. Edit
 * lists express that relative to the earliest track, so audio and video keep
 * their original alignment, and skip media before the first presented sample
 * (B-frame reordering delay, encoder priming).
 */

export interface Mp4Sample {
  /** Decode duration, in the track's timescale. */
  duration: number;
  size: number;
  /** Presentation minus decode time, in the track's timescale. */
  compositionOffset: number;
  sync: boolean;
}

export interface Mp4TrackDescription {
  /** The complete `stsd` box describing the codec (copied or built). */
  sampleDescription: Bytes;
  width: number;
  height: number;
  /** Presentation time of the first presented sample on the source clock, in seconds. */
  start: number;
  /** Media time (track timescale, from the first sample's decode time) presented first. */
  mediaTime: number;
}

export type Mp4TrackKind = 'video' | 'audio';

const MOVIE_TIMESCALE = 1000;
const FTYP = box(
  'ftyp',
  new ByteWriter()
    .bytes(fourcc('isom'))
    .u32(0x200)
    .bytes(fourcc('isom'))
    .bytes(fourcc('iso2'))
    .bytes(fourcc('mp41'))
    .done(),
);
const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];
const UINT32_MAX = 0xffffffff;
const INT32_MAX = 0x7fffffff;

class TrackTables {
  readonly durations: number[] = [];
  readonly sizes: number[] = [];
  readonly offsets: number[] = [];
  readonly syncSamples: number[] = [];
  readonly chunks: Array<{ offset: number; samples: number }> = [];
  description: Mp4TrackDescription | null = null;
  /** Sum of the decode durations so far. */
  mediaDuration = 0;
  /** Latest end of a sample's presentation (composition time plus duration). */
  presentationEnd = 0;

  constructor(
    readonly kind: Mp4TrackKind,
    readonly timescale: number,
  ) {}
}

export class Mp4Muxer {
  private readonly tracks: TrackTables[] = [];
  private position = 0;
  private dataStart = 0;

  /** The bytes that start the file: `ftyp` and a 64-bit `mdat` header. */
  header(): Bytes {
    const mdatHeader = new ByteWriter().u32(1).bytes(fourcc('mdat')).u64(0).done();
    const header = concatBytes([FTYP, mdatHeader]);
    this.dataStart = header.byteLength;
    this.position = header.byteLength;
    return header;
  }

  /** Offset of the 64-bit `mdat` size, patched by the caller after `finish()`. */
  get mdatSizeOffset(): number {
    return FTYP.byteLength + 8;
  }

  /** Bytes written so far, header included. */
  get size(): number {
    return this.position;
  }

  addTrack(kind: Mp4TrackKind, timescale: number): number {
    if (!Number.isInteger(timescale) || timescale <= 0) throw new Error('Invalid timescale.');
    this.tracks.push(new TrackTables(kind, timescale));
    return this.tracks.length - 1;
  }

  private track(index: number): TrackTables {
    const track = this.tracks[index];
    if (!track) throw new Error(`Unknown track ${index}.`);
    return track;
  }

  /**
   * Registers samples whose data the caller appends to the file next, in this
   * order. `gap` ticks lie between them and the samples before.
   */
  addChunk(trackIndex: number, samples: readonly Mp4Sample[], gap = 0): void {
    if (samples.length === 0) return;
    if (this.dataStart === 0) throw new Error('Write the header first.');
    const track = this.track(trackIndex);
    if (gap !== 0) this.stretchLastSample(track, Math.round(gap));
    track.chunks.push({ offset: this.position, samples: samples.length });
    for (const sample of samples) {
      const duration = Math.max(1, Math.round(sample.duration));
      const offset = Math.round(sample.compositionOffset);
      track.durations.push(duration);
      track.sizes.push(sample.size);
      track.offsets.push(offset);
      if (sample.sync) track.syncSamples.push(track.sizes.length);
      track.presentationEnd = Math.max(
        track.presentationEnd,
        track.mediaDuration + offset + duration,
      );
      track.mediaDuration += duration;
      this.position += sample.size;
    }
  }

  private stretchLastSample(track: TrackTables, ticks: number): void {
    const last = track.durations.length - 1;
    const before = track.durations[last];
    if (before === undefined) return;
    const duration = Math.max(1, before + ticks);
    track.durations[last] = duration;
    track.mediaDuration += duration - before;
    track.presentationEnd = Math.max(
      track.presentationEnd,
      track.mediaDuration + (track.offsets[last] ?? 0),
    );
  }

  describeTrack(trackIndex: number, description: Mp4TrackDescription): void {
    this.track(trackIndex).description = description;
  }

  /** The `moov` box to append after the data, and the `mdat` size for the header. */
  finish(): { moov: Bytes; mdatSize: Bytes } {
    // Video first, as most files have it; track IDs follow that order.
    const tracks = this.tracks
      .filter((track) => track.sizes.length > 0)
      .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'video' ? -1 : 1));
    if (tracks.length === 0) throw new Error('No samples were written.');
    const described = tracks.map((track) => {
      if (!track.description) throw new Error('A track was not described.');
      return { track, description: track.description };
    });
    const movieStart = Math.min(...described.map((entry) => entry.description.start));
    const traks = described.map(({ track, description }, index) =>
      this.trak(track, description, description.start - movieStart, index + 1),
    );
    const movieDuration = Math.max(...traks.map((entry) => entry.duration));
    const moov = box(
      'moov',
      this.mvhd(movieDuration, tracks.length + 1),
      ...traks.map((entry) => entry.box),
    );
    const mdatSize = new ByteWriter().u64(this.position - this.dataStart + 16).done();
    return { moov, mdatSize };
  }

  private mvhd(duration: number, nextTrackId: number): Bytes {
    const large = duration > UINT32_MAX;
    const writer = new ByteWriter();
    if (large) writer.u64(0).u64(0).u32(MOVIE_TIMESCALE).u64(duration);
    else writer.u32(0).u32(0).u32(MOVIE_TIMESCALE).u32(duration);
    writer.u32(0x00010000).u16(0x0100).zeros(10);
    for (const value of MATRIX) writer.u32(value);
    writer.zeros(24).u32(nextTrackId);
    return fullBox('mvhd', large ? 1 : 0, 0, writer.done());
  }

  private trak(
    track: TrackTables,
    description: Mp4TrackDescription,
    delay: number,
    id: number,
  ): { box: Bytes; duration: number } {
    const mediaDuration = track.mediaDuration;
    const end = Math.max(track.presentationEnd, 1);
    const mediaTime = Math.min(Math.max(0, Math.round(description.mediaTime)), end - 1);
    // Presentation runs from the first presented sample to the last one's end.
    const presented = end - mediaTime;
    const presentedMovie = Math.max(1, Math.round((presented / track.timescale) * MOVIE_TIMESCALE));
    const delayMovie = Math.max(0, Math.round(delay * MOVIE_TIMESCALE));
    const duration = delayMovie + presentedMovie;

    const entries: Array<[number, number]> = [];
    if (delayMovie > 0) entries.push([delayMovie, -1]);
    entries.push([presentedMovie, mediaTime]);
    const wide = duration > UINT32_MAX || mediaTime > INT32_MAX;
    const elst = this.edits(entries, wide);

    const largeHeader = duration > UINT32_MAX;
    const tkhd = new ByteWriter();
    if (largeHeader) tkhd.u64(0).u64(0).u32(id).u32(0).u64(duration);
    else tkhd.u32(0).u32(0).u32(id).u32(0).u32(duration);
    tkhd
      .zeros(8)
      .u16(0)
      .u16(0)
      .u16(track.kind === 'audio' ? 0x0100 : 0)
      .u16(0);
    for (const value of MATRIX) tkhd.u32(value);
    // 16.16 fixed point: the display size, which may be fractional.
    tkhd.u32(track.kind === 'video' ? Math.round(description.width * 0x10000) : 0);
    tkhd.u32(track.kind === 'video' ? Math.round(description.height * 0x10000) : 0);

    const largeMedia = mediaDuration > UINT32_MAX;
    const mdhd = new ByteWriter();
    if (largeMedia) mdhd.u64(0).u64(0).u32(track.timescale).u64(mediaDuration);
    else mdhd.u32(0).u32(0).u32(track.timescale).u32(mediaDuration);
    mdhd.u16(0x55c4).u16(0); // language "und"

    const handler = track.kind === 'video' ? 'vide' : 'soun';
    const hdlr = new ByteWriter()
      .u32(0)
      .bytes(fourcc(handler))
      .zeros(12)
      .bytes(new TextEncoder().encode(track.kind === 'video' ? 'VideoHandler\0' : 'SoundHandler\0'))
      .done();
    const mediaHeader =
      track.kind === 'video'
        ? fullBox('vmhd', 0, 1, new ByteWriter().zeros(8).done())
        : fullBox('smhd', 0, 0, new ByteWriter().zeros(4).done());
    const dinf = box(
      'dinf',
      fullBox('dref', 0, 0, new ByteWriter().u32(1).done(), fullBox('url ', 0, 1)),
    );

    return {
      duration,
      box: box(
        'trak',
        fullBox('tkhd', largeHeader ? 1 : 0, 3, tkhd.done()),
        box('edts', fullBox('elst', wide ? 1 : 0, 0, elst)),
        box(
          'mdia',
          fullBox('mdhd', largeMedia ? 1 : 0, 0, mdhd.done()),
          fullBox('hdlr', 0, 0, hdlr),
          box('minf', mediaHeader, dinf, this.stbl(track, description)),
        ),
      ),
    };
  }

  /** `elst` payload; an empty edit has media time -1 (all bits set when 64-bit). */
  private edits(entries: ReadonlyArray<[number, number]>, wide: boolean): Bytes {
    const writer = new ByteWriter().u32(entries.length);
    for (const [segment, time] of entries) {
      if (!wide) writer.u32(segment).i32(time);
      else if (time < 0) writer.u64(segment).u32(UINT32_MAX).u32(UINT32_MAX);
      else writer.u64(segment).u64(time);
      writer.u16(1).u16(0);
    }
    return writer.done();
  }

  private stbl(track: TrackTables, description: Mp4TrackDescription): Bytes {
    const parts: Bytes[] = [description.sampleDescription];

    const stts = new ByteWriter();
    const runs: Array<[number, number]> = [];
    for (const duration of track.durations) {
      const last = runs[runs.length - 1];
      if (last && last[1] === duration) last[0] += 1;
      else runs.push([1, duration]);
    }
    stts.u32(runs.length);
    for (const [count, duration] of runs) stts.u32(count).u32(duration);
    parts.push(fullBox('stts', 0, 0, stts.done()));

    if (track.offsets.some((offset) => offset !== 0)) {
      const signed = track.offsets.some((offset) => offset < 0);
      const ctts = new ByteWriter();
      const offsetRuns: Array<[number, number]> = [];
      for (const offset of track.offsets) {
        const last = offsetRuns[offsetRuns.length - 1];
        if (last && last[1] === offset) last[0] += 1;
        else offsetRuns.push([1, offset]);
      }
      ctts.u32(offsetRuns.length);
      for (const [count, offset] of offsetRuns) {
        ctts.u32(count);
        if (signed) ctts.i32(offset);
        else ctts.u32(offset);
      }
      parts.push(fullBox('ctts', signed ? 1 : 0, 0, ctts.done()));
    }

    if (track.kind === 'video' && track.syncSamples.length < track.sizes.length) {
      const stss = new ByteWriter().u32(track.syncSamples.length);
      for (const sample of track.syncSamples) stss.u32(sample);
      parts.push(fullBox('stss', 0, 0, stss.done()));
    }

    const stsc = new ByteWriter();
    const chunkRuns: Array<[number, number]> = [];
    track.chunks.forEach((chunk, index) => {
      const last = chunkRuns[chunkRuns.length - 1];
      if (!last || last[1] !== chunk.samples) chunkRuns.push([index + 1, chunk.samples]);
    });
    stsc.u32(chunkRuns.length);
    for (const [first, samples] of chunkRuns) stsc.u32(first).u32(samples).u32(1);
    parts.push(fullBox('stsc', 0, 0, stsc.done()));

    const stsz = new ByteWriter().u32(0).u32(track.sizes.length);
    for (const size of track.sizes) stsz.u32(size);
    parts.push(fullBox('stsz', 0, 0, stsz.done()));

    const large = track.chunks.some((chunk) => chunk.offset > UINT32_MAX);
    const chunkOffsets = new ByteWriter().u32(track.chunks.length);
    for (const chunk of track.chunks) {
      if (large) chunkOffsets.u64(chunk.offset);
      else chunkOffsets.u32(chunk.offset);
    }
    parts.push(fullBox(large ? 'co64' : 'stco', 0, 0, chunkOffsets.done()));

    return box('stbl', ...parts);
  }
}
