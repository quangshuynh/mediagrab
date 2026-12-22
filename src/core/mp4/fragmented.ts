import { findBox, readBoxes, readI32, readU32, readU64, type Bytes } from './bytes';
import type { Mp4Sample, Mp4TrackDescription, Mp4TrackKind } from './muxer';
import {
  MAX_GAP_SECONDS,
  RemuxError,
  type ChunkSource,
  type SampleChunk,
  type SourceTrack,
} from './source';

/**
 * Reads the samples of a fragmented MP4 stream (initialisation segment then
 * `moof`/`mdat` fragments, as in HLS fMP4, DASH and CMAF) in decode order.
 *
 * Each track keeps its original sample description (`stsd`) byte for byte,
 * so any codec the source used carries over unchanged. Encrypted tracks and
 * fragments that use more than one sample description raise a RemuxError.
 *
 * Timing follows the initialisation segment's edit list, if any: a leading
 * empty edit delays the track and the first media time skips reordering
 * delay or encoder priming, as a player would present them.
 *
 * Every fragment states when it starts (`tfdt`). Where that differs from the end
 * of the fragment before, as after a missing segment, the last sample is held
 * longer or cut short, so that separate tracks stay in step. Timeline breaks (HLS
 * discontinuities, given as byte offsets, or implausible jumps) do not turn
 * into gaps: the track simply continues.
 */

const NON_SYNC_SAMPLE = 0x00010000;

interface TrackInfo {
  id: number;
  kind: Mp4TrackKind;
  timescale: number;
  sampleDescription: Bytes;
  width: number;
  height: number;
  /** Leading empty edits, in seconds. */
  delay: number;
  /** Media time where presentation starts (the first regular edit). */
  editMediaTime: number;
  defaults: { descriptionIndex: number; duration: number; size: number; flags: number };
  index: number | null;
  first: { decode: number; compositionOffset: number } | null;
  /** Ticks of samples read so far, gaps between fragments included. */
  decoded: number;
  /** Decode time that `decoded` counts from; moves when a new timeline starts. */
  anchor: number;
  lastDuration: number;
  breakPending: boolean;
}

function ascii(bytes: Uint8Array, start: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + 4));
}

function fullBoxVersion(bytes: Uint8Array, payload: number): number {
  return bytes[payload] ?? 0;
}

export interface FragmentedSourceOptions {
  /** Byte offsets where each downloaded segment starts, for fragments that use absolute data offsets. */
  segmentStarts?: readonly number[];
  /** Byte offsets where a new timeline starts (HLS discontinuities). */
  breaks?: readonly number[];
  /** Time on the media's own clock, in seconds, at which the presentation starts (DASH). */
  timeOffset?: number;
  /** Kinds of track to read; others are left out (another file supplies them). */
  kinds?: readonly Mp4TrackKind[];
}

export class FragmentedSource implements ChunkSource {
  readonly tracks: SourceTrack[] = [];
  bytesRead = 0;
  private position = 0;
  private finished = false;
  private info: Map<number, TrackInfo> | null = null;
  private movieTimescale = 1000;
  private readonly queue: SampleChunk[] = [];
  private readonly segmentStarts: number[];
  private readonly breaks: number[];
  private nextBreak = 0;
  private readonly timeOffset: number;
  private readonly kinds: ReadonlySet<Mp4TrackKind>;

  constructor(
    private readonly blob: Blob,
    options: FragmentedSourceOptions = {},
  ) {
    this.segmentStarts = [...(options.segmentStarts ?? [])].sort((a, b) => a - b);
    this.breaks = [...(options.breaks ?? [])].filter((offset) => offset > 0).sort((a, b) => a - b);
    this.timeOffset = options.timeOffset ?? 0;
    this.kinds = new Set(options.kinds ?? ['video', 'audio']);
  }

  async next(): Promise<SampleChunk | null> {
    while (this.queue.length === 0 && !this.finished) await this.step();
    return this.queue.shift() ?? null;
  }

  describe(track: number): Mp4TrackDescription {
    const info = [...(this.info?.values() ?? [])].find((entry) => entry.index === track);
    if (!info?.first) throw new Error(`Unknown track ${track}.`);
    let zero = this.presentationStart(info);
    // An offset beyond the end of the media is a mistake: nothing would be left to play.
    if (zero >= info.first.decode + info.decoded) zero -= this.timeOffset * info.timescale;
    const firstPresented = Math.max(
      info.editMediaTime,
      zero,
      info.first.decode + info.first.compositionOffset,
    );
    return {
      sampleDescription: info.sampleDescription,
      width: info.width,
      height: info.height,
      start: (firstPresented - zero) / info.timescale,
      mediaTime: firstPresented - info.first.decode,
    };
  }

