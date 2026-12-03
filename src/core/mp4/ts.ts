import { concatBytes, type Bytes } from './bytes';
import {
  aacSampleDescription,
  avcSampleDescription,
  NAL_AUD,
  NAL_IDR,
  NAL_PPS,
  NAL_SPS,
  nalType,
  parseAdtsHeader,
  parseSps,
  splitNalUnits,
  type AdtsHeader,
  type SpsInfo,
} from './codecs';
import type { Mp4Sample, Mp4TrackDescription, Mp4TrackKind } from './muxer';
import {
  MAX_GAP_SECONDS,
  RemuxError,
  type ChunkSource,
  type SampleChunk,
  type SourceTrack,
} from './source';

/**
 * Reads H.264 video and AAC audio from an MPEG transport stream (the usual
 * HLS segment format) as MP4 samples, without decoding them.
 *
 * Video access units become length-prefixed NAL units and audio loses its
 * ADTS headers; parameter sets and the audio configuration move to the
 * sample descriptions. Any other codec, scrambled data or a layout change
 * raises a RemuxError so the caller can keep the original file instead.
 *
 * Timing comes from the PES timestamps (90 kHz). Timeline breaks (HLS
 * discontinuities, given as byte offsets, or implausible jumps) do not turn
 * into gaps: the track simply continues.
 */

const PACKET_SIZE = 188;
const SYNC_BYTE = 0x47;
const PACKETS_PER_READ = 4096;
const CLOCK = 90_000;
const WRAP = 2 ** 33;
const DEFAULT_FRAME_DURATION = 3000; // 30 fps until the stream says otherwise
const AAC_FRAME_SAMPLES = 1024;
const NAL_FILLER = 12;

const STREAM_H264 = 0x1b;
const STREAM_AAC = 0x0f;
/** Timed metadata (ID3) and ad markers (SCTE-35) carry no audio or video. */
const IGNORED_STREAMS = new Set([0x15, 0x86]);
const VIDEO_STREAMS = new Set([0x01, 0x02, 0x1b, 0x24]);
const AUDIO_STREAMS = new Set([0x03, 0x04, 0x0f, 0x11, 0x81, 0x87]);
const STREAM_NAMES: Record<number, string> = {
  0x01: 'MPEG-1 video',
  0x02: 'MPEG-2 video',
  0x03: 'MPEG-1 audio',
  0x04: 'MPEG-2 audio',
  0x06: 'private data',
  0x11: 'LATM AAC audio',
  0x24: 'HEVC video',
  0x81: 'AC-3 audio',
  0x87: 'E-AC-3 audio',
};

function streamName(type: number): string {
  return STREAM_NAMES[type] ?? `stream type 0x${type.toString(16).padStart(2, '0')}`;
}

/** Reads a 33-bit PES timestamp (PTS or DTS) at `offset`. */
function readTimestamp(data: Uint8Array, offset: number): number {
  const b0 = data[offset] ?? 0;
  const b1 = data[offset + 1] ?? 0;
  const b2 = data[offset + 2] ?? 0;
  const b3 = data[offset + 3] ?? 0;
  const b4 = data[offset + 4] ?? 0;
  return (b0 & 0x0e) * 536870912 + b1 * 4194304 + (b2 & 0xfe) * 16384 + b3 * 128 + (b4 >> 1);
}

/** The value of the 33-bit timestamp `raw` closest to `reference`, across wrap-arounds. */
export function unwrapTimestamp(raw: number, reference: number): number {
  return raw + Math.round((reference - raw) / WRAP) * WRAP;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let index = 0; index < a.byteLength; index++) if (a[index] !== b[index]) return false;
  return true;
}

interface HeldSample {
  data: Bytes;
  duration: number;
  compositionOffset: number;
  sync: boolean;
}

/** Collects one track's samples for the chunk being read. */
abstract class TrackBuilder {
  abstract readonly kind: Mp4TrackKind;
  /** Set once the first sample is known. */
  timescale = 0;
  /** Decode time of the first sample on the source clock, in seconds. */
  protected firstDecode = 0;
  /** A timeline break happened before the next sample. */
  breakPending = false;
  private emitted = 0;
  private readonly samples: Mp4Sample[] = [];
  private readonly parts: Bytes[] = [];
  private chunkTime = 0;

