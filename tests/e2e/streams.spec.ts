import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DownloadJob } from '../../src/core/download/types';
import type { MediaRecord } from '../../src/core/media/types';
import { expect, fixtureFile, sha256, test, until, type ExtensionSession } from './harness';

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

async function playableDuration(mg: ExtensionSession, path: string): Promise<number> {
  const viewer = await mg.context.newPage();
  await viewer.goto(pathToFileURL(path).href);
  const duration = await viewer.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const media = document.querySelector<HTMLMediaElement>('video, audio');
        if (!media) return resolve(-1);
        if (media.readyState >= 1) return resolve(media.duration);
        media.addEventListener('loadedmetadata', () => resolve(media.duration), { once: true });
        media.addEventListener('error', () => resolve(-2), { once: true });
      }),
  );
  await viewer.close();
  return duration;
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

  test('saves an HLS transport-stream quality as one file made of its segments', async ({ mg }) => {
    const stream = await analysedStream(mg, '/streams.html', '/hls/ts/master.m3u8');
    const low = stream.stream?.analysis?.video[1];
    await mg.download([stream], { stream: { videoId: low?.id, audioId: null, subtitleId: null } });
    const job = await finishedStreamJob(mg);
    const [path] = await outputPaths(mg, job);
    expect(basename(path ?? '')).toBe('HLS (MPEG-TS, two qualities).ts');
    const saved = readFileSync(path ?? '');
    const expected = concat(
      ['seg000', 'seg001', 'seg002'].map((name) => `media/hls/ts/v1/${name}.ts`),
    );
    expect(sha256(saved)).toBe(sha256(expected));
    // MPEG-TS packets are 188 bytes long and start with the sync byte 0x47.
    expect([saved[0], saved[188], saved[188 * 10]]).toEqual([0x47, 0x47, 0x47]);
  });

  test('saves HLS fragmented MP4 video and its separate audio track as playable files', async ({
    mg,
  }) => {
    const stream = await analysedStream(mg, '/streams.html', '/hls/fmp4/master.m3u8');
    expect(stream.stream?.analysis?.video[0]?.hasMuxedAudio).toBe(false);
    expect(stream.stream?.analysis?.audio).toHaveLength(1);
    await mg.download([stream]);
    const job = await finishedStreamJob(mg);
    const paths = await outputPaths(mg, job);
    const video = paths.find((path) => path.endsWith('.mp4')) ?? '';
    const audio = paths.find((path) => path.endsWith('(audio).m4a')) ?? '';
    expect(sha256(readFileSync(video))).toBe(
      sha256(
        concat(
          ['init_0.mp4', 'seg000.m4s', 'seg001.m4s', 'seg002.m4s'].map(
            (name) => `media/hls/fmp4/stream_video/${name}`,
          ),
        ),
      ),
    );
    expect(sha256(readFileSync(audio))).toBe(
      sha256(
        concat(
          ['init_1.mp4', 'seg000.m4s', 'seg001.m4s', 'seg002.m4s', 'seg003.m4s'].map(
            (name) => `media/hls/fmp4/stream_audio/${name}`,
          ),
        ),
      ),
    );
    expect(await playableDuration(mg, video)).toBeCloseTo(3, 0);
    expect(await playableDuration(mg, audio)).toBeCloseTo(3, 0);
  });

  test('saves DASH video and audio representations as playable files', async ({ mg }) => {
    const stream = await analysedStream(mg, '/streams.html', '/dash/manifest.mpd');
    expect(stream.stream?.analysis?.video[0]).toMatchObject({ width: 480, height: 270 });
    await mg.download([stream]);
    const job = await finishedStreamJob(mg);
    const paths = await outputPaths(mg, job);
    const video = paths.find((path) => path.endsWith('.mp4')) ?? '';
    const audio = paths.find((path) => path.endsWith('.m4a')) ?? '';
    expect(sha256(readFileSync(video))).toBe(
      sha256(
        concat(
          ['init-0.m4s', 'chunk-0-00001.m4s', 'chunk-0-00002.m4s', 'chunk-0-00003.m4s'].map(
            (name) => `media/dash/${name}`,
          ),
        ),
      ),
    );
    expect(sha256(readFileSync(audio))).toBe(
      sha256(
        concat(
          [
            'init-1.m4s',
            'chunk-1-00001.m4s',
            'chunk-1-00002.m4s',
            'chunk-1-00003.m4s',
            'chunk-1-00004.m4s',
          ].map((name) => `media/dash/${name}`),
        ),
      ),
    );
    expect(await playableDuration(mg, video)).toBeCloseTo(3, 0);
  });

  test('removes temporary stream files after saving', async ({ mg }) => {
    const stream = await analysedStream(mg, '/streams.html', '/hls/ts/master.m3u8');
    await mg.download([stream]);
    await finishedStreamJob(mg);
    const manager = await mg.extensionPage('manager.html#downloads');
    const leftovers = await until(
      () =>
        manager.evaluate(async () => {
          const root = await navigator.storage.getDirectory();
          const names: string[] = [];
          try {
            const folder = await root.getDirectoryHandle('mediagrab-streams');
            for await (const name of (
              folder as unknown as { keys(): AsyncIterable<string> }
            ).keys())
              names.push(name);
          } catch {
            // The folder is gone entirely.
          }
          return names;
        }),
      (names) => names.length === 0,
      { what: 'temporary files to be removed' },
    );
    expect(leftovers).toEqual([]);
  });
});
