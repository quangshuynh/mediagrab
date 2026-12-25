#!/usr/bin/env node
/**
 * Generates the media used by the local fixture website (tests/fixtures/site).
 *
 * Every file is synthesised from FFmpeg's built-in test sources (colour bars,
 * test patterns and sine tones), so the fixtures are original works that are
 * dedicated to the public domain (CC0) and safe to redistribute.
 *
 * Usage: node scripts/generate-fixtures.mjs   (requires ffmpeg on PATH)
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const media = join(root, 'tests', 'fixtures', 'site', 'media');
const DURATION = '3';
const VIDEO_SOURCE = `testsrc2=size=480x270:rate=24:duration=${DURATION}`;
const TONE = (frequency, duration = DURATION) =>
  `sine=frequency=${frequency}:sample_rate=44100:duration=${duration}`;

function ffmpeg(args, cwd = root) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
    stdio: 'inherit',
    cwd,
  });
}

function out(...parts) {
  const path = join(media, ...parts);
  mkdirSync(dirname(path), { recursive: true });
  return path;
}

/** FFmpeg on Windows writes variant paths with backslashes; use forward slashes everywhere. */
function normalisePlaylist(path) {
  writeFileSync(path, readFileSync(path, 'utf8').split(String.fromCharCode(92)).join('/'));
}

rmSync(media, { recursive: true, force: true });
mkdirSync(media, { recursive: true });

// Video ------------------------------------------------------------------------
const h264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-b:v', '350k'];
const avInputs = ['-f', 'lavfi', '-i', VIDEO_SOURCE, '-f', 'lavfi', '-i', TONE(440)];
ffmpeg([
  ...avInputs,
  ...h264,
  '-c:a',
  'aac',
  '-b:a',
  '64k',
  '-shortest',
  '-movflags',
  '+faststart',
  out('video', 'sample.mp4'),
]);
ffmpeg([
  ...avInputs,
  '-c:v',
  'libvpx-vp9',
  '-b:v',
  '250k',
  '-deadline',
  'realtime',
  '-cpu-used',
  '8',
  '-c:a',
  'libopus',
  '-b:a',
  '48k',
  '-shortest',
  out('video', 'sample.webm'),
]);
ffmpeg([
  ...avInputs,
  ...h264,
  '-c:a',
  'aac',
  '-b:a',
  '64k',
  '-shortest',
  out('video', 'sample.mov'),
]);
ffmpeg([
  ...avInputs,
  ...h264,
  '-c:a',
  'aac',
  '-b:a',
  '64k',
  '-shortest',
  out('video', 'sample.mkv'),
]);
ffmpeg([
  '-f',
  'lavfi',
  '-i',
  `testsrc2=size=480x270:rate=24:duration=1`,
  '-frames:v',
  '1',
  '-q:v',
  '5',
  out('video', 'poster.jpg'),
]);

// Audio ------------------------------------------------------------------------
const tone = ['-f', 'lavfi', '-i', TONE(523)];
ffmpeg([...tone, '-c:a', 'libmp3lame', '-b:a', '64k', out('audio', 'tone.mp3')]);
ffmpeg([
  '-f',
  'lavfi',
  '-i',
  `sine=frequency=523:sample_rate=8000:duration=1`,
  '-c:a',
  'pcm_s16le',
  '-ac',
  '1',
  out('audio', 'tone.wav'),
]);
ffmpeg([...tone, '-c:a', 'libvorbis', '-q:a', '1', out('audio', 'tone.ogg')]);
ffmpeg([...tone, '-c:a', 'aac', '-b:a', '64k', out('audio', 'tone.m4a')]);
ffmpeg([...tone, '-c:a', 'aac', '-b:a', '64k', '-f', 'adts', out('audio', 'tone.aac')]);
ffmpeg([...tone, '-c:a', 'flac', '-ac', '1', out('audio', 'tone.flac')]);
ffmpeg([...tone, '-c:a', 'libopus', '-b:a', '32k', out('audio', 'tone.opus')]);