  protected emit(sample: HeldSample): void {
    if (this.samples.length === 0) {
      this.chunkTime = this.firstDecode + this.emitted / this.timescale;
    }
    this.samples.push({
      duration: sample.duration,
      size: sample.data.byteLength,
      compositionOffset: sample.compositionOffset,
      sync: sample.sync,
    });
    this.parts.push(sample.data);
    this.emitted += sample.duration;
  }

  take(): Omit<SampleChunk, 'track'> | null {
    if (this.samples.length === 0) return null;
    return {
      samples: this.samples.splice(0),
      data: concatBytes(this.parts.splice(0)),
      time: this.chunkTime,
    };
  }

  abstract finish(): void;
  abstract describe(): Mp4TrackDescription;
}

type Unwrap = (raw: number, previous: number | null) => number;

class VideoBuilder extends TrackBuilder {
  readonly kind = 'video';
  /** Parameter sets for the sample entry, and the display size (pixel aspect ratio applied). */
  private config: { sps: Bytes; pps: Bytes; width: number; height: number } | null = null;
  private candidateSps: Bytes | null = null;
  private candidatePps: Bytes | null = null;
  /** Parameter sets that differ from the sample entry stay in the samples (avc3). */
  private inBand = false;
  private held: (HeldSample & { dts: number }) | null = null;
  private lastDts: number | null = null;
  private lastDuration = DEFAULT_FRAME_DURATION;
  private first: { dts: number; pts: number } | null = null;

  constructor(private readonly unwrap: Unwrap) {
    super();
    this.timescale = CLOCK;
  }

  push(payload: Uint8Array, rawPts: number | null, rawDts: number | null): void {
    const units = splitNalUnits(payload);
    let idr = false;
    let slices = false;
    for (const unit of units) {
      const type = nalType(unit);
      if (type === NAL_IDR) idr = true;
      if (type >= 1 && type <= 5) slices = true;
      if (!this.config) {
        if (type === NAL_SPS) this.candidateSps = unit.slice();
        else if (type === NAL_PPS) this.candidatePps = unit.slice();
      }
    }
    if (!this.config) {
      // Frames before the first IDR picture cannot be decoded on their own.
      if (!idr || !this.candidateSps || !this.candidatePps) return;
      let info: SpsInfo;
      try {
        info = parseSps(this.candidateSps);
      } catch {
        throw new RemuxError('The video parameter set could not be read.', 'invalid');
      }
      this.config = {
        sps: this.candidateSps,
        pps: this.candidatePps,
        width: (info.width * info.sarWidth) / info.sarHeight,
        height: info.height,
      };
    }
    if (!slices) return;

    const kept: Uint8Array[] = [];
    let size = 0;
    for (const unit of units) {
      const type = nalType(unit);
      if (type === NAL_AUD || type === NAL_FILLER) continue;
      if (type === NAL_SPS || type === NAL_PPS) {
        if (!this.inBand && (sameBytes(unit, this.config.sps) || sameBytes(unit, this.config.pps)))
          continue;
        this.inBand = true;
      }
      kept.push(unit);
      size += 4 + unit.byteLength;
    }
    const data = new Uint8Array(size);
    const view = new DataView(data.buffer);
    let offset = 0;
    for (const unit of kept) {
      view.setUint32(offset, unit.byteLength);
      data.set(unit, offset + 4);
      offset += 4 + unit.byteLength;
    }

    let dts: number;
    let pts: number;
    if (rawPts == null) {
      if (this.lastDts == null) return;
      dts = this.lastDts + this.lastDuration;
      pts = dts;
    } else {
      dts = this.unwrap(rawDts ?? rawPts, this.lastDts);
      pts = unwrapTimestamp(rawPts, dts);
    }
    if (!this.first) {
      this.first = { dts, pts };
      this.firstDecode = dts / CLOCK;
    }
    if (this.held) {
      let duration = dts - this.held.dts;
      if (this.breakPending || duration <= 0 || duration > MAX_GAP_SECONDS * CLOCK) {
        duration = this.lastDuration;
      } else {
        this.lastDuration = duration;
      }
      this.emit({ ...this.held, duration });
    }
    this.breakPending = false;
    this.held = { data, dts, duration: 0, compositionOffset: pts - dts, sync: idr };
    this.lastDts = dts;
  }

