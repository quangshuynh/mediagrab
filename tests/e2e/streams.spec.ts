import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import type { DownloadJob } from '../../src/core/download/types';
import type { MediaRecord } from '../../src/core/media/types';
import { findBox, readBoxes, readI32, readU32 } from '../../src/core/mp4/bytes';
import { inspectMp4, type Mp4Summary } from '../../src/core/mp4/remux';
import {
  expect,
  ExtensionSession,
  fixtureFile,
  removeFolder,
  sha256,
  test,
  until,
} from './harness';

async function analysedStream(
  mg: ExtensionSession,
  path: string,
  manifest: string,
): Promise<MediaRecord> {
  const page = await mg.openPage(path);
  const tabId = await mg.tabId(page);
  // Wait for the page link too: it supplies the stream's title.
  const records = await mg.waitForRecords(tabId, (items) =>
    items.some((record) => record.url.endsWith(manifest) && record.methods.includes('dom')),
  );
  const stream = records.find((record) => record.url.endsWith(manifest));
  if (!stream) throw new Error(`missing ${manifest}`);
  await mg.send({ type: 'stream/analyze', tabId, mediaId: stream.id });
  const analysed = await mg.waitForRecords(tabId, (items) => {
    const state = items.find((record) => record.id === stream.id)?.stream?.state;
    return state === 'ready' || state === 'unsupported' || state === 'failed';
  });
  const result = analysed.find((record) => record.id === stream.id);
  if (!result) throw new Error('stream disappeared');
  return result;
}

async function finishedStreamJob(mg: ExtensionSession): Promise<DownloadJob> {
  const jobs = await mg.waitForJobs(
    (all) => all[0]?.state === 'completed' || all[0]?.state === 'failed',
    60_000,
  );
  const job = jobs[0];
  if (!job) throw new Error('no job');
  if (job.state === 'failed') throw new Error(`stream download failed: ${job.error}`);
  return job;
}

function concat(paths: string[]): Buffer {
  return Buffer.concat(paths.map((path) => fixtureFile(path)));
}

async function outputPaths(mg: ExtensionSession, job: DownloadJob): Promise<string[]> {
  const ids = job.stream?.outputs.map((output) => output.browserDownloadId) ?? [];
  const items = await mg.worker.evaluate(
    (list) =>
      chrome.downloads
        .search({})
        .then((all) => all.filter((item) => list.includes(item.id)).map((item) => item.filename)),
    ids,
  );
  await until(() => Promise.resolve(items.every((path) => existsSync(path))), Boolean, {
    what: 'stream outputs on disk',
  });
  return items;
}

function inspect(path: string): Promise<Mp4Summary> {
  return inspectMp4(new Blob([readFileSync(path)]));
}

/** The media time each track of a saved file starts at, in seconds. */
function startsAt(path: string): number[] {
  const file = new Uint8Array(readFileSync(path));
  const moov = findBox(file, ['moov']);
  return readBoxes(file, moov?.payload, moov?.end)
    .filter((box) => box.type === 'trak')
    .map((trak) => {
      const elst = findBox(file, ['edts', 'elst'], trak.payload, trak.end);
      const mdhd = findBox(file, ['mdia', 'mdhd'], trak.payload, trak.end);
      if (!elst || !mdhd) throw new Error('a track has no edit list');
      return readI32(file, elst.payload + 12) / readU32(file, mdhd.payload + 12);
    });
}

interface Playback {
  duration: number;
  width: number;
  height: number;
  /** Bytes the browser decoded while playing and seeking (Chromium counters). */
  videoBytes: number;
  audioBytes: number;
}