  /** The media time that is presented at time zero of the source clock. */
  private presentationStart(track: TrackInfo): number {
    return track.editMediaTime + (this.timeOffset - track.delay) * track.timescale;
  }

  private async bytes(start: number, end: number): Promise<Bytes> {
    const bytes = new Uint8Array(await this.blob.slice(start, end).arrayBuffer());
    if (bytes.byteLength !== end - start) {
      throw new RemuxError('The stream data ends early.', 'invalid');
    }
    return bytes;
  }

  private async step(): Promise<void> {
    if (this.position >= this.blob.size) {
      this.finished = true;
      if (!this.info) throw new RemuxError('The stream has no initialisation segment.', 'invalid');
      if (this.tracks.length === 0) {
        throw new RemuxError('No audio or video could be read from the stream.', 'invalid');
      }
      return;
    }
    if (this.position + 8 > this.blob.size) {
      throw new RemuxError('The stream data ends in the middle of a box.', 'invalid');
    }
    while ((this.breaks[this.nextBreak] ?? Infinity) <= this.position) {
      this.nextBreak += 1;
      for (const track of this.info?.values() ?? []) track.breakPending = true;
    }
    const head = await this.bytes(this.position, Math.min(this.position + 16, this.blob.size));
    let size = readU32(head, 0);
    const type = ascii(head, 4);
    let headerSize = 8;
    if (size === 1) {
      if (head.byteLength < 16) throw new RemuxError('The stream data ends early.', 'invalid');
      size = readU64(head, 8);
      headerSize = 16;
    } else if (size === 0) {
      size = this.blob.size - this.position;
    }
    if (size < headerSize || this.position + size > this.blob.size) {
      throw new RemuxError('The stream data ends in the middle of a box.', 'invalid');
    }
    if (type === 'moov') {
      if (this.info) throw new RemuxError('The stream has more than one initialisation segment.');
      this.parseMoov(await this.bytes(this.position, this.position + size));
    } else if (type === 'moof') {
      if (!this.info) {
        throw new RemuxError(
          'A media fragment comes before the initialisation segment.',
          'invalid',
        );
      }
      await this.fragment(this.position, await this.bytes(this.position, this.position + size));
    }
    // ftyp, styp, sidx, mdat (read through the fragments), emsg, prft and free need nothing.
    this.position += size;
    this.bytesRead = this.position;
  }

  private parseMoov(moov: Bytes): void {
    const mvhd = findBox(moov, ['moov', 'mvhd']);
    if (mvhd) {
      this.movieTimescale =
        readU32(moov, mvhd.payload + (fullBoxVersion(moov, mvhd.payload) === 1 ? 20 : 12)) || 1000;
    }
    const moovBox = findBox(moov, ['moov']);
    if (!moovBox) throw new RemuxError('The initialisation segment is malformed.', 'invalid');
    const defaults = new Map<number, TrackInfo['defaults']>();
    const mvex = findBox(moov, ['mvex'], moovBox.payload, moovBox.end);
    for (const trex of mvex ? readBoxes(moov, mvex.payload, mvex.end) : []) {
      if (trex.type !== 'trex') continue;
      defaults.set(readU32(moov, trex.payload + 4), {
        descriptionIndex: readU32(moov, trex.payload + 8),
        duration: readU32(moov, trex.payload + 12),
        size: readU32(moov, trex.payload + 16),
        flags: readU32(moov, trex.payload + 20),
      });
    }

    const info = new Map<number, TrackInfo>();
    for (const trak of readBoxes(moov, moovBox.payload, moovBox.end)) {
      if (trak.type !== 'trak') continue;
      const within = (path: string[]) => findBox(moov, path, trak.payload, trak.end);
      const tkhd = within(['tkhd']);
      const mdhd = within(['mdia', 'mdhd']);
      const hdlr = within(['mdia', 'hdlr']);
      const stsd = within(['mdia', 'minf', 'stbl', 'stsd']);
      if (!tkhd || !mdhd || !hdlr || !stsd) {
        throw new RemuxError('The initialisation segment is malformed.', 'invalid');
      }
      const handler = ascii(moov, hdlr.payload + 8);
      if (handler !== 'vide' && handler !== 'soun') continue;
      if (!this.kinds.has(handler === 'vide' ? 'video' : 'audio')) continue;
      const entry = ascii(moov, stsd.payload + 12);
      if (['encv', 'enca', 'encs', 'enct'].includes(entry)) {
        throw new RemuxError('The stream is encrypted.');
      }
      const id = readU32(moov, tkhd.payload + (fullBoxVersion(moov, tkhd.payload) === 1 ? 20 : 12));
      const timescale = readU32(
        moov,
        mdhd.payload + (fullBoxVersion(moov, mdhd.payload) === 1 ? 20 : 12),
      );
      if (timescale === 0) throw new RemuxError('A track has no timescale.', 'invalid');
      const trackDefaults = defaults.get(id);
      if (!trackDefaults) {
        throw new RemuxError('A track is not set up for fragments.', 'invalid');
      }
      const { delay, mediaTime } = this.edits(moov, within(['edts', 'elst']));
      info.set(id, {
        id,
        kind: handler === 'vide' ? 'video' : 'audio',
        timescale,
        sampleDescription: moov.slice(stsd.start, stsd.end),
        width: readU32(moov, tkhd.end - 8) / 0x10000,
        height: readU32(moov, tkhd.end - 4) / 0x10000,
        delay,
        editMediaTime: mediaTime,
        defaults: trackDefaults,
        index: null,
        first: null,
        decoded: 0,
        anchor: 0,
        lastDuration: 0,
        breakPending: false,
      });
    }
    if (info.size === 0) throw new RemuxError('The stream has no audio or video track.');
    this.info = info;
  }