  finish(): void {
    if (this.held) this.emit({ ...this.held, duration: this.lastDuration });
    this.held = null;
  }

  describe(): Mp4TrackDescription {
    if (!this.config || !this.first) throw new RemuxError('The stream has no video frames.');
    return {
      sampleDescription: avcSampleDescription(
        this.config.sps,
        this.config.pps,
        this.inBand ? 'avc3' : 'avc1',
      ),
      width: this.config.width,
      height: this.config.height,
      start: this.first.pts / CLOCK,
      mediaTime: Math.max(0, this.first.pts - this.first.dts),
    };
  }
}

class AudioBuilder extends TrackBuilder {
  readonly kind = 'audio';
  private config: AdtsHeader | null = null;
  private leftover: Bytes = new Uint8Array(0);
  private held: HeldSample | null = null;
  /** Samples added so far, including gaps that were kept. */
  private clock = 0;
  /** Source time (90 kHz) of the first sample. */
  private anchor: number | null = null;
  private lastPts: number | null = null;

  constructor(private readonly unwrap: Unwrap) {
    super();
  }

  push(payload: Uint8Array, rawPts: number | null): void {
    const carried = this.leftover.byteLength;
    const data: Bytes = carried > 0 ? concatBytes([this.leftover, payload]) : payload.slice();
    let offset = 0;
    let aligned = false;
    while (offset + 7 <= data.byteLength) {
      const header = parseAdtsHeader(data, offset);
      if (!header) {
        offset += 1;
        continue;
      }
      if (offset + header.frameLength > data.byteLength) break;
      this.checkConfig(header);
      // The PES timestamp belongs to the first frame that starts in this PES.
      if (!aligned && offset >= carried && rawPts != null) {
        this.align(rawPts);
        aligned = true;
      }
      this.add(data.slice(offset + header.headerLength, offset + header.frameLength));
      offset += header.frameLength;
    }
    this.leftover = data.slice(offset);
  }

  /** Drops a frame cut by a timeline break. */
  dropPartialFrame(): void {
    this.leftover = new Uint8Array(0);
  }

  private checkConfig(header: AdtsHeader): void {
    if (header.blocks !== 1) {
      throw new RemuxError('The audio packs several AAC blocks per frame, which MP4 cannot hold.');
    }
    if (!this.config) {
      if (header.channels === 0) {
        throw new RemuxError('The audio describes its channels in-band, which MP4 cannot hold.');
      }
      this.config = header;
      this.timescale = header.sampleRate;
      return;
    }
    if (
      header.sampleRate !== this.config.sampleRate ||
      header.channels !== this.config.channels ||
      header.objectType !== this.config.objectType
    ) {
      throw new RemuxError('The audio format changes mid-way, which one MP4 track cannot hold.');
    }
  }

  private align(rawPts: number): void {
    const rate = this.timescale;
    const pts = this.unwrap(rawPts, this.lastPts);
    this.lastPts = pts;
    if (this.anchor == null) {
      this.anchor = pts;
      this.firstDecode = pts / CLOCK;
      this.breakPending = false;
      return;
    }
    const expected = this.anchor + (this.clock * CLOCK) / rate;
    const gap = ((pts - expected) * rate) / CLOCK;
    if (this.breakPending || gap < -AAC_FRAME_SAMPLES || gap > MAX_GAP_SECONDS * rate) {
      // A new timeline: continue right after the previous frame.
      this.anchor = pts - (this.clock * CLOCK) / rate;
    } else if (gap >= AAC_FRAME_SAMPLES / 2 && this.held) {
      // A real gap: hold the previous frame for longer so later audio stays in sync.
      const extra = Math.round(gap);
      this.held.duration += extra;
      this.clock += extra;
    }
    this.breakPending = false;
  }

