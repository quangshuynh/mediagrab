import { findBox, readBoxes, readU32, readU64, type Bytes } from './bytes';
import { Mp4Muxer, type Mp4TrackKind } from './muxer';
import { RemuxError, type ChunkSource } from './source';

/** Where the MP4 file is written: appends, plus one positional write at the end. */
export interface Mp4Sink {
  write(data: Bytes): Promise<void>;
  writeAt(position: number, data: Bytes): Promise<void>;
}

export interface RemuxOptions {
  signal?: AbortSignal;
  /** Input bytes consumed so far, across all sources. */
  onProgress?: (bytesRead: number) => void;
}

export interface RemuxResult {
  size: number;
  kinds: Mp4TrackKind[];
}

/**
 * Copies the samples of one or more sources (for example a video track and a
 * separate audio track) into a single MP4 file, interleaved by time. Nothing
 * is decoded or re-encoded; memory use is one chunk per source.
 */
export async function remuxToMp4(
  sources: readonly ChunkSource[],
  sink: Mp4Sink,
  options: RemuxOptions = {},
): Promise<RemuxResult> {
  const { signal, onProgress } = options;
  const muxer = new Mp4Muxer();
  await sink.write(muxer.header());
  const mapping = sources.map(() => new Map<number, number>());
  const kinds = new Set<Mp4TrackKind>();
  const progress = () => onProgress?.(sources.reduce((sum, source) => sum + source.bytesRead, 0));

  const pending = [];
  for (const source of sources) pending.push(await source.next());
  for (;;) {
    signal?.throwIfAborted();
    let pick = -1;
    for (const [index, chunk] of pending.entries()) {
      if (!chunk) continue;
      const best = pick >= 0 ? pending[pick] : null;
      if (!best || chunk.time < best.time) pick = index;
    }
    const source = sources[pick];
    const chunk = pending[pick];
    const tracks = mapping[pick];
    if (!source || !chunk || !tracks) break;

    let trackIndex = tracks.get(chunk.track);
    if (trackIndex === undefined) {
      const track = source.tracks[chunk.track];
      if (!track) throw new Error(`Unknown track ${chunk.track}.`);
      trackIndex = muxer.addTrack(track.kind, track.timescale);
      tracks.set(chunk.track, trackIndex);
      kinds.add(track.kind);
    }
    const size = chunk.samples.reduce((sum, sample) => sum + sample.size, 0);
    if (size !== chunk.data.byteLength) {
      throw new RemuxError('A chunk does not match its sample sizes.', 'invalid');
    }
    muxer.addChunk(trackIndex, chunk.samples, chunk.gap);
    await sink.write(chunk.data);
    progress();
    pending[pick] = await source.next();
  }

  for (const [index, source] of sources.entries()) {
    for (const [track, trackIndex] of mapping[index] ?? []) {
      muxer.describeTrack(trackIndex, source.describe(track));
    }
  }
  if (kinds.size === 0) throw new RemuxError('No audio or video was found.', 'invalid');
  const { moov, mdatSize } = muxer.finish();
  await sink.write(moov);
  await sink.writeAt(muxer.mdatSizeOffset, mdatSize);
  progress();
  return {
    size: muxer.size + moov.byteLength,
    kinds: (['video', 'audio'] as const).filter((kind) => kinds.has(kind)),
  };
}

export interface Mp4TrackSummary {
  kind: 'video' | 'audio' | 'other';
  /** Sample entry type, for example avc1 or mp4a. */
  codec: string;
  samples: number;
  /** Media duration in seconds. */
  duration: number;
  /** Display size from the track header (0 for audio). */
  width: number;
  height: number;
}

export interface Mp4Summary {
  /** Presentation duration in seconds. */
  duration: number;
  tracks: Mp4TrackSummary[];
}

function invalid(reason: string): RemuxError {
  return new RemuxError(`The MP4 file is not valid: ${reason}.`, 'invalid');
}

/**
 * Checks a progressive MP4 file's structure without reading its media: one
 * `mdat` and one `moov`, sample tables that agree with each other, and every
 * chunk inside the media data. Throws a RemuxError describing the first fault.
 */