/** Opens a saved file in the browser, plays it briefly and seeks to its end. */
async function playback(mg: ExtensionSession, path: string): Promise<Playback> {
  const viewer = await mg.context.newPage();
  await viewer.goto(pathToFileURL(path).href);
  const result = await viewer.evaluate(async () => {
    const media = document.querySelector<HTMLVideoElement>('video, audio');
    if (!media) throw new Error('no media element');
    const event = (name: string) =>
      new Promise<void>((resolve, reject) => {
        media.addEventListener(name, () => resolve(), { once: true });
        media.addEventListener(
          'error',
          () => reject(new Error(`media error ${media.error?.code ?? '?'}`)),
          { once: true },
        );
      });
    if (media.readyState < 1) await event('loadedmetadata');
    media.muted = true;
    await media.play();
    await new Promise((resolve) => setTimeout(resolve, 600));
    media.pause();
    const seeked = event('seeked');
    media.currentTime = Math.max(0, media.duration - 0.25);
    await seeked;
    const counters = media as HTMLVideoElement & {
      webkitVideoDecodedByteCount?: number;
      webkitAudioDecodedByteCount?: number;
    };
    return {
      duration: media.duration,
      width: media.videoWidth,
      height: media.videoHeight,
      videoBytes: counters.webkitVideoDecodedByteCount ?? 0,
      audioBytes: counters.webkitAudioDecodedByteCount ?? 0,
    };
  });
  await viewer.close();
  return result;
}

/** Files of unfinished streams in the extension's own file system. */
function temporaryFiles(extensionPage: Page): Promise<string[]> {
  return extensionPage.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const names: string[] = [];
    try {
      const folder = await root.getDirectoryHandle('mediagrab-streams');
      for await (const name of (folder as unknown as { keys(): AsyncIterable<string> }).keys()) {
        // Chromium writes to a swap file next to the real one.
        if (!name.endsWith('.crswap')) names.push(name);
      }
    } catch {
      // There is no such folder.
    }
    return names;
  });
}