  private add(frame: Bytes): void {
    if (this.anchor == null) return; // no timestamp yet
    if (this.held) this.emit(this.held);
    this.held = { data: frame, duration: AAC_FRAME_SAMPLES, compositionOffset: 0, sync: true };
    this.clock += AAC_FRAME_SAMPLES;
  }

  finish(): void {
    if (this.held) this.emit(this.held);
    this.held = null;
  }

  describe(): Mp4TrackDescription {
    if (!this.config || this.anchor == null) throw new RemuxError('The stream has no audio.');
    return {
      sampleDescription: aacSampleDescription(this.config),
      width: 0,
      height: 0,
      start: this.anchor / CLOCK,
      mediaTime: 0,
    };
  }
}

interface PesBuffer {
  parts: Bytes[];
  size: number;
  /** Total PES size once known; 0 when the PES runs until the next one. */
  expected: number | null;
}

export interface TsSourceOptions {
  /** Byte offsets where a new timeline starts (HLS discontinuities). */
  breaks?: readonly number[];
  /** Kinds of track to read; others are left out (another file supplies them). */
  kinds?: readonly Mp4TrackKind[];
}

export class TsSource implements ChunkSource {
  readonly tracks: SourceTrack[] = [];
  bytesRead = 0;
  private position = 0;
  private finished = false;
  private readonly breaks: number[];
  private readonly kinds: ReadonlySet<Mp4TrackKind>;
  private nextBreak = 0;
  private readonly queue: SampleChunk[] = [];
  private pmtPid: number | null = null;
  private layout: string | null = null;
  private videoPid: number | null = null;
  private audioPid: number | null = null;
  private video: VideoBuilder | null = null;
  private audio: AudioBuilder | null = null;
  private readonly indices = new Map<TrackBuilder, number>();
  private readonly sections = new Map<number, Bytes>();
  private readonly pes = new Map<number, PesBuffer>();
  private reference: number | null = null;
  private readonly unwrap: Unwrap = (raw, previous) => {
    this.reference ??= raw;
    return unwrapTimestamp(raw, previous ?? this.reference);
  };

  constructor(
    private readonly blob: Blob,
    options: TsSourceOptions = {},
  ) {
    this.breaks = [...(options.breaks ?? [])].filter((offset) => offset > 0).sort((a, b) => a - b);
    this.kinds = new Set(options.kinds ?? ['video', 'audio']);
  }

  async next(): Promise<SampleChunk | null> {
    while (this.queue.length === 0 && !this.finished) await this.read();
    return this.queue.shift() ?? null;
  }

  describe(track: number): Mp4TrackDescription {
    for (const [builder, index] of this.indices) if (index === track) return builder.describe();
    throw new Error(`Unknown track ${track}.`);
  }

  private async read(): Promise<void> {
    if (this.position >= this.blob.size) {
      this.end();
      return;
    }
    while (
      this.nextBreak < this.breaks.length &&
      (this.breaks[this.nextBreak] ?? 0) <= this.position
    ) {
      this.nextBreak += 1;
      this.timelineBreak();
    }
    let end = Math.min(this.position + PACKET_SIZE * PACKETS_PER_READ, this.blob.size);
    const upcoming = this.breaks[this.nextBreak];
    if (upcoming !== undefined && upcoming < end) end = upcoming;
    const bytes = new Uint8Array(await this.blob.slice(this.position, end).arrayBuffer());
    let offset = 0;
    while (offset + PACKET_SIZE <= bytes.byteLength) {
      if (bytes[offset] !== SYNC_BYTE) {
        offset = resync(bytes, offset + 1);
        continue;
      }
      this.packet(bytes, offset);
      offset += PACKET_SIZE;
    }
    // A packet cut by this read is read again with the next one; trailing bytes
    // too short to be a packet are skipped.
    const consumed = end === this.blob.size || offset === 0 ? bytes.byteLength : offset;
    this.position += consumed;
    this.bytesRead = this.position;
    this.collect();
  }

