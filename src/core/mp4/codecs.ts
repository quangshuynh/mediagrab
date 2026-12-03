import { box, ByteWriter, fullBox, type Bytes } from './bytes';

/** H.264 (AVC) and AAC helpers for describing elementary streams in MP4. */

// ---------------------------------------------------------------- H.264 ---

/** Splits an Annex B byte stream (00 00 01 start codes) into NAL units. */
export function splitNalUnits(data: Uint8Array): Uint8Array[] {
  const units: Uint8Array[] = [];
  let start = -1;
  let index = 0;
  while (index + 2 < data.byteLength) {
    if (data[index] === 0 && data[index + 1] === 0 && data[index + 2] === 1) {
      if (start >= 0) units.push(trimTrailingZeros(data.subarray(start, index)));
      index += 3;
      start = index;
    } else {
      index += 1;
    }
  }
  if (start >= 0 && start < data.byteLength) units.push(trimTrailingZeros(data.subarray(start)));
  return units.filter((unit) => unit.byteLength > 0);
}

function trimTrailingZeros(unit: Uint8Array): Uint8Array {
  let end = unit.byteLength;
  while (end > 0 && unit[end - 1] === 0) end -= 1;
  return unit.subarray(0, end);
}

export const NAL_IDR = 5;
export const NAL_SPS = 7;
export const NAL_PPS = 8;
export const NAL_AUD = 9;

export function nalType(unit: Uint8Array): number {
  return (unit[0] ?? 0) & 0x1f;
}

/** Removes emulation prevention bytes (00 00 03 -> 00 00). */
function unescapeRbsp(unit: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let index = 0; index < unit.byteLength; index++) {
    const byte = unit[index] ?? 0;
    if (byte === 3 && index >= 2 && unit[index - 1] === 0 && unit[index - 2] === 0) continue;
    out.push(byte);
  }
  return Uint8Array.from(out);
}

class BitReader {
  private bit = 0;
  constructor(private readonly bytes: Uint8Array) {}

  u(count: number): number {
    let value = 0;
    for (let index = 0; index < count; index++) {
      const byte = this.bytes[this.bit >> 3];
      if (byte === undefined) throw new Error('Truncated parameter set.');
      value = value * 2 + ((byte >> (7 - (this.bit & 7))) & 1);
      this.bit += 1;
    }
    return value;
  }

  ue(): number {
    let zeros = 0;
    while (this.u(1) === 0) {
      zeros += 1;
      if (zeros > 31) throw new Error('Invalid Exp-Golomb code.');
    }
    return 2 ** zeros - 1 + this.u(zeros);
  }

  se(): number {
    const value = this.ue();
    return value % 2 === 0 ? -(value / 2) : (value + 1) / 2;
  }
}

const HIGH_PROFILES = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135]);

/** Sample aspect ratios by aspect_ratio_idc (H.264 table E-1). */
const ASPECT_RATIOS: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [1, 1],
  [12, 11],
  [10, 11],
  [16, 11],
  [40, 33],
  [24, 11],
  [20, 11],
  [32, 11],
  [80, 33],
  [18, 11],
  [15, 11],
  [64, 33],
  [160, 99],
  [4, 3],
  [3, 2],
  [2, 1],
];
const EXTENDED_SAR = 255;

export interface SpsInfo {
  profile: number;
  compatibility: number;
  level: number;
  /** Decoded picture size, in pixels. */
  width: number;
  height: number;
  /** Pixel aspect ratio (1:1 for square pixels). */
  sarWidth: number;
  sarHeight: number;
}

/** Reads the picture size and profile from a sequence parameter set. */
export function parseSps(unit: Uint8Array): SpsInfo {
  const bits = new BitReader(unescapeRbsp(unit.subarray(1)));
  const profile = bits.u(8);
  const compatibility = bits.u(8);
  const level = bits.u(8);
  bits.ue(); // seq_parameter_set_id
  let chromaFormat = 1;
  if (HIGH_PROFILES.has(profile)) {
    chromaFormat = bits.ue();
    if (chromaFormat === 3) bits.u(1);
    bits.ue(); // bit_depth_luma_minus8
    bits.ue(); // bit_depth_chroma_minus8
    bits.u(1); // qpprime_y_zero_transform_bypass_flag
    if (bits.u(1)) {
      const lists = chromaFormat === 3 ? 12 : 8;
      for (let list = 0; list < lists; list++) {
        if (!bits.u(1)) continue;
        const size = list < 6 ? 16 : 64;
        let last = 8;
        let next = 8;
        for (let index = 0; index < size; index++) {
          if (next !== 0) next = (last + bits.se() + 256) % 256;
          last = next === 0 ? last : next;
        }
      }
    }
  }
  bits.ue(); // log2_max_frame_num_minus4
  const pocType = bits.ue();
  if (pocType === 0) bits.ue();
  else if (pocType === 1) {
    bits.u(1);
    bits.se();
    bits.se();
    const cycle = bits.ue();
    for (let index = 0; index < cycle; index++) bits.se();
  }
  bits.ue(); // max_num_ref_frames
  bits.u(1); // gaps_in_frame_num_value_allowed_flag
  const widthMbs = bits.ue() + 1;
  const heightMapUnits = bits.ue() + 1;
  const frameMbsOnly = bits.u(1);
  if (!frameMbsOnly) bits.u(1);
  bits.u(1); // direct_8x8_inference_flag
  let crop = { left: 0, right: 0, top: 0, bottom: 0 };
  if (bits.u(1)) crop = { left: bits.ue(), right: bits.ue(), top: bits.ue(), bottom: bits.ue() };
  const subWidth = chromaFormat === 1 || chromaFormat === 2 ? 2 : 1;
  const subHeight = chromaFormat === 1 ? 2 : 1;
  const cropX = chromaFormat === 0 ? 1 : subWidth;
  const cropY = (chromaFormat === 0 ? 1 : subHeight) * (2 - frameMbsOnly);
  let sar: readonly [number, number] = [1, 1];
  try {
    const vuiParametersPresent = bits.u(1) === 1;
    // Present only in usability information.
    const aspectRatioInfoPresent = vuiParametersPresent && bits.u(1) === 1;
    if (aspectRatioInfoPresent) {
      const idc = bits.u(8);
      sar = idc === EXTENDED_SAR ? [bits.u(16), bits.u(16)] : (ASPECT_RATIOS[idc] ?? [1, 1]);
    }
  } catch {
    // A parameter set that ends before its usability information has square pixels.
  }
  const [sarWidth, sarHeight] = sar[0] > 0 && sar[1] > 0 ? sar : [1, 1];
  return {
    profile,
    compatibility,
    level,
    width: widthMbs * 16 - (crop.left + crop.right) * cropX,
    height: (2 - frameMbsOnly) * heightMapUnits * 16 - (crop.top + crop.bottom) * cropY,
    sarWidth,
    sarHeight,
  };
}

