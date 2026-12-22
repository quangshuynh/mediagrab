import { describe, expect, it } from 'vitest';
import { parseSps } from './codecs';

/** Writes H.264 syntax elements, for building parameter sets in tests. */
class BitWriter {
  private readonly bits: number[] = [];

  u(count: number, value: number): this {
    for (let index = count - 1; index >= 0; index--) {
      this.bits.push(Math.floor(value / 2 ** index) % 2);
    }
    return this;
  }

  ue(value: number): this {
    const code = value + 1;
    const zeros = Math.floor(Math.log2(code));
    return this.u(zeros, 0).u(zeros + 1, code);
  }

  /** The NAL unit: header byte, payload with emulation prevention bytes, stop bit. */
  nal(header: number): Uint8Array {
    const bits = [...this.bits, 1];
    while (bits.length % 8 !== 0) bits.push(0);
    const out = [header];
    let zeros = 0;
    for (let index = 0; index < bits.length; index += 8) {
      const byte = Number.parseInt(bits.slice(index, index + 8).join(''), 2);
      if (zeros >= 2 && byte <= 3) {
        out.push(3);
        zeros = 0;
      }
      out.push(byte);
      zeros = byte === 0 ? zeros + 1 : 0;
    }
    return Uint8Array.from(out);
  }
}

/** A Baseline profile sequence parameter set, 640x480 unless told otherwise. */
function sps(
  options: {
    /** The picture's width and height, in blocks of 16 pixels. */
    blocks?: [number, number];
    vui?: { sar?: number | [number, number]; timing?: boolean };
  } = {},
): Uint8Array {
  const [across, down] = options.blocks ?? [40, 30];
  const bits = new BitWriter()
    .u(8, 66) // profile_idc
    .u(8, 0xc0) // constraint flags
    .u(8, 30) // level_idc
    .ue(0) // seq_parameter_set_id
    .ue(0) // log2_max_frame_num_minus4
    .ue(0) // pic_order_cnt_type
    .ue(0) // log2_max_pic_order_cnt_lsb_minus4
    .ue(1) // max_num_ref_frames
    .u(1, 0) // gaps_in_frame_num_value_allowed_flag
    .ue(across - 1) // pic_width_in_mbs_minus1
    .ue(down - 1) // pic_height_in_map_units_minus1
    .u(1, 1) // frame_mbs_only_flag
    .u(1, 1) // direct_8x8_inference_flag
    .u(1, 0) // frame_cropping_flag
    .u(1, options.vui ? 1 : 0); // vui_parameters_present_flag
  const sar = options.vui?.sar;
  if (options.vui) {
    bits.u(1, sar === undefined ? 0 : 1); // aspect_ratio_info_present_flag
    if (Array.isArray(sar)) bits.u(8, 255).u(16, sar[0]).u(16, sar[1]);
    else if (sar !== undefined) bits.u(8, sar);
    bits.u(1, 0); // overscan_info_present_flag
    if (options.vui.timing) {
      bits
        .u(1, 0) // video_signal_type_present_flag
        .u(1, 0) // chroma_loc_info_present_flag
        .u(1, 1) // timing_info_present_flag
        .u(32, 1) // num_units_in_tick
        .u(32, 50) // time_scale
        .u(1, 1); // fixed_frame_rate_flag
    }
  }
  return bits.nal(0x67);
}

describe('parseSps', () => {
  it('reads the profile, level and picture size', () => {
    expect(parseSps(sps())).toEqual({
      profile: 66,
      compatibility: 0xc0,
      level: 30,
      width: 640,
      height: 480,
      sarWidth: 1,
      sarHeight: 1,
    });
  });

  it('reads the pixel aspect ratio only from usability information that has one', () => {
    expect(parseSps(sps({ vui: { sar: 14 } }))).toMatchObject({ sarWidth: 4, sarHeight: 3 });
    expect(parseSps(sps({ vui: { sar: [40, 33] } }))).toMatchObject({
      sarWidth: 40,
      sarHeight: 33,
    });
    expect(parseSps(sps({ vui: {} }))).toMatchObject({ sarWidth: 1, sarHeight: 1 });
    // As x264 writes it: a timing, but no aspect ratio.
    expect(parseSps(sps({ vui: { timing: true } }))).toMatchObject({ sarWidth: 1, sarHeight: 1 });
  });

  it('does not take what follows a parameter set for its pixel aspect ratio', () => {
    // This size ends the set near the end of a byte, right before what follows.
    const unit = sps({ blocks: [120, 68] });
    for (let byte = 0; byte < 256; byte++) {
      const { sarWidth, sarHeight } = parseSps(Uint8Array.from([...unit, byte, byte, byte]));
      expect([byte, sarWidth, sarHeight]).toEqual([byte, 1, 1]);
    }
  });
});
