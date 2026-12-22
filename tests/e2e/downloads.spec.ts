import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import type { HistoryEntry } from '../../src/core/download/history';
import type { DownloadJob } from '../../src/core/download/types';
import type { InventoryItem } from '../../src/core/inventory/types';
import {
  expect,
  fixtureFile,
  listFiles,
  sha256,
  SITE,
  test,
  until,
  type ExtensionSession,
} from './harness';

/** Same generator as tests/server/serve.mjs. */
function generatedBytes(size: number): Buffer {
  const bytes = Buffer.alloc(size);
  for (let index = 0; index < size; index++)
    bytes[index] = (Math.imul(index, 2654435761) >>> 24) & 0xff;
  return bytes;
}

async function addLink(page: Page, href: string, text: string): Promise<void> {
  await page.evaluate(
    ([url, label]) => {
      const link = document.createElement('a');
      link.href = url ?? '';
      link.textContent = label ?? '';
      document.querySelector('main')?.append(link);
    },
    [href, text],
  );
}

async function savedFile(path: string): Promise<Buffer> {
  await until(
    () => Promise.resolve(existsSync(path) && !existsSync(`${path}.crdownload`)),
    Boolean,
    { what: `${path} to be saved`, timeout: 30_000 },
  );
  return readFileSync(path);
}

async function readStore<T>(mg: ExtensionSession, store: 'history' | 'inventory'): Promise<T[]> {
  const page = await mg.extensionPage('manager.html#history');
  return page.evaluate(
    (name) =>
      new Promise<T[]>((resolve, reject) => {
        const request = indexedDB.open('mediagrab');
        request.onerror = () => reject(new Error('open failed'));
        request.onsuccess = () => {
          const all = request.result.transaction(name).objectStore(name).getAll();
          all.onsuccess = () => resolve(all.result as T[]);
        };
      }),
    store,
  );
}