test.describe('streams', () => {
  test('detects manifests from page requests and links, and lists qualities', async ({ mg }) => {
    const stream = await analysedStream(mg, '/streams.html', '/hls/ts/master.m3u8');
    expect(stream.methods).toEqual(expect.arrayContaining(['network', 'dom']));
    expect(stream.mime).toBe('application/vnd.apple.mpegurl');
    expect(stream.stream?.state).toBe('ready');
    expect(stream.stream?.analysis?.video.map((rendition) => rendition.height)).toEqual([270, 136]);
    expect(stream.duration).toBeCloseTo(3, 0);
    expect(stream.sizeIsEstimate).toBe(true);
  });

  test('does not list streaming segments as separate media', async ({ mg }) => {
    const page = await mg.openPage('/streams.html');
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(tabId, (items) =>
      items.some((record) => record.url.endsWith('master.m3u8')),
    );
    await page.evaluate(async () => {
      for (const name of ['seg000.ts', 'seg001.ts', 'seg002.ts'])
        await fetch(`/media/hls/ts/v0/${name}`);
    });
    const state = await until(
      () => mg.tabState(tabId),
      (value) => value.segmentCount >= 3,
      { what: 'segments to be counted' },
    );
    expect(state.records.some((record) => record.url.endsWith('.ts'))).toBe(false);
  });

  test('saves an HLS transport-stream quality as one MP4 file without re-encoding it', async ({
    mg,
  }) => {
    const stream = await analysedStream(mg, '/streams.html', '/hls/ts/master.m3u8');
    const low = stream.stream?.analysis?.video[1];
    await mg.download([stream], { stream: { videoId: low?.id, audioId: null, subtitleId: null } });
    const job = await finishedStreamJob(mg);
    expect(job.stream?.outputs.map((output) => output.role)).toEqual(['muxed']);
    const [path = ''] = await outputPaths(mg, job);
    expect(basename(path)).toBe('HLS (MPEG-TS, two qualities).mp4');
    const summary = await inspect(path);
    expect(summary.tracks).toEqual([
      expect.objectContaining({ kind: 'video', codec: 'avc1', samples: 72, height: 136 }),
      expect.objectContaining({ kind: 'audio', codec: 'mp4a' }),
    ]);
    const played = await playback(mg, path);
    expect(played.duration).toBeCloseTo(3, 0);
    // 240x136 pixels with a 136:135 pixel aspect ratio, shown 16:9 like the original.
    expect(played).toMatchObject({ width: 242, height: 136 });
    expect(played.videoBytes).toBeGreaterThan(0);
    expect(played.audioBytes).toBeGreaterThan(0);
  });

  test('keeps a transport stream as it is when an MP4 file cannot hold its codecs', async ({
    mg,
  }) => {
    const stream = await analysedStream(mg, '/streams-other.html', '/hls/ts-mp3/index.m3u8');
    await mg.download([stream]);
    const job = await finishedStreamJob(mg);
    const [path = ''] = await outputPaths(mg, job);
    expect(basename(path)).toBe('HLS (MPEG-TS with MP3 audio).ts');
    const saved = readFileSync(path);
    const expected = concat(
      ['seg000', 'seg001', 'seg002'].map((name) => `media/hls/ts-mp3/${name}.ts`),
    );
    expect(sha256(saved)).toBe(sha256(expected));
    // MPEG-TS packets are 188 bytes long and start with the sync byte 0x47.
    expect([saved[0], saved[188], saved[188 * 10]]).toEqual([0x47, 0x47, 0x47]);
  });

  test('joins HLS fragmented MP4 video and its separate audio track into one MP4 file', async ({
    mg,
  }) => {
    const stream = await analysedStream(mg, '/streams.html', '/hls/fmp4/master.m3u8');
    expect(stream.stream?.analysis?.video[0]?.hasMuxedAudio).toBe(false);
    expect(stream.stream?.analysis?.audio).toHaveLength(1);
    await mg.download([stream]);
    const job = await finishedStreamJob(mg);
    expect(job.stream?.outputs.map((output) => output.role)).toEqual(['muxed']);
    const [path = ''] = await outputPaths(mg, job);
    expect(basename(path)).toBe('HLS (fragmented MP4, separate audio).mp4');
    const summary = await inspect(path);
    expect(summary.tracks).toEqual([
      expect.objectContaining({ kind: 'video', codec: 'avc1', samples: 72, width: 480 }),
      expect.objectContaining({ kind: 'audio', codec: 'mp4a' }),
    ]);
    const played = await playback(mg, path);
    expect(played.duration).toBeCloseTo(3, 0);
    expect(played).toMatchObject({ width: 480, height: 270 });
    expect(played.videoBytes).toBeGreaterThan(0);
    expect(played.audioBytes).toBeGreaterThan(0);
  });

  test('joins DASH video and audio representations into one MP4 file', async ({ mg }) => {
    const stream = await analysedStream(mg, '/streams.html', '/dash/manifest.mpd');
    expect(stream.stream?.analysis?.video[0]).toMatchObject({ width: 480, height: 270 });
    await mg.download([stream]);
    const job = await finishedStreamJob(mg);
    expect(job.stream?.outputs.map((output) => output.role)).toEqual(['muxed']);
    const [path = ''] = await outputPaths(mg, job);
    expect(path).toMatch(/\.mp4$/);
    const summary = await inspect(path);
    expect(summary.tracks.map((track) => track.codec)).toEqual(['avc1', 'mp4a']);
    const played = await playback(mg, path);
    expect(played.duration).toBeCloseTo(3, 0);
    expect(played.videoBytes).toBeGreaterThan(0);
    expect(played.audioBytes).toBeGreaterThan(0);
  });

  test('lines up sound and picture by the time offsets of a DASH manifest', async ({ mg }) => {
    const stream = await analysedStream(mg, '/streams-other.html', '/manifests/dash-offset.mpd');
    await mg.download([stream]);
    const [path = ''] = await outputPaths(mg, await finishedStreamJob(mg));
    const [video = 0, audio = 0] = startsAt(path);
    // Both files skip 1024 ticks of their own; the manifest skips half a second more of the sound.
    expect(video).toBeCloseTo(1024 / 12288, 3);
    expect(audio).toBeCloseTo(1024 / 44100 + 0.5, 3);
    expect((await playback(mg, path)).audioBytes).toBeGreaterThan(0);
  });

  test('continues without a pause where a playlist announces a new timeline', async ({ mg }) => {
    const stream = await analysedStream(
      mg,
      '/streams-other.html',
      '/manifests/hls-break/master.m3u8',
    );
    await mg.download([stream]);
    const [path = ''] = await outputPaths(mg, await finishedStreamJob(mg));
    const { tracks } = await inspect(path);
    // One second is left out between the two that remain.
    expect(tracks[0]).toMatchObject({ kind: 'video', samples: 48, duration: 2 });
    expect(tracks[1]?.duration).toBeCloseTo(2.02, 1);
    expect((await playback(mg, path)).duration).toBeCloseTo(2, 0);
  });

  test('downloads tracks that are one file each over connections that break', async ({ mg }) => {
    const stream = await analysedStream(mg, '/dash-files.html', '/manifests/dash-files.mpd');
    await mg.download([stream]);
    const job = await finishedStreamJob(mg);
    expect(job.attempts).toBe(1);
    const [path = ''] = await outputPaths(mg, job);
    expect((await inspect(path)).tracks.map((track) => track.codec)).toEqual(['avc1', 'mp4a']);
    const played = await playback(mg, path);
    expect(played.duration).toBeCloseTo(3, 0);
    expect(played).toMatchObject({ width: 480, height: 270 });
    expect(played.audioBytes).toBeGreaterThan(0);
  });

  test('shows the progress of a track that is one file, and cancels it cleanly', async ({ mg }) => {
    const stream = await analysedStream(mg, '/dash-files.html', '/manifests/dash-files-slow.mpd');
    const manager = await mg.extensionPage('manager.html#downloads');
    const [job] = await mg.download([stream]);
    await expect(manager.getByText(/^\d+(\.\d)? KB of 1\d\d KB$/)).toBeVisible();
    const [current] = await mg.jobs();
    expect(current?.bytesReceived).toBeGreaterThan(0);
    expect(current?.bytesReceived).toBeLessThan(current?.totalBytes ?? 0);
    expect(await temporaryFiles(manager)).toHaveLength(1);

    await mg.send({ type: 'download/action', jobId: job?.id, action: 'cancel' });
    await until(
      () => temporaryFiles(manager),
      (names) => names.length === 0,
      { what: 'temporary files to be removed' },
    );
    expect((await mg.jobs())[0]?.state).toBe('cancelled');
  });

  test('removes temporary stream files after saving', async ({ mg }) => {
    const stream = await analysedStream(mg, '/streams.html', '/hls/ts/master.m3u8');
    await mg.download([stream]);
    await finishedStreamJob(mg);
    const manager = await mg.extensionPage('manager.html#downloads');
    await until(
      () => temporaryFiles(manager),
      (names) => names.length === 0,
      { what: 'temporary files to be removed' },
    );
  });

  test('removes the temporary files of a browser that was closed while downloading', async () => {
    const profileDir = mkdtempSync(join(tmpdir(), 'mediagrab-restart-'));
    const path = '.output/chrome-mv3-e2e';
    try {
      const first = await ExtensionSession.launch({ path, profileDir });
      try {
        const stream = await analysedStream(
          first,
          '/dash-files.html',
          '/manifests/dash-files-slow.mpd',
        );
        await first.download([stream]);
        await until(
          async () => temporaryFiles(await first.extensionPage('manager.html#downloads')),
          (names) => names.length === 1,
          { what: 'a temporary file' },
        );
      } finally {
        await first.close({ graceful: true });
      }
      const second = await ExtensionSession.launch({ path, profileDir });
      try {
        const manager = await second.extensionPage('manager.html#downloads');
        await until(
          () => temporaryFiles(manager),
          (names) => names.length === 0,
          { what: 'the leftover file to be removed' },
        );
      } finally {
        await second.close();
      }
    } finally {
      await removeFolder(profileDir);
    }
  });
});
