import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { findBox, readBoxes, readI32, readU32, type Bytes } from './bytes';
import { FragmentedSource } from './fragmented';
import { Mp4Muxer } from './muxer';
import { inspectMp4, remuxToMp4, type Mp4Sink } from './remux';
import { RemuxError } from './source';
import { TsSource, unwrapTimestamp } from './ts';

const media = fileURLToPath(new URL('../../../tests/fixtures/site/media/', import.meta.url));
const fixture = (path: string): Bytes => new Uint8Array(readFileSync(join(media, path)));

const tsSegments = ['seg000.ts', 'seg001.ts', 'seg002.ts'].map((name) =>
  fixture(`hls/ts/v0/${name}`),
);
const hlsVideo = ['init_0.mp4', 'seg000.m4s', 'seg001.m4s', 'seg002.m4s'].map((name) =>
  fixture(`hls/fmp4/stream_video/${name}`),
);
const hlsAudio = ['init_1.mp4', 'seg000.m4s', 'seg001.m4s', 'seg002.m4s', 'seg003.m4s'].map(
  (name) => fixture(`hls/fmp4/stream_audio/${name}`),
);

/** Collects the written file in memory. */
class MemorySink implements Mp4Sink {
  private buffer = new Uint8Array(1 << 16);
  length = 0;

  write(data: Bytes): Promise<void> {
    if (this.length + data.byteLength > this.buffer.byteLength) {
      let capacity = this.buffer.byteLength * 2;
      while (capacity < this.length + data.byteLength) capacity *= 2;
      const next = new Uint8Array(capacity);
      next.set(this.buffer.subarray(0, this.length));
      this.buffer = next;
    }
    this.buffer.set(data, this.length);
    this.length += data.byteLength;
    return Promise.resolve();
  }

  writeAt(position: number, data: Bytes): Promise<void> {
    if (position + data.byteLength > this.length) throw new Error('Write past the end.');
    this.buffer.set(data, position);
    return Promise.resolve();
  }

  get bytes(): Bytes {
    return this.buffer.slice(0, this.length);
  }
}

async function remux(...inputs: Array<TsSource | FragmentedSource>): Promise<Bytes> {
  const sink = new MemorySink();
  const result = await remuxToMp4(inputs, sink);
  expect(result.size).toBe(sink.length);
  return sink.bytes;
}

/** Edit list entries per track, in track order: [segment duration (ms), media time]. */
function editLists(file: Bytes): Array<Array<[number, number]>> {
  const moov = findBox(file, ['moov']);
  if (!moov) throw new Error('no moov');
  return readBoxes(file, moov.payload, moov.end)
    .filter((entry) => entry.type === 'trak')
    .map((trak) => {
      const elst = findBox(file, ['edts', 'elst'], trak.payload, trak.end);
      if (!elst) return [];
      const count = readU32(file, elst.payload + 4);
      return Array.from({ length: count }, (_, index): [number, number] => [
        readU32(file, elst.payload + 8 + index * 12),
        readI32(file, elst.payload + 12 + index * 12),
      ]);
    });
}

/** How long the samples of a track last: runs of [samples, ticks each], in track order. */
function sampleLengths(file: Bytes, track: number): Array<[number, number]> {
  const moov = findBox(file, ['moov']);
  if (!moov) throw new Error('no moov');
  const trak = readBoxes(file, moov.payload, moov.end).filter((box) => box.type === 'trak')[track];
  const stts = trak && findBox(file, ['mdia', 'minf', 'stbl', 'stts'], trak.payload, trak.end);
  if (!stts) throw new Error('no sample lengths');
  return Array.from({ length: readU32(file, stts.payload + 4) }, (_, index): [number, number] => [
    readU32(file, stts.payload + 8 + index * 8),
    readU32(file, stts.payload + 12 + index * 8),
  ]);
}