  private timelineBreak(): void {
    for (const pid of [...this.pes.keys()]) this.completePes(pid);
    if (this.video) this.video.breakPending = true;
    if (this.audio) {
      this.audio.breakPending = true;
      this.audio.dropPartialFrame();
    }
  }

  private end(): void {
    for (const pid of [...this.pes.keys()]) this.completePes(pid);
    this.video?.finish();
    this.audio?.finish();
    this.collect();
    this.finished = true;
    if (this.layout == null) {
      throw new RemuxError(
        'The stream has no programme table, so its tracks are unknown.',
        'invalid',
      );
    }
    if (this.indices.size === 0) {
      throw new RemuxError('No audio or video could be read from the stream.', 'invalid');
    }
  }

  private collect(): void {
    const chunks: SampleChunk[] = [];
    for (const builder of [this.video, this.audio]) {
      if (!builder) continue;
      const chunk = builder.take();
      if (!chunk) continue;
      let index = this.indices.get(builder);
      if (index === undefined) {
        index = this.tracks.length;
        this.tracks.push({ kind: builder.kind, timescale: builder.timescale });
        this.indices.set(builder, index);
      }
      chunks.push({ ...chunk, track: index });
    }
    chunks.sort((a, b) => a.time - b.time);
    this.queue.push(...chunks);
  }

  private packet(bytes: Bytes, offset: number): void {
    const b1 = bytes[offset + 1] ?? 0;
    const b3 = bytes[offset + 3] ?? 0;
    if (b1 & 0x80) return; // transport error
    const pid = ((b1 & 0x1f) << 8) | (bytes[offset + 2] ?? 0);
    const wanted =
      pid === 0 || pid === this.pmtPid || pid === this.videoPid || pid === this.audioPid;
    if (!wanted) return;
    const unitStart = (b1 & 0x40) !== 0;
    const control = (b3 >> 4) & 0x03;
    let payload = offset + 4;
    if (control & 0x02) payload += 1 + (bytes[offset + 4] ?? 0);
    const end = offset + PACKET_SIZE;
    if (!(control & 0x01) || payload >= end) return;
    const data = bytes.subarray(payload, end);
    if (pid === 0) this.section(pid, data, unitStart, (section) => this.pat(section));
    else if (pid === this.pmtPid)
      this.section(pid, data, unitStart, (section) => this.pmt(section));
    else {
      if (b3 & 0xc0) throw new RemuxError('The stream is scrambled.');
      this.pesData(pid, data, unitStart);
    }
  }

  private section(
    pid: number,
    data: Bytes,
    unitStart: boolean,
    handle: (section: Bytes) => void,
  ): void {
    let buffer: Bytes;
    if (unitStart) {
      buffer = data.slice(1 + (data[0] ?? 0));
    } else {
      const partial = this.sections.get(pid);
      if (!partial) return;
      buffer = concatBytes([partial, data]);
    }
    if (buffer.byteLength < 3) {
      this.sections.set(pid, buffer);
      return;
    }
    const length = 3 + ((((buffer[1] ?? 0) & 0x0f) << 8) | (buffer[2] ?? 0));
    if (buffer.byteLength < length) {
      this.sections.set(pid, buffer);
      return;
    }
    this.sections.delete(pid);
    handle(buffer.subarray(0, length));
  }

  private pat(section: Bytes): void {
    if (section[0] !== 0x00 || this.pmtPid != null) return;
    for (let index = 8; index + 4 <= section.byteLength - 4; index += 4) {
      const program = ((section[index] ?? 0) << 8) | (section[index + 1] ?? 0);
      if (program === 0) continue; // network information table
      this.pmtPid = (((section[index + 2] ?? 0) & 0x1f) << 8) | (section[index + 3] ?? 0);
      return;
    }
  }