test.describe('downloads', () => {
  test('saves a direct video with the expected name and identical bytes', async ({ mg }) => {
    const page = await mg.openPage('/video.html');
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(tabId, (items) =>
      items.some((record) => record.url.endsWith('sample.mp4') && record.title != null),
    );
    const mp4 = records.find((record) => record.url.endsWith('sample.mp4'));
    if (!mp4) throw new Error('missing mp4');
    await mg.download([mp4]);
    const [job] = await mg.waitForJobs((jobs) => jobs[0]?.state === 'completed');

    const expectedPath = join(mg.downloadsDir, 'MediaGrab', '127.0.0.1', 'Test pattern (MP4).mp4');
    expect(job?.finalPath).toBe(expectedPath);
    const saved = await savedFile(expectedPath);
    expect(sha256(saved)).toBe(sha256(fixtureFile('media/video/sample.mp4')));

    // The saved file is real, playable media.
    const viewer = await mg.context.newPage();
    await viewer.goto(pathToFileURL(expectedPath).href);
    const duration = await viewer.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const video = document.querySelector('video');
          if (!video) return resolve(-1);
          if (video.readyState >= 1) return resolve(video.duration);
          video.addEventListener('loadedmetadata', () => resolve(video.duration), { once: true });
        }),
    );
    expect(duration).toBeCloseTo(3, 0);
  });

  test('records history with redacted links and adds the inventory attribution', async ({ mg }) => {
    const page = await mg.openPage('/creator.html');
    await addLink(page, '/media/audio/tone.mp3?token=secret123', 'Signed tone');
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(tabId, (items) =>
      items.some((record) => record.url.includes('token=')),
    );
    const signed = records.find((record) => record.url.includes('token='));
    if (!signed) throw new Error('missing signed link');
    await until(
      () => mg.tabState(tabId),
      (state) => state.meta?.author != null,
      { what: 'page metadata' },
    );
    await mg.download([signed]);
    await mg.waitForJobs((jobs) => jobs[0]?.state === 'completed');

    const history = await until(
      () => readStore<HistoryEntry>(mg, 'history'),
      (entries) => entries.length === 1,
    );
    expect(history[0]?.url).toBe(`${SITE}/media/audio/tone.mp3?token=REDACTED`);
    expect(JSON.stringify(history)).not.toContain('secret123');

    const inventory = await until(
      () => readStore<InventoryItem>(mg, 'inventory'),
      (items) => items.length === 1,
    );
    expect(inventory[0]).toMatchObject({
      title: 'Signed tone',
      website: '127.0.0.1',
      siteName: 'MediaGrab Fixtures',
      creator: 'MediaGrab Test Studio',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    });
  });

  const failures = [
    { name: 'a dropped connection, resumed by the browser', query: '', retriedByMediaGrab: false },
    {
      name: 'a transient server error, retried by MediaGrab',
      query: '&mode=error',
      retriedByMediaGrab: true,
    },
  ];
  for (const failure of failures) {
    test(`recovers from ${failure.name}`, async ({ mg }) => {
      const page = await mg.openPage('/downloads.html');
      const key = `recover-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      await addLink(
        page,
        `/flaky/media/video/sample.webm?key=${key}${failure.query}`,
        'Flaky webm',
      );
      const tabId = await mg.tabId(page);
      const records = await mg.waitForRecords(tabId, (items) =>
        items.some((record) => record.url.includes(key)),
      );
      const flaky = records.find((record) => record.url.includes(key));
      if (!flaky) throw new Error('missing flaky link');
      await mg.download([flaky]);
      const [job] = await mg.waitForJobs((jobs) => jobs[0]?.state === 'completed', 45_000);
      // Browsers resume or restart dropped transfers themselves; an error response at the
      // start is reported as an interruption, and MediaGrab's retry starts a new attempt.
      if (failure.retriedByMediaGrab) expect(job?.attempts).toBeGreaterThanOrEqual(2);
      else expect(job?.attempts).toBe(1);
      const saved = await savedFile(job?.finalPath ?? '');
      expect(sha256(saved)).toBe(sha256(fixtureFile('media/video/sample.webm')));
    });
  }

  test('reports a refused download clearly and does not retry it', async ({ mg }) => {
    const page = await mg.openPage('/downloads.html');
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(tabId, (items) =>
      items.some((record) => record.url.includes('/forbidden/')),
    );
    const forbidden = records.find((record) => record.url.includes('/forbidden/'));
    if (!forbidden) throw new Error('missing forbidden link');
    await mg.download([forbidden]);
    const [job] = await mg.waitForJobs((jobs) => jobs[0]?.state === 'failed');
    expect(job?.error).toContain('403');
    expect(job?.attempts).toBe(1);
    expect(listFiles(mg.downloadsDir).filter((file) => file.endsWith('.mkv'))).toEqual([]);
  });

  test('says so when a server sends a web page instead of the video', async ({ mg }) => {
    const page = await mg.openPage('/downloads.html');
    const tabId = await mg.tabId(page);
    // As a site does for a link that has expired, or after the user was signed out.
    await page.evaluate(() => {
      const link = document.createElement('a');
      link.href = '/served/expired-lesson.mp4?file=index.html&type=text%2Fhtml';
      link.textContent = 'Lesson 4';
      document.body.append(link);
    });
    const records = await mg.waitForRecords(tabId, (items) =>
      items.some((record) => record.title === 'Lesson 4'),
    );
    await mg.download(records.filter((record) => record.title === 'Lesson 4'));
    const [job] = await mg.waitForJobs((jobs) => jobs[0]?.state === 'failed');
    expect(job?.error).toContain('web page');
    expect(job?.attempts).toBe(1);
    expect(listFiles(mg.downloadsDir)).toEqual([]);
  });

  test('keeps a short sound although the server calls it a web page', async ({ mg }) => {
    const page = await mg.openPage('/downloads.html');
    const address = '/served/bell.mp3?file=media/audio/tone.mp3&type=text%2Fhtml';
    await addLink(page, address, 'Bell');
    const records = await mg.waitForRecords(await mg.tabId(page), (items) =>
      items.some((record) => record.title === 'Bell'),
    );
    await mg.download(records.filter((record) => record.title === 'Bell'));
    const [job] = await mg.waitForJobs((jobs) => jobs[0]?.state === 'completed');
    const saved = await savedFile(job?.finalPath ?? '');
    expect(sha256(saved)).toBe(sha256(fixtureFile('media/audio/tone.mp3')));
  });

  test('downloads a batch while respecting the concurrency limit', async ({ mg }) => {
    await mg.updateSettings({ downloads: { maxConcurrent: 1 } });
    const page = await mg.openPage('/downloads.html');
    const stamp = Date.now();
    for (const size of [3, 4, 5]) {
      await addLink(
        page,
        `/generated/batch-${size}-${stamp}.mp4?bytes=${size * 1048576}&rate=4194304`,
        `Batch ${size}`,
      );
    }
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(
      tabId,
      (items) => items.filter((record) => record.url.includes(`-${stamp}.mp4`)).length === 3,
    );
    await mg.download(records.filter((record) => record.url.includes(`-${stamp}.mp4`)));

    let maxActive = 0;
    const jobs = await until(
      async () => {
        const current = await mg.jobs();
        maxActive = Math.max(
          maxActive,
          current.filter((job) => job.state === 'downloading' || job.state === 'starting').length,
        );
        return current;
      },
      (current) => current.length === 3 && current.every((job) => job.state === 'completed'),
      { timeout: 60_000, what: 'the batch to finish' },
    );
    expect(maxActive).toBe(1);
    for (const job of jobs) {
      const size = Number(/batch-(\d)-/.exec(job.url)?.[1]) * 1048576;
      expect(sha256(await savedFile(job.finalPath ?? ''))).toBe(sha256(generatedBytes(size)));
    }
  });

  test('pauses, resumes and cancels downloads', async ({ mg }) => {
    const page = await mg.openPage('/downloads.html');
    const stamp = Date.now();
    await addLink(page, `/generated/pause-${stamp}.mp4?bytes=16777216&rate=2097152`, 'Pausable');
    await addLink(
      page,
      `/generated/cancel-${stamp}.mp4?bytes=16777216&rate=1048576`,
      'Cancellable',
    );
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(
      tabId,
      (items) => items.filter((record) => record.url.includes(`-${stamp}.mp4`)).length === 2,
    );
    const pausable = records.find((record) => record.url.includes('pause-'));
    const cancellable = records.find((record) => record.url.includes('cancel-'));
    if (!pausable || !cancellable) throw new Error('missing generated links');
    const [pauseJob] = await mg.download([pausable]);
    const [cancelJob] = await mg.download([cancellable]);
    // Progress polling only runs while a MediaGrab page watches the queue.
    await mg.extensionPage('manager.html#downloads');

    await mg.waitForJobs(
      (jobs) => jobs.find((job) => job.id === pauseJob?.id)?.state === 'downloading',
    );
    await mg.send({ type: 'download/action', jobId: pauseJob?.id, action: 'pause' });
    const paused = await mg.waitForJobs(
      (jobs) => jobs.find((job) => job.id === pauseJob?.id)?.state === 'paused',
    );
    const bytesAtPause = paused.find((job) => job.id === pauseJob?.id)?.bytesReceived ?? 0;
    await page.waitForTimeout(1500);
    const stillPaused = (await mg.jobs()).find((job) => job.id === pauseJob?.id);
    expect(stillPaused?.state).toBe('paused');
    expect(stillPaused?.bytesReceived).toBeLessThan(16777216);
    expect(bytesAtPause).toBeLessThan(16777216);

    await mg.send({ type: 'download/action', jobId: cancelJob?.id, action: 'cancel' });
    await mg.waitForJobs(
      (jobs) => jobs.find((job) => job.id === cancelJob?.id)?.state === 'cancelled',
    );

    await mg.send({ type: 'download/action', jobId: pauseJob?.id, action: 'resume' });
    const finished = await mg.waitForJobs(
      (jobs) => jobs.find((job) => job.id === pauseJob?.id)?.state === 'completed',
      60_000,
    );
    const done = finished.find((job) => job.id === pauseJob?.id);
    expect(sha256(await savedFile(done?.finalPath ?? ''))).toBe(sha256(generatedBytes(16777216)));
    expect(listFiles(mg.downloadsDir).some((file) => file.includes('cancel-'))).toBe(false);
  });

  test('keeps a slow server from holding up others, and cancels it cleanly', async ({ mg }) => {
    const page = await mg.openPage('/downloads.html');
    const stamp = Date.now();
    // Both links show the file's name, which must not end up twice in the saved name.
    const [slowName, quickName] = [`slow-${stamp}.mp4`, `quick-${stamp}.mp4`];
    await addLink(page, `/generated/${slowName}?bytes=4194304&rate=1048576&wait=6000`, slowName);
    await addLink(page, `/generated/${quickName}?bytes=65536`, quickName);
    const records = await mg.waitForRecords(
      await mg.tabId(page),
      (items) => items.filter((record) => record.url.includes(`-${stamp}.mp4`)).length === 2,
    );
    const slow = records.find((record) => record.url.includes('slow-'));
    const quick = records.find((record) => record.url.includes('quick-'));
    if (!slow || !quick) throw new Error('missing generated links');
    const [slowJob] = await mg.download([slow]);
    const [quickJob] = await mg.download([quick]);
    const stateOf = (jobs: DownloadJob[], job: DownloadJob | undefined) =>
      jobs.find((entry) => entry.id === job?.id)?.state;
    const jobs = await mg.waitForJobs((all) => stateOf(all, quickJob) === 'completed');
    expect(stateOf(jobs, slowJob)).toBe('starting');
    const saved = jobs.find((job) => job.id === quickJob?.id)?.finalPath ?? '';
    expect(sha256(await savedFile(saved))).toBe(sha256(generatedBytes(65536)));
    expect(saved.endsWith(join('127.0.0.1', quickName))).toBe(true);

    await mg.send({ type: 'download/action', jobId: slowJob?.id, action: 'cancel' });
    expect(stateOf(await mg.jobs(), slowJob)).toBe('cancelled');
    // The server answers only now; the browser must not go on with the download.
    await page.waitForTimeout(7000);
    const known = await mg.worker.evaluate(() => chrome.downloads.search({}));
    expect(known.filter((item) => item.url.includes(slowName))).toEqual([]);
    expect(listFiles(mg.downloadsDir).filter((file) => file.includes('slow-'))).toEqual([]);
  });

  test('leaves no partial file when cancelled between two attempts', async ({ mg }) => {
    const page = await mg.openPage('/downloads.html');
    const name = `broken-${Date.now()}.mp4`;
    // Every connection breaks off early: the browser gives up, and MediaGrab tries again.
    await addLink(page, `/generated/${name}?bytes=8388608&cut=131072`, 'Broken');
    const records = await mg.waitForRecords(await mg.tabId(page), (items) =>
      items.some((record) => record.url.includes(name)),
    );
    const [job] = await mg.download(records.filter((record) => record.url.includes(name)));
    await mg.waitForJobs(([current]) => current?.state === 'queued' && current.error != null);
    const partial = () => listFiles(mg.downloadsDir).filter((file) => !file.endsWith('.txt'));
    expect(partial()).toHaveLength(1);
    await mg.send({ type: 'download/action', jobId: job?.id, action: 'cancel' });
    await until(
      () => Promise.resolve(partial()),
      (files) => files.length === 0,
      {
        what: 'the partial file to be deleted',
      },
    );
    expect((await mg.jobs())[0]?.state).toBe('cancelled');
  });

  test('keeps both files when the same name is downloaded twice', async ({ mg }) => {
    const page = await mg.openPage('/audio.html');
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(tabId, (items) =>
      items.some((record) => record.url.endsWith('tone.wav')),
    );
    const wav = records.find((record) => record.url.endsWith('tone.wav'));
    if (!wav) throw new Error('missing wav');
    await mg.download([wav]);
    await mg.waitForJobs((jobs) => jobs.length === 1 && jobs[0]?.state === 'completed');
    await mg.download([wav]);
    const jobs = await mg.waitForJobs(
      (all) => all.length === 2 && all.every((job) => job.state === 'completed'),
    );
    const paths = jobs.map((job) => job.finalPath);
    expect(new Set(paths).size).toBe(2);
    for (const path of paths)
      expect(sha256(await savedFile(path ?? ''))).toBe(sha256(fixtureFile('media/audio/tone.wav')));
  });

  test('downloads from the popup with one click', async ({ mg }) => {
    const page = await mg.openPage('/audio.html');
    const popup = await mg.popupFor(page);
    await popup.getByRole('button', { name: /^Download Tone \(MP3\)$/ }).click();
    const [job] = await mg.waitForJobs((jobs) => jobs[0]?.state === 'completed');
    expect(sha256(await savedFile(job?.finalPath ?? ''))).toBe(
      sha256(fixtureFile('media/audio/tone.mp3')),
    );
    await expect(popup.getByText('Saved')).toBeVisible();
  });

  test('downloads a selection from the manager', async ({ mg }) => {
    const page = await mg.openPage('/audio.html');
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(tabId, (items) => items.length >= 7);
    const manager = await mg.extensionPage('manager.html#library');
    // The links only say "WAV", "FLAC" and "Opus": the files are listed by their names.
    const names = ['tone.flac', 'tone.opus', 'tone.wav'];
    for (const name of names) {
      await manager.getByRole('checkbox', { name: `Select ${name}` }).check();
    }
    await manager.getByRole('button', { name: 'Download selected' }).click();
    const jobs = await mg.waitForJobs(
      (all) => all.length === 3 && all.every((job) => job.state === 'completed'),
    );
    expect(jobs.map((job) => job.finalPath?.split(/[\\/]/).pop()).sort()).toEqual(names);
  });
});