// Images -----------------------------------------------------------------------
const still = (size) => [
  '-f',
  'lavfi',
  '-i',
  `testsrc2=size=${size}:rate=1:duration=1`,
  '-frames:v',
  '1',
];
ffmpeg([...still('1280x720'), '-q:v', '4', out('images', 'photo-1280.jpg')]);
ffmpeg([...still('640x360'), '-q:v', '5', out('images', 'photo-640.jpg')]);
ffmpeg([...still('320x180'), '-q:v', '6', out('images', 'photo-320.jpg')]);
ffmpeg([...still('160x90'), '-q:v', '6', out('images', 'thumb-160.jpg')]);
ffmpeg([...still('400x300'), out('images', 'pattern.png')]);
ffmpeg([...still('400x300'), '-c:v', 'libwebp', '-quality', '60', out('images', 'pattern.webp')]);
ffmpeg([
  ...still('400x300'),
  '-c:v',
  'libaom-av1',
  '-still-picture',
  '1',
  '-crf',
  '40',
  '-cpu-used',
  '8',
  out('images', 'pattern.avif'),
]);
ffmpeg([...still('400x300'), '-pix_fmt', 'bgr24', out('images', 'pattern.bmp')]);
ffmpeg([
  '-f',
  'lavfi',
  '-i',
  'testsrc2=size=160x90:rate=8:duration=1',
  '-vf',
  'split[a][b];[a]palettegen=max_colors=32[p];[b][p]paletteuse',
  out('images', 'animated.gif'),
]);
ffmpeg([...still('64x64'), out('images', 'favicon.ico')]);
ffmpeg([
  '-f',
  'lavfi',
  '-i',
  'color=c=white:size=1x1:duration=1',
  '-frames:v',
  '1',
  out('images', 'pixel.gif'),
]);
writeFileSync(
  out('images', 'vector.svg'),
  `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
  <rect width="400" height="300" fill="#1f3a8a"/>
  <circle cx="200" cy="150" r="90" fill="#facc15"/>
  <path d="M170 110 L250 150 L170 190 Z" fill="#1f3a8a"/>
</svg>
`,
);

// Subtitles --------------------------------------------------------------------
writeFileSync(
  out('subtitles', 'captions-en.vtt'),
  'WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nMediaGrab test caption one.\n\n00:00:01.500 --> 00:00:03.000\nMediaGrab test caption two.\n',
);
writeFileSync(
  out('subtitles', 'captions-de.vtt'),
  'WEBVTT\n\n00:00:00.000 --> 00:00:03.000\nMediaGrab Testuntertitel.\n',
);
writeFileSync(
  out('subtitles', 'captions.srt'),
  '1\n00:00:00,000 --> 00:00:01,500\nMediaGrab test caption one.\n\n2\n00:00:01,500 --> 00:00:03,000\nMediaGrab test caption two.\n',
);
writeFileSync(
  out('subtitles', 'captions.ttml'),
  `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xml:lang="en">
  <body><div>
    <p begin="00:00:00.000" end="00:00:01.500">MediaGrab test caption one.</p>
    <p begin="00:00:01.500" end="00:00:03.000">MediaGrab test caption two.</p>
  </div></body>
</tt>
`,
);

// HLS: transport-stream VOD with two variants ----------------------------------
const source = out('video', 'sample.mp4');
ffmpeg([
  '-i',
  source,
  '-filter_complex',
  '[0:v]split=2[hi][lo];[lo]scale=240:136[lo_out]',
  '-map',
  '[hi]',
  '-map',
  '0:a',
  '-map',
  '[lo_out]',
  '-map',
  '0:a',
  ...h264,
  '-g',
  '24',
  '-keyint_min',
  '24',
  '-sc_threshold',
  '0',
  '-c:a',
  'aac',
  '-b:a',
  '64k',
  '-f',
  'hls',
  '-hls_time',
  '1',
  '-hls_playlist_type',
  'vod',
  '-hls_segment_filename',
  out('hls', 'ts', 'v%v', 'seg%03d.ts'),
  '-master_pl_name',
  'master.m3u8',
  '-var_stream_map',
  'v:0,a:0 v:1,a:1',
  out('hls', 'ts', 'v%v', 'index.m3u8'),
]);