  /** Leading empty edits (delay) and the first presented media time. */
  private edits(
    moov: Bytes,
    elst: { payload: number; end: number } | null,
  ): { delay: number; mediaTime: number } {
    if (!elst) return { delay: 0, mediaTime: 0 };
    const version = fullBoxVersion(moov, elst.payload);
    const count = readU32(moov, elst.payload + 4);
    const entrySize = version === 1 ? 20 : 12;
    let delay = 0;
    for (let index = 0; index < count; index++) {
      const at = elst.payload + 8 + index * entrySize;
      if (at + entrySize > elst.end) break;
      const duration = version === 1 ? readU64(moov, at) : readU32(moov, at);
      const mediaTime =
        version === 1
          ? readI32(moov, at + 8) === -1 && readI32(moov, at + 12) === -1
            ? -1
            : readU64(moov, at + 8)
          : readI32(moov, at + 4);
      if (mediaTime === -1) {
        delay += duration / this.movieTimescale;
        continue;
      }
      return { delay, mediaTime };
    }
    return { delay, mediaTime: 0 };
  }

  private segmentStart(offset: number): number {
    let start: number | null = null;
    for (const value of this.segmentStarts) {
      if (value > offset) break;
      start = value;
    }
    if (start == null) {
      throw new RemuxError('A fragment uses absolute data offsets, which cannot be resolved.');
    }
    return start;
  }

  /**
   * Ticks between the end of a track's samples so far and a fragment that
   * starts at `decodeTime`; none where a new timeline starts.
   */
  private gapBefore(track: TrackInfo, decodeTime: number): number {
    const gap = decodeTime - (track.anchor + track.decoded);
    if (
      track.breakPending ||
      gap <= -track.lastDuration ||
      gap > MAX_GAP_SECONDS * track.timescale
    ) {
      track.anchor += gap;
      return 0;
    }
    return gap;
  }