  private pmt(section: Bytes): void {
    if (section[0] !== 0x02) return;
    const infoLength = (((section[10] ?? 0) & 0x0f) << 8) | (section[11] ?? 0);
    const streams: Array<{ type: number; pid: number }> = [];
    let index = 12 + infoLength;
    while (index + 5 <= section.byteLength - 4) {
      const type = section[index] ?? 0;
      const pid = (((section[index + 1] ?? 0) & 0x1f) << 8) | (section[index + 2] ?? 0);
      const esLength = (((section[index + 3] ?? 0) & 0x0f) << 8) | (section[index + 4] ?? 0);
      streams.push({ type, pid });
      index += 5 + esLength;
    }
    const layout = streams.map((stream) => `${stream.type}:${stream.pid}`).join(',');
    if (this.layout != null) {
      if (layout !== this.layout) {
        throw new RemuxError(
          'The stream changes its tracks mid-way, which one MP4 file cannot hold.',
        );
      }
      return;
    }
    this.layout = layout;
    for (const stream of streams) {
      const kind = VIDEO_STREAMS.has(stream.type)
        ? 'video'
        : AUDIO_STREAMS.has(stream.type)
          ? 'audio'
          : null;
      if (kind && !this.kinds.has(kind)) continue;
      if (stream.type === STREAM_H264) {
        if (this.videoPid != null)
          throw new RemuxError('The stream has more than one video track.');
        this.videoPid = stream.pid;
        this.video = new VideoBuilder(this.unwrap);
      } else if (stream.type === STREAM_AAC) {
        if (this.audioPid != null)
          throw new RemuxError('The stream has more than one audio track.');
        this.audioPid = stream.pid;
        this.audio = new AudioBuilder(this.unwrap);
      } else if (!IGNORED_STREAMS.has(stream.type)) {
        throw new RemuxError(
          `The stream contains ${streamName(stream.type)}, which MediaGrab cannot put in an MP4 file without converting it.`,
        );
      }
    }
    if (!this.video && !this.audio) throw new RemuxError('The stream has no audio or video track.');
  }

  private pesData(pid: number, data: Bytes, unitStart: boolean): void {
    if (unitStart) {
      this.completePes(pid);
      this.pes.set(pid, { parts: [], size: 0, expected: null });
    }
    const buffer = this.pes.get(pid);
    if (!buffer) return;
    buffer.parts.push(data.slice());
    buffer.size += data.byteLength;
    if (buffer.expected == null && buffer.size >= 6) {
      const head = buffer.parts.length === 1 ? data : concatBytes(buffer.parts);
      const length = ((head[4] ?? 0) << 8) | (head[5] ?? 0);
      buffer.expected = length === 0 ? 0 : 6 + length;
    }
    if (buffer.expected != null && buffer.expected > 0 && buffer.size >= buffer.expected) {
      this.completePes(pid);
    }
  }

  private completePes(pid: number): void {
    const buffer = this.pes.get(pid);
    if (!buffer) return;
    this.pes.delete(pid);
    const data = concatBytes(buffer.parts);
    if (data.byteLength < 9 || data[0] !== 0 || data[1] !== 0 || data[2] !== 1) return;
    const flags = (data[7] ?? 0) >> 6;
    const headerEnd = 9 + (data[8] ?? 0);
    const pts = flags & 0x02 && data.byteLength >= 14 ? readTimestamp(data, 9) : null;
    const dts = flags === 0x03 && data.byteLength >= 19 ? readTimestamp(data, 14) : pts;
    const end = buffer.expected ? Math.min(buffer.expected, data.byteLength) : data.byteLength;
    if (headerEnd >= end) return;
    const payload = data.subarray(headerEnd, end);
    if (pid === this.videoPid) this.video?.push(payload, pts, dts);
    else if (pid === this.audioPid) this.audio?.push(payload, pts);
  }
}

/** Finds the next packet start: a sync byte followed by another one packet later. */
function resync(bytes: Uint8Array, from: number): number {
  for (let index = from; index < bytes.byteLength; index++) {
    if (bytes[index] !== SYNC_BYTE) continue;
    const following = index + PACKET_SIZE;
    if (following >= bytes.byteLength || bytes[following] === SYNC_BYTE) return index;
  }
  return bytes.byteLength;
}