/**
 * `stsd` with an AVC sample entry and its `avcC` configuration. `avc1` keeps
 * every parameter set in the sample entry; `avc3` also allows them in samples,
 * which streams that change parameter sets mid-way need.
 */
export function avcSampleDescription(
  sps: Uint8Array,
  pps: Uint8Array,
  type: 'avc1' | 'avc3' = 'avc1',
): Bytes {
  const info = parseSps(sps);
  const avcC = box(
    'avcC',
    new ByteWriter()
      .u8(1)
      .u8(info.profile)
      .u8(info.compatibility)
      .u8(info.level)
      .u8(0xff) // 4-byte NAL unit lengths
      .u8(0xe1)
      .u16(sps.byteLength)
      .bytes(sps)
      .u8(1)
      .u16(pps.byteLength)
      .bytes(pps)
      .done(),
  );
  const entry = box(
    type,
    new ByteWriter()
      .zeros(6)
      .u16(1)
      .zeros(16)
      .u16(info.width)
      .u16(info.height)
      .u32(0x00480000)
      .u32(0x00480000)
      .u32(0)
      .u16(1)
      .zeros(32)
      .u16(0x0018)
      .u16(0xffff)
      .done(),
    avcC,
    ...(info.sarWidth !== info.sarHeight
      ? [box('pasp', new ByteWriter().u32(info.sarWidth).u32(info.sarHeight).done())]
      : []),
  );
  return fullBox('stsd', 0, 0, new ByteWriter().u32(1).done(), entry);
}

// ------------------------------------------------------------------ AAC ---

const SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

export interface AdtsHeader {
  headerLength: number;
  frameLength: number;
  objectType: number;
  samplingIndex: number;
  sampleRate: number;
  channels: number;
  /** Raw data blocks in the frame (1024 samples each). */
  blocks: number;
}

/** Parses the ADTS header at `offset`, or returns null when there is none. */
export function parseAdtsHeader(data: Uint8Array, offset: number): AdtsHeader | null {
  if (offset + 7 > data.byteLength) return null;
  const b1 = data[offset + 1] ?? 0;
  if (data[offset] !== 0xff || (b1 & 0xf6) !== 0xf0) return null;
  const b2 = data[offset + 2] ?? 0;
  const b3 = data[offset + 3] ?? 0;
  const samplingIndex = (b2 >> 2) & 0x0f;
  const sampleRate = SAMPLE_RATES[samplingIndex];
  if (sampleRate === undefined) return null;
  const frameLength =
    ((b3 & 0x03) << 11) | ((data[offset + 4] ?? 0) << 3) | ((data[offset + 5] ?? 0) >> 5);
  const headerLength = b1 & 0x01 ? 7 : 9;
  if (frameLength < headerLength) return null;
  return {
    headerLength,
    frameLength,
    objectType: ((b2 >> 6) & 0x03) + 1,
    samplingIndex,
    sampleRate,
    channels: ((b2 & 0x01) << 2) | ((b3 >> 6) & 0x03),
    blocks: ((data[offset + 6] ?? 0) & 0x03) + 1,
  };
}

function descriptor(tag: number, payload: Uint8Array): Bytes {
  return new ByteWriter().u8(tag).u8(payload.byteLength).bytes(payload).done();
}

/** `stsd` with an `mp4a` sample entry and its `esds` (AudioSpecificConfig). */
export function aacSampleDescription(header: AdtsHeader): Bytes {
  const config = new ByteWriter()
    .u16((header.objectType << 11) | (header.samplingIndex << 7) | (header.channels << 3))
    .done();
  const decoderConfig = descriptor(
    0x04,
    new ByteWriter()
      .u8(0x40) // MPEG-4 audio
      .u8(0x15) // audio stream
      .u24(0)
      .u32(0)
      .u32(0)
      .bytes(descriptor(0x05, config))
      .done(),
  );
  const esDescriptor = descriptor(
    0x03,
    new ByteWriter()
      .u16(0)
      .u8(0)
      .bytes(decoderConfig)
      .bytes(descriptor(0x06, Uint8Array.of(0x02)))
      .done(),
  );
  const entry = box(
    'mp4a',
    new ByteWriter()
      .zeros(6)
      .u16(1)
      .zeros(8)
      .u16(header.channels || 2)
      .u16(16)
      .u16(0)
      .u16(0)
      .u32(header.sampleRate <= 0xffff ? header.sampleRate * 0x10000 : 0)
      .done(),
    fullBox('esds', 0, 0, esDescriptor),
  );
  return fullBox('stsd', 0, 0, new ByteWriter().u32(1).done(), entry);
}