  private async fragment(moofStart: number, moof: Bytes): Promise<void> {
    const info = this.info;
    if (!info) return;
    const moofBox = readBoxes(moof)[0];
    if (!moofBox) return;
    let previousEnd: number | null = null;
    for (const traf of readBoxes(moof, moofBox.payload, moofBox.end)) {
      if (traf.type !== 'traf') continue;
      const tfhd = findBox(moof, ['tfhd'], traf.payload, traf.end);
      if (!tfhd) throw new RemuxError('A fragment is malformed.', 'invalid');
      const flags = readU32(moof, tfhd.payload) & 0xffffff;
      const trackId = readU32(moof, tfhd.payload + 4);
      const track = info.get(trackId);
      let at = tfhd.payload + 8;
      let base: number;
      if (flags & 0x01) {
        base = this.segmentStart(moofStart) + readU64(moof, at);
        at += 8;
      } else if (flags & 0x020000) {
        base = moofStart;
      } else {
        base = previousEnd ?? moofStart;
      }
      const trackDefaults = track?.defaults ?? {
        descriptionIndex: 1,
        duration: 0,
        size: 0,
        flags: 0,
      };
      let descriptionIndex = trackDefaults.descriptionIndex;
      if (flags & 0x02) {
        descriptionIndex = readU32(moof, at);
        at += 4;
      }
      let defaultDuration = trackDefaults.duration;
      if (flags & 0x08) {
        defaultDuration = readU32(moof, at);
        at += 4;
      }
      let defaultSize = trackDefaults.size;
      if (flags & 0x10) {
        defaultSize = readU32(moof, at);
        at += 4;
      }
      let defaultFlags = trackDefaults.flags;
      if (flags & 0x20) defaultFlags = readU32(moof, at);
      if (track && descriptionIndex !== 1) {
        throw new RemuxError('The stream switches sample descriptions, which is not supported.');
      }

      const tfdt = findBox(moof, ['tfdt'], traf.payload, traf.end);
      let decodeTime = tfdt
        ? fullBoxVersion(moof, tfdt.payload) === 1
          ? readU64(moof, tfdt.payload + 4)
          : readU32(moof, tfdt.payload + 4)
        : null;

      let cursor = base;
      for (const trun of readBoxes(moof, traf.payload, traf.end)) {
        if (trun.type !== 'trun') continue;
        const version = fullBoxVersion(moof, trun.payload);
        const runFlags = readU32(moof, trun.payload) & 0xffffff;
        const count = readU32(moof, trun.payload + 4);
        let position = trun.payload + 8;
        let dataStart = cursor;
        if (runFlags & 0x01) {
          dataStart = base + readI32(moof, position);
          position += 4;
        }
        let firstFlags: number | null = null;
        if (runFlags & 0x04) {
          firstFlags = readU32(moof, position);
          position += 4;
        }
        const entrySize =
          (runFlags & 0x100 ? 4 : 0) +
          (runFlags & 0x200 ? 4 : 0) +
          (runFlags & 0x400 ? 4 : 0) +
          (runFlags & 0x800 ? 4 : 0);
        if (position + count * entrySize > trun.end) {
          throw new RemuxError('A fragment is malformed.', 'invalid');
        }
        const samples: Mp4Sample[] = [];
        let total = 0;
        let duration = 0;
        for (let index = 0; index < count; index++) {
          let sampleDuration = defaultDuration;
          let size = defaultSize;
          let sampleFlags = index === 0 && firstFlags != null ? firstFlags : defaultFlags;
          let compositionOffset = 0;
          if (runFlags & 0x100) {
            sampleDuration = readU32(moof, position);
            position += 4;
          }
          if (runFlags & 0x200) {
            size = readU32(moof, position);
            position += 4;
          }
          if (runFlags & 0x400) {
            sampleFlags = readU32(moof, position);
            position += 4;
          }
          if (runFlags & 0x800) {
            compositionOffset = version === 0 ? readU32(moof, position) : readI32(moof, position);
            position += 4;
          }
          sampleDuration = Math.max(1, sampleDuration);
          samples.push({
            duration: sampleDuration,
            size,
            compositionOffset,
            sync: (sampleFlags & NON_SYNC_SAMPLE) === 0,
          });
          total += size;
          duration += sampleDuration;
        }
        cursor = dataStart + total;
        if (!track || samples.length === 0) continue;
        if (dataStart < 0 || cursor > this.blob.size) {
          throw new RemuxError('A fragment points outside the stream data.', 'invalid');
        }
        let gap = 0;
        if (!track.first) {
          track.anchor = decodeTime ?? 0;
          track.first = {
            decode: track.anchor,
            compositionOffset: samples[0]?.compositionOffset ?? 0,
          };
        } else if (decodeTime != null) {
          gap = this.gapBefore(track, decodeTime);
          track.decoded += gap;
        }
        track.breakPending = false;
        decodeTime = null; // The other runs of a fragment follow the first one.
        if (track.index == null) {
          track.index = this.tracks.length;
          this.tracks.push({ kind: track.kind, timescale: track.timescale });
        }
        const time =
          (track.first.decode + track.decoded - this.presentationStart(track)) / track.timescale;
        track.decoded += duration;
        track.lastDuration = samples.at(-1)?.duration ?? 0;
        this.queue.push({
          track: track.index,
          samples,
          data: await this.bytes(dataStart, cursor),
          time,
          gap,
        });
      }
      previousEnd = cursor;
    }
  }
}