export async function inspectMp4(blob: Blob): Promise<Mp4Summary> {
  const read = async (start: number, end: number) =>
    new Uint8Array(await blob.slice(start, end).arrayBuffer());
  let position = 0;
  let first = true;
  let moov: Bytes | null = null;
  let mdat: { start: number; end: number } | null = null;
  while (position < blob.size) {
    const head = await read(position, Math.min(position + 16, blob.size));
    if (head.byteLength < 8) throw invalid('it ends inside a box header');
    let size = readU32(head, 0);
    const type = String.fromCharCode(...head.subarray(4, 8));
    let header = 8;
    if (size === 1) {
      size = readU64(head, 8);
      header = 16;
    } else if (size === 0) size = blob.size - position;
    if (size < header || position + size > blob.size) throw invalid(`the ${type} box is cut off`);
    if (first && type !== 'ftyp') throw invalid('it does not start with a file type box');
    first = false;
    if (type === 'moov') {
      if (moov) throw invalid('it has two movie boxes');
      moov = await read(position, position + size);
    } else if (type === 'mdat') {
      if (mdat) throw invalid('it has two media data boxes');
      mdat = { start: position + header, end: position + size };
    }
    position += size;
  }
  if (!moov) throw invalid('it has no movie box');
  if (!mdat) throw invalid('it has no media data');

  const mvhd = findBox(moov, ['moov', 'mvhd']);
  if (!mvhd) throw invalid('it has no movie header');
  const large = moov[mvhd.payload] === 1;
  const movieTimescale = readU32(moov, mvhd.payload + (large ? 20 : 12));
  const movieDuration = large ? readU64(moov, mvhd.payload + 24) : readU32(moov, mvhd.payload + 16);
  const moovBox = findBox(moov, ['moov']);
  const tracks: Mp4TrackSummary[] = [];
  for (const trak of moovBox ? readBoxes(moov, moovBox.payload, moovBox.end) : []) {
    if (trak.type !== 'trak') continue;
    const box = (path: string[]) => {
      const found = findBox(moov, path, trak.payload, trak.end);
      if (!found) throw invalid(`a track has no ${path.at(-1) ?? 'box'}`);
      return found;
    };
    const stbl = ['mdia', 'minf', 'stbl'];
    const tkhd = box(['tkhd']);
    const mdhd = box(['mdia', 'mdhd']);
    const hdlr = box(['mdia', 'hdlr']);
    const stsd = box([...stbl, 'stsd']);
    const stts = box([...stbl, 'stts']);
    const stsc = box([...stbl, 'stsc']);
    const stsz = box([...stbl, 'stsz']);
    const chunkBox =
      findBox(moov, [...stbl, 'stco'], trak.payload, trak.end) ??
      findBox(moov, [...stbl, 'co64'], trak.payload, trak.end);
    if (!chunkBox) throw invalid('a track has no chunk offsets');

    const mdhdLarge = moov[mdhd.payload] === 1;
    const timescale = readU32(moov, mdhd.payload + (mdhdLarge ? 20 : 12));
    const mediaDuration = mdhdLarge
      ? readU64(moov, mdhd.payload + 24)
      : readU32(moov, mdhd.payload + 16);
    if (timescale === 0) throw invalid('a track has no timescale');

    let sttsSamples = 0;
    let sttsDuration = 0;
    const sttsCount = readU32(moov, stts.payload + 4);
    for (let index = 0; index < sttsCount; index++) {
      const count = readU32(moov, stts.payload + 8 + index * 8);
      sttsSamples += count;
      sttsDuration += count * readU32(moov, stts.payload + 12 + index * 8);
    }

    const uniformSize = readU32(moov, stsz.payload + 4);
    const sampleCount = readU32(moov, stsz.payload + 8);
    const sizeOf = (sample: number) => uniformSize || readU32(moov, stsz.payload + 12 + sample * 4);
    if (sttsSamples !== sampleCount) throw invalid('a track has mismatched sample counts');
    if (sttsDuration !== mediaDuration) throw invalid('a track has a wrong duration');

    const co64 = chunkBox.type === 'co64';
    const chunkCount = readU32(moov, chunkBox.payload + 4);
    const offsetOf = (chunk: number) =>
      co64
        ? readU64(moov, chunkBox.payload + 8 + chunk * 8)
        : readU32(moov, chunkBox.payload + 8 + chunk * 4);
    const runs: Array<{ first: number; samples: number }> = [];
    const stscCount = readU32(moov, stsc.payload + 4);
    for (let index = 0; index < stscCount; index++) {
      runs.push({
        first: readU32(moov, stsc.payload + 8 + index * 12),
        samples: readU32(moov, stsc.payload + 12 + index * 12),
      });
    }
    let sample = 0;
    let runIndex = 0;
    for (let chunk = 0; chunk < chunkCount; chunk++) {
      while ((runs[runIndex + 1]?.first ?? Infinity) <= chunk + 1) runIndex += 1;
      const run = runs[runIndex];
      if (!run || run.first > chunk + 1) throw invalid('a chunk has no sample count');
      let end = offsetOf(chunk);
      if (end < mdat.start) throw invalid('a chunk starts outside the media data');
      for (let index = 0; index < run.samples; index++) end += sizeOf(sample++);
      if (end > mdat.end) throw invalid('a chunk ends outside the media data');
    }
    if (sample !== sampleCount) throw invalid('the chunks do not hold every sample');

    const handler = String.fromCharCode(...moov.subarray(hdlr.payload + 8, hdlr.payload + 12));
    tracks.push({
      kind: handler === 'vide' ? 'video' : handler === 'soun' ? 'audio' : 'other',
      codec: String.fromCharCode(...moov.subarray(stsd.payload + 12, stsd.payload + 16)),
      samples: sampleCount,
      duration: mediaDuration / timescale,
      width: readU32(moov, tkhd.end - 8) / 0x10000,
      height: readU32(moov, tkhd.end - 4) / 0x10000,
    });
  }
  if (tracks.length === 0) throw invalid('it has no tracks');
  return { duration: movieTimescale ? movieDuration / movieTimescale : 0, tracks };
}