normalisePlaylist(out('hls', 'ts', 'master.m3u8'));

// HLS: transport stream with MP3 audio, which MP4 output cannot hold as is ------
ffmpeg([
  '-i',
  source,
  '-vf',
  'scale=240:136',
  ...h264,
  '-g',
  '24',
  '-keyint_min',
  '24',
  '-sc_threshold',
  '0',
  '-c:a',
  'libmp3lame',
  '-b:a',
  '64k',
  '-f',
  'hls',
  '-hls_time',
  '1',
  '-hls_playlist_type',
  'vod',
  '-hls_segment_filename',
  out('hls', 'ts-mp3', 'seg%03d.ts'),
  out('hls', 'ts-mp3', 'index.m3u8'),
]);
normalisePlaylist(out('hls', 'ts-mp3', 'index.m3u8'));

// HLS: fragmented MP4 with a separate audio rendition ----------------------------
const fmp4Dir = join(media, 'hls', 'fmp4');
mkdirSync(join(fmp4Dir, 'stream_video'), { recursive: true });
mkdirSync(join(fmp4Dir, 'stream_audio'), { recursive: true });
ffmpeg(
  [
    '-i',
    source,
    '-map',
    '0:v',
    '-map',
    '0:a',
    ...h264,
    '-g',
    '24',
    '-keyint_min',
    '24',
    '-sc_threshold',
    '0',
    '-c:a',
    'aac',
    '-b:a',
    '64k',
    '-f',
    'hls',
    '-hls_time',
    '1',
    '-hls_playlist_type',
    'vod',
    '-hls_segment_type',
    'fmp4',
    '-hls_fmp4_init_filename',
    'init.mp4',
    '-hls_segment_filename',
    'stream_%v/seg%03d.m4s',
    '-master_pl_name',
    'master.m3u8',
    '-var_stream_map',
    'v:0,agroup:aud,name:video a:0,agroup:aud,name:audio,language:en,default:yes',
    'stream_%v/index.m3u8',
  ],
  fmp4Dir,
);
// Some FFmpeg builds write per-variant init segments next to the master playlist;
// make sure each one sits next to the media playlist that references it.
for (const variant of ['stream_video', 'stream_audio']) {
  const playlist = readFileSync(join(fmp4Dir, variant, 'index.m3u8'), 'utf8');
  const init = /#EXT-X-MAP:URI="([^"]+)"/.exec(playlist)?.[1];
  if (init && !existsSync(join(fmp4Dir, variant, init)) && existsSync(join(fmp4Dir, init))) {
    renameSync(join(fmp4Dir, init), join(fmp4Dir, variant, init));
  }
}

normalisePlaylist(join(fmp4Dir, 'master.m3u8'));