/** A copy of a segment that states another decode time for its fragment. */
function moveFragment(segment: Bytes, ticks: number): Bytes {
  const bytes = segment.slice();
  const tfdt = findBox(bytes, ['moof', 'traf', 'tfdt']);
  if (!tfdt) throw new Error('no decode time');
  const view = new DataView(bytes.buffer);
  const at = tfdt.payload + 4;
  if (bytes[tfdt.payload] === 1) view.setBigUint64(at, view.getBigUint64(at) + BigInt(ticks));
  else view.setUint32(at, view.getUint32(at) + ticks);
  return bytes;
}

function hasTool(name: string): boolean {
  try {
    execFileSync(name, ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
// Skipped on computers without FFmpeg, but never in the workflows, which install it.
const canDecode = Boolean(process.env.CI) || (hasTool('ffprobe') && hasTool('ffmpeg'));
const scratch = mkdtempSync(join(tmpdir(), 'mediagrab-mp4-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

interface ProbedStream {
  codec_name: string;
  start_time: string;
  duration: string;
  nb_read_packets: string;
  width?: number;
  height?: number;
}

/** Probes a file with ffprobe and decodes it fully with ffmpeg (errors fail the test). */
function probe(name: string, bytes: Bytes): ProbedStream[] {
  const path = join(scratch, name);
  writeFileSync(path, bytes);
  const output = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-count_packets',
      '-show_entries',
      'stream=codec_name,start_time,duration,nb_read_packets,width,height',
      '-of',
      'json',
      path,
    ],
    { encoding: 'utf8' },
  );
  // ffmpeg reports damaged pictures and sound on stderr, and still ends with 0.
  const decoded = spawnSync('ffmpeg', ['-v', 'error', '-i', path, '-f', 'null', '-'], {
    encoding: 'utf8',
  });
  expect({ status: decoded.status, errors: decoded.stderr }).toEqual({ status: 0, errors: '' });
  return (JSON.parse(output) as { streams: ProbedStream[] }).streams;
}

/** Changes a stream type in the programme map table of a transport stream copy. */
function relabelStream(segment: Bytes, from: number, to: number): Bytes {
  const bytes = segment.slice();
  const pid = (offset: number) =>
    (((bytes[offset + 1] ?? 0) & 0x1f) << 8) | (bytes[offset + 2] ?? 0);
  const section = (offset: number) => offset + 5 + (bytes[offset + 4] ?? 0);
  const packets = Array.from({ length: bytes.byteLength / 188 }, (_, index) => index * 188);
  const pat = packets.find((offset) => pid(offset) === 0);
  if (pat === undefined) throw new Error('no programme association table');
  const patSection = section(pat);
  const pmtPid = (((bytes[patSection + 10] ?? 0) & 0x1f) << 8) | (bytes[patSection + 11] ?? 0);
  const pmt = packets.find((offset) => pid(offset) === pmtPid);
  if (pmt === undefined) throw new Error('no programme map table');
  const pmtSection = section(pmt);
  const end =
    pmtSection +
    3 +
    ((((bytes[pmtSection + 1] ?? 0) & 0x0f) << 8) | (bytes[pmtSection + 2] ?? 0)) -
    4;
  let entry =
    pmtSection +
    12 +
    ((((bytes[pmtSection + 10] ?? 0) & 0x0f) << 8) | (bytes[pmtSection + 11] ?? 0));
  while (entry + 5 <= end) {
    if (bytes[entry] === from) {
      bytes[entry] = to;
      return bytes;
    }
    entry += 5 + ((((bytes[entry + 3] ?? 0) & 0x0f) << 8) | (bytes[entry + 4] ?? 0));
  }
  throw new Error('stream type not found');
}

describe('transport stream to MP4', () => {
  it('keeps every frame and the audio/video alignment of an HLS stream', async () => {
    const file = await remux(new TsSource(new Blob(tsSegments)));
    const summary = await inspectMp4(new Blob([file]));
    expect(summary.tracks).toEqual([
      expect.objectContaining({
        kind: 'video',
        codec: 'avc1',
        samples: 72,
        width: 480,
        height: 270,
      }),
      expect.objectContaining({ kind: 'audio', codec: 'mp4a', samples: 131 }),
    ]);
    expect(summary.tracks[0]?.duration).toBeCloseTo(3, 2);
    expect(summary.tracks[1]?.duration).toBeCloseTo((131 * 1024) / 44100, 3);
    // The audio starts 23 ms before the first picture, which itself is
    // presented two frames after it is decoded (B-frames).
    const [video, audio] = editLists(file);
    expect(video).toEqual([
      [23, -1],
      [3000, 7500],
    ]);
    expect(audio).toEqual([[3042, 0]]);
    expect(summary.duration).toBeCloseTo(3.042, 3);
  });

  it.runIf(canDecode)('produces a file that decodes like the original', async () => {
    const original = probe('original.ts', new Uint8Array(Buffer.concat(tsSegments)));
    const streams = probe('remuxed.mp4', await remux(new TsSource(new Blob(tsSegments))));
    expect(streams.map((stream) => stream.codec_name)).toEqual(['h264', 'aac']);
    expect(streams.map((stream) => stream.nb_read_packets)).toEqual(
      original.map((stream) => stream.nb_read_packets),
    );
    const offset = (list: ProbedStream[]) =>
      Number(list[0]?.start_time) - Number(list[1]?.start_time);
    expect(offset(streams)).toBeCloseTo(offset(original), 3);
    expect(streams[0]).toMatchObject({ width: 480, height: 270 });
  });

  it('keeps the pixel aspect ratio of scaled renditions', async () => {
    const low = ['seg000.ts', 'seg001.ts', 'seg002.ts'].map((name) => fixture(`hls/ts/v1/${name}`));
    const file = await remux(new TsSource(new Blob(low)));
    const summary = await inspectMp4(new Blob([file]));
    // 240x136 pixels shown 16:9 wide, with a 136:135 pixel aspect ratio.
    expect(summary.tracks[0]?.width).toBeCloseTo((240 * 136) / 135, 2);
    expect(summary.tracks[0]?.height).toBe(136);
    const pasp = Buffer.from(file).indexOf('pasp');
    expect(pasp).toBeGreaterThan(0);
    expect([readU32(file, pasp + 4), readU32(file, pasp + 8)]).toEqual([136, 135]);
  });

  it('continues across timeline breaks instead of leaving gaps', async () => {
    const [first] = tsSegments;
    if (!first) throw new Error('missing fixture');
    const single = await inspectMp4(new Blob([await remux(new TsSource(new Blob([first])))]));
    // The same segment twice: its timestamps go back in time at the join.
    for (const breaks of [[first.byteLength], []]) {
      const doubled = await inspectMp4(
        new Blob([await remux(new TsSource(new Blob([first, first]), { breaks }))]),
      );
      const [video, audio] = doubled.tracks;
      expect(video?.samples).toBe(2 * (single.tracks[0]?.samples ?? 0));
      expect(audio?.samples).toBe(2 * (single.tracks[1]?.samples ?? 0));
      expect(video?.duration).toBeCloseTo(2 * (single.tracks[0]?.duration ?? 0), 2);
    }
  });

  it('refuses codecs that MP4 cannot hold without conversion', async () => {
    const [first] = tsSegments;
    if (!first) throw new Error('missing fixture');
    const patched = relabelStream(first, 0x0f, 0x81);
    await expect(remux(new TsSource(new Blob([patched])))).rejects.toThrow(RemuxError);
    await expect(remux(new TsSource(new Blob([patched])))).rejects.toThrow(/AC-3 audio/);
  });

  it('unwraps 33-bit timestamps across the wrap-around', () => {
    const wrap = 2 ** 33;
    expect(unwrapTimestamp(100, wrap - 50)).toBe(wrap + 100);
    expect(unwrapTimestamp(wrap - 50, 100)).toBe(-50);
    expect(unwrapTimestamp(9000, 4000)).toBe(9000);
  });
});

describe('separate fragmented MP4 tracks to one MP4 file', () => {
  it('merges HLS video and audio renditions with their original alignment', async () => {
    const file = await remux(
      new FragmentedSource(new Blob(hlsVideo)),
      new FragmentedSource(new Blob(hlsAudio)),
    );
    const summary = await inspectMp4(new Blob([file]));
    expect(summary.tracks).toEqual([
      expect.objectContaining({
        kind: 'video',
        codec: 'avc1',
        samples: 72,
        width: 480,
        height: 270,
      }),
      expect.objectContaining({ kind: 'audio', codec: 'mp4a' }),
    ]);
    // Both renditions delay their start (83 ms and 60 ms) in the init segments.
    const [video, audio] = editLists(file);
    expect(video).toEqual([
      [23, -1],
      [3000, 1024],
    ]);
    expect(audio?.[0]?.[1]).toBe(0);
  });

  it('skips the encoder priming that DASH edit lists mark', async () => {
    const dash = (names: string[]) => new Blob(names.map((name) => fixture(`dash/${name}`)));
    const file = await remux(
      new FragmentedSource(
        dash(['init-0.m4s', 'chunk-0-00001.m4s', 'chunk-0-00002.m4s', 'chunk-0-00003.m4s']),
      ),
      new FragmentedSource(
        dash([
          'init-1.m4s',
          'chunk-1-00001.m4s',
          'chunk-1-00002.m4s',
          'chunk-1-00003.m4s',
          'chunk-1-00004.m4s',
        ]),
      ),
    );
    const [video, audio] = editLists(file);
    expect(video?.[0]?.[1]).toBe(1024);
    expect(audio?.[0]?.[1]).toBe(1024);
    expect(video).toHaveLength(1);
    expect(audio).toHaveLength(1);
  });

  it('lines tracks up by the offsets of a DASH manifest as by the edit lists of the files', async () => {
    const names = {
      video: ['chunk-0-00001.m4s', 'chunk-0-00002.m4s', 'chunk-0-00003.m4s'],
      audio: ['chunk-1-00001.m4s', 'chunk-1-00002.m4s', 'chunk-1-00003.m4s', 'chunk-1-00004.m4s'],
    };
    const merge = (init: (name: string) => Bytes, videoOffset?: number, audioOffset?: number) =>
      remux(
        new FragmentedSource(
          new Blob([init('init-0.m4s'), ...names.video.map((name) => fixture(`dash/${name}`))]),
          { timeOffset: videoOffset },
        ),
        new FragmentedSource(
          new Blob([init('init-1.m4s'), ...names.audio.map((name) => fixture(`dash/${name}`))]),
          { timeOffset: audioOffset },
        ),
      );
    const withoutEdits = (name: string) => {
      const bytes = fixture(`dash/${name}`);
      bytes.set(new TextEncoder().encode('free'), Buffer.from(bytes).indexOf('edts'));
      return bytes;
    };
    // Both files skip 1024 ticks: two pictures that are only decoded, and the priming of the encoder.
    const byEdits = editLists(await merge((name) => fixture(`dash/${name}`)));
    expect(byEdits.map((entries) => entries.map(([, time]) => time))).toEqual([[1024], [1024]]);
    expect(editLists(await merge(withoutEdits, 1024 / 12288, 1024 / 44100))).toEqual(byEdits);
  });

  it('ignores an offset beyond the end of the media, which would leave nothing to play', async () => {
    const remuxed = (timeOffset?: number) =>
      remux(new FragmentedSource(new Blob(hlsVideo), { timeOffset }));
    expect(editLists(await remuxed(3600))).toEqual(editLists(await remuxed()));
  });

  const [videoInit, firstSecond, secondSecond, thirdSecond] = hlsVideo;
  if (!videoInit || !firstSecond || !secondSecond || !thirdSecond) throw new Error('no fixture');

  it('holds the last picture through a gap, so that later pictures match the sound', async () => {
    const file = await remux(
      new FragmentedSource(new Blob([videoInit, firstSecond, thirdSecond])),
      new FragmentedSource(new Blob(hlsAudio)),
    );
    // 24 pictures a second, 512 ticks each; the last one before the gap stays for its second too.
    expect(sampleLengths(file, 0)).toEqual([
      [23, 512],
      [1, 512 + 24 * 512],
      [24, 512],
    ]);
    expect((await inspectMp4(new Blob([file]))).tracks[0]?.duration).toBeCloseTo(3, 5);
  });

  it('follows the decode time of each fragment when sample lengths do not add up to it', async () => {
    const file = await remux(
      new FragmentedSource(
        new Blob([
          videoInit,
          firstSecond,
          moveFragment(secondSecond, -100),
          moveFragment(thirdSecond, 100),
        ]),
      ),
    );
    expect(sampleLengths(file, 0)).toEqual([
      [23, 512],
      [1, 412],
      [23, 512],
      [1, 712],
      [24, 512],
    ]);
  });

  it('continues across timeline breaks of fragments instead of leaving gaps', async () => {
    const hour = 3600 * 12288;
    const joint = videoInit.byteLength + firstSecond.byteLength;
    for (const source of [
      // The same second twice: its decode time goes back at the joint.
      new FragmentedSource(new Blob([videoInit, firstSecond, firstSecond])),
      new FragmentedSource(new Blob([videoInit, firstSecond, moveFragment(thirdSecond, hour)])),
      // A break that the playlist announces, however small the jump is.
      new FragmentedSource(new Blob([videoInit, firstSecond, thirdSecond]), { breaks: [joint] }),
    ]) {
      expect(sampleLengths(await remux(source), 0)).toEqual([[48, 512]]);
    }
  });

  it.runIf(canDecode)('produces a file that decodes with both tracks', async () => {
    const streams = probe(
      'merged.mp4',
      await remux(
        new FragmentedSource(new Blob(hlsVideo)),
        new FragmentedSource(new Blob(hlsAudio)),
      ),
    );
    expect(streams.map((stream) => stream.codec_name)).toEqual(['h264', 'aac']);
    expect(streams[0]?.nb_read_packets).toBe('72');
    expect(Number(streams[0]?.start_time) - Number(streams[1]?.start_time)).toBeCloseTo(0.023, 2);
  });

  it('refuses encrypted tracks', async () => {
    const [init, ...segments] = hlsVideo;
    if (!init) throw new Error('missing fixture');
    const patched = init.slice();
    const entry = Buffer.from(patched).indexOf('avc1');
    patched.set(new TextEncoder().encode('encv'), entry);
    await expect(remux(new FragmentedSource(new Blob([patched, ...segments])))).rejects.toThrow(
      /encrypted/,
    );
  });
});

describe('MP4 structure', () => {
  it('detects a file that was cut short', async () => {
    const file = await remux(new TsSource(new Blob(tsSegments)));
    await expect(inspectMp4(new Blob([file.subarray(0, file.byteLength - 100)]))).rejects.toThrow(
      RemuxError,
    );
  });

  it('switches to 64-bit offsets and sizes for files over 4 GiB', () => {
    const muxer = new Mp4Muxer();
    muxer.header();
    const video = muxer.addTrack('video', 90_000);
    const gib = 2 ** 30;
    for (let chunk = 0; chunk < 5; chunk++) {
      muxer.addChunk(video, [{ duration: 3000, size: gib, compositionOffset: 0, sync: true }]);
    }
    muxer.describeTrack(video, {
      sampleDescription: new Uint8Array(0),
      width: 16,
      height: 16,
      start: 0,
      mediaTime: 0,
    });
    const { moov, mdatSize } = muxer.finish();
    expect(Number(new DataView(mdatSize.buffer).getBigUint64(0))).toBe(5 * gib + 16);
    expect(findBox(moov, ['moov', 'trak', 'mdia', 'minf', 'stbl', 'co64'])).not.toBeNull();
  });
});