// HLS: a lesson in three qualities with separate sound, and a silent portrait clip as
// pages show next to it. Test patterns compress well, so 17 seconds of video are small.
const quiet = [
  '-c:v',
  'libx264',
  '-preset',
  'veryslow',
  '-pix_fmt',
  'yuv420p',
  '-sc_threshold',
  '0',
];
const fragmented = [
  '-f',
  'hls',
  '-hls_playlist_type',
  'vod',
  '-hls_segment_type',
  'fmp4',
  '-hls_fmp4_init_filename',
  'init.mp4',
];
const courseDir = join(media, 'hls', 'course');
mkdirSync(courseDir, { recursive: true });
ffmpeg(
  [
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=640x360:rate=12:duration=12',
    '-f',
    'lavfi',
    '-i',
    TONE(330, 12),
    '-filter_complex',
    '[0:v]split=3[a][b][high];[a]scale=240:136[low];[b]scale=480:270[medium]',
    '-map',
    '[low]',
    '-map',
    '[medium]',
    '-map',
    '[high]',
    '-map',
    '1:a',
    ...quiet,
    '-crf',
    '34',
    '-g',
    '36',
    '-keyint_min',
    '36',
    '-c:a',
    'aac',
    '-b:a',
    '32k',
    '-ac',
    '1',
    ...fragmented,
    '-hls_time',
    '3',
    '-hls_segment_filename',
    '%v/seg%03d.m4s',
    '-master_pl_name',
    'master.m3u8',
    '-var_stream_map',
    'v:0,agroup:aud,name:low v:1,agroup:aud,name:medium v:2,agroup:aud,name:high a:0,agroup:aud,name:audio,language:en,default:yes',
    '%v/index.m3u8',
  ],
  courseDir,
);
normalisePlaylist(join(courseDir, 'master.m3u8'));
const previewDir = join(media, 'hls', 'preview');
mkdirSync(previewDir, { recursive: true });
ffmpeg(
  [
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=720x900:rate=12:duration=5',
    ...quiet,
    '-crf',
    '36',
    '-g',
    '60',
    '-keyint_min',
    '60',
    '-an',
    ...fragmented,
    '-hls_time',
    '5',
    '-hls_segment_filename',
    '%v/seg%03d.m4s',
    '-master_pl_name',
    'master.m3u8',
    '-var_stream_map',
    'v:0,name:only',
    '%v/index.m3u8',
  ],
  previewDir,
);

// DASH: separate video and audio adaptation sets ---------------------------------
const dashDir = join(media, 'dash');
mkdirSync(dashDir, { recursive: true });
ffmpeg(
  [
    '-i',
    source,
    '-map',
    '0:v',
    '-map',
    '0:a',
    ...h264,
    '-g',
    '24',
    '-keyint_min',
    '24',
    '-sc_threshold',
    '0',
    '-c:a',
    'aac',
    '-b:a',
    '64k',
    '-f',
    'dash',
    '-seg_duration',
    '1',
    '-use_template',
    '1',
    '-use_timeline',
    '1',
    '-init_seg_name',
    'init-$RepresentationID$.m4s',
    '-media_seg_name',
    'chunk-$RepresentationID$-$Number%05d$.m4s',
    '-adaptation_sets',
    'id=0,streams=v id=1,streams=a',
    'manifest.mpd',
  ],
  dashDir,
);

// Protected and unsupported stream manifests (no real encryption needed: MediaGrab
// refuses them before fetching any segment) -------------------------------------
const tsMedia = readFileSync(out('hls', 'ts', 'v0', 'index.m3u8'), 'utf8');
writeFileSync(
  out('hls', 'encrypted', 'index.m3u8'),
  tsMedia
    .replace(
      '#EXT-X-MEDIA-SEQUENCE:0',
      '#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-KEY:METHOD=AES-128,URI="https://keys.invalid/key.bin"',
    )
    .replace(/seg(\d+)\.ts/g, '../ts/v0/seg$1.ts'),
);
writeFileSync(
  out('hls', 'live', 'index.m3u8'),
  '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:120\n#EXTINF:1.0,\n../ts/v0/seg000.ts\n#EXTINF:1.0,\n../ts/v0/seg001.ts\n',
);
const mpd = readFileSync(out('dash', 'manifest.mpd'), 'utf8');
writeFileSync(
  out('dash', 'protected.mpd'),
  mpd.replace(
    /(<AdaptationSet[^>]*contentType="video"[^>]*>)/,
    '$1\n\t\t\t<ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc"/>\n\t\t\t<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/>',
  ),
);

// Report -----------------------------------------------------------------------
function walk(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}
const files = walk(media);
const total = files.reduce((sum, file) => sum + statSync(file).size, 0);
console.info(`Generated ${files.length} fixture files (${(total / 1024).toFixed(0)} KiB):`);
for (const file of files)
  console.info(`  ${relative(root, file).replaceAll('\\', '/')}  ${statSync(file).size} B`);
