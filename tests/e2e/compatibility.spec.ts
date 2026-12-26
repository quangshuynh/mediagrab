import { existsSync, readFileSync } from 'node:fs';
import type { MediaRecord } from '../../src/core/media/types';
import { expect, fixtureFile, sha256, SITE, test, until } from './harness';

/**
 * Delivery patterns seen on real sites: media behind extensionless or
 * misleading addresses, streams whose players fetch rendition playlists and
 * initialisation segments by script, and pages busy enough to hide a stream
 * from a scan that starts late.
 */

async function savedFile(path: string): Promise<Buffer> {
  await until(
    () => Promise.resolve(existsSync(path) && !existsSync(`${path}.crdownload`)),
    Boolean,
    { what: `${path} to be saved`, timeout: 30_000 },
  );
  return readFileSync(path);
}

test.describe('media behind opaque addresses', () => {
  test('lists media under the name and type the server gives, and saves it intact', async ({
    mg,
  }) => {
    const page = await mg.openPage('/players/opaque.html');
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(
      tabId,
      (items) =>
        items.some((record) => record.filename === 'Lesson 42.mp4') &&
        items.some((record) => record.url.includes('4f2a9c.bin') && record.mime === 'video/mp4'),
    );
    // Extensionless, served as application/octet-stream, named by Content-Disposition.
    const fetched = records.find((record) => record.filename === 'Lesson 42.mp4');
    expect(fetched).toMatchObject({ category: 'video', capability: 'direct', container: 'mp4' });
    // A ".bin" address served as video/mp4. The element reads it in ranges (HTTP 206),
    // which must not turn it into streaming segments.
    const delivered = records.filter((record) => record.url.includes('4f2a9c.bin'));
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({ category: 'video', capability: 'direct' });
    expect(delivered[0]?.filename).toMatch(/\.mp4$/);

    if (!fetched) throw new Error('missing fetched media');
    await mg.download([fetched]);
    const [job] = await mg.waitForJobs((jobs) => jobs[0]?.state === 'completed', 30_000);
    expect(job?.finalPath).toMatch(/Lesson 42\.mp4$/);
    expect(sha256(await savedFile(job?.finalPath ?? ''))).toBe(
      sha256(fixtureFile('media/video/sample.mp4')),
    );
  });
});

test.describe('streams played by script', () => {
  test('lists a stream once, without its rendition playlists or initialisation segments', async ({
    mg,
  }) => {
    const page = await mg.openPage('/players/heavy-stream.html');
    const tabId = await mg.tabId(page);
    // The player fetches the master, both rendition playlists and their segments.
    const records = await mg.waitForRecords(
      tabId,
      (items) => items.filter((record) => record.category === 'stream').length >= 3,
    );
    const master = records.find((record) => record.url.endsWith('/hls/fmp4/master.m3u8'));
    if (!master) throw new Error('missing master playlist');
    await until(
      () => mg.tabState(tabId),
      (state) => state.segmentCount >= 4,
      { what: 'segments to be counted' },
    );

    await mg.send({ type: 'stream/analyze', tabId, mediaId: master.id });
    const state = await until(
      () => mg.tabState(tabId),
      (value) =>
        value.records.find((record) => record.id === master.id)?.stream?.state === 'ready' &&
        value.records.filter((record) => record.category === 'stream').length === 1,
      { what: 'rendition playlists to fold into the master' },
    );
    expect(state.records.find((record) => record.category === 'stream')?.id).toBe(master.id);
    expect(state.records.some((record) => /init_\d\.mp4/.test(record.url))).toBe(false);
    expect(state.records.some((record) => record.url.endsWith('.m4s'))).toBe(false);
    expect(state.diagnostics.rejected['stream-part']).toBeGreaterThanOrEqual(2);
  });
});

test.describe('streams played by the browser', () => {
  test('lists a stream once, without the pieces the browser fetches', async ({ mg }) => {
    const page = await mg.openPage('/empty.html');
    const tabId = await mg.tabId(page);
    // Recent Chromium versions play HLS without a script. This one is cut into
    // files with the names and types of whole videos.
    const played = await page.evaluate(async () => {
      const video = document.createElement('video');
      if (video.canPlayType('application/vnd.apple.mpegurl') === '') return null;
      video.muted = true;
      video.src = '/manifests/hls-named/master.m3u8';
      document.body.append(video);
      await video.play();
      await new Promise((done) => video.addEventListener('ended', done, { once: true }));
      return video.currentTime;
    });
    test.skip(played == null, 'This browser does not play HLS by itself.');
    expect(played).toBeGreaterThan(2.9);

    const records = await mg.waitForRecords(tabId, (items) =>
      items.some((record) => record.url.endsWith('/hls-named/master.m3u8')),
    );
    expect(records.filter((record) => record.category !== 'stream')).toEqual([]);
    expect((await mg.tabState(tabId)).segmentCount).toBeGreaterThanOrEqual(9);

    const master = records.find((record) => record.url.endsWith('/hls-named/master.m3u8'));
    if (!master) throw new Error('missing master playlist');
    await mg.send({ type: 'stream/analyze', tabId, mediaId: master.id });
    await mg.waitForRecords(tabId, (items) => items.length === 1);
    await mg.download([master]);
    const [job] = await mg.waitForJobs(
      (jobs) => jobs[0]?.state === 'completed' || jobs[0]?.state === 'failed',
      30_000,
    );
    expect(job).toMatchObject({ state: 'completed', error: null });
    expect(job?.stream?.outputs.map((output) => output.role)).toEqual(['muxed']);
  });

  test('leaves out the file of each quality, which the browser loads in parts', async ({ mg }) => {
    const page = await mg.openPage('/empty.html');
    const tabId = await mg.tabId(page);
    // Picture and sound are one file each, next to their playlists.
    const plays = await page.evaluate(async () => {
      const video = document.createElement('video');
      if (video.canPlayType('application/vnd.apple.mpegurl') === '') return false;
      video.muted = true;
      video.src = '/manifests/hls-single/master.m3u8';
      document.body.append(video);
      await video.play();
      await new Promise((done) => video.addEventListener('ended', done, { once: true }));
      return true;
    });
    test.skip(!plays, 'This browser does not play HLS by itself.');
    // Nothing says yet what these files are.
    const files = (items: MediaRecord[]) =>
      items.filter(({ url }) => url.includes('/main.mp4')).map(({ url }) => new URL(url).pathname);
    const before = await mg.waitForRecords(tabId, (items) => files(items).length === 2);
    expect(files(before).sort()).toEqual([
      '/joined/single/picture/main.mp4',
      '/joined/single/sound/main.mp4',
    ]);

    // The manifest says where the qualities are. Until it is read, the files are listed.
    const popup = await mg.popupFor(page);
    const list = popup.getByRole('list', { name: 'Detected media' });
    await expect(list.locator(':scope > li')).toHaveCount(1);
    await expect(list.getByRole('button', { name: 'Download', exact: true })).toBeVisible();
    const [stream, ...others] = (await mg.tabState(tabId)).records;
    expect(others).toEqual([]);
    await mg.download(stream ? [stream] : []);
    const [job] = await mg.waitForJobs(
      (jobs) => jobs[0]?.state === 'completed' || jobs[0]?.state === 'failed',
      30_000,
    );
    expect(job).toMatchObject({ state: 'completed', error: null });
    expect(job?.stream?.outputs.map((output) => output.role)).toEqual(['muxed']);
  });
});

test.describe('an advertisement in the player of a film', () => {
  test('comes after the film as soon as that plays', async ({ mg }) => {
    const page = await mg.openPage('/players/preroll.html');
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(tabId, (records) => records.some(({ title }) => title === 'The Film'));
    const popup = await mg.popupFor(page);
    const entries = popup.getByRole('list', { name: 'Detected media' }).locator(':scope > li');
    const inPlayer = entries.filter({ hasText: "Shown in the page's player." });

    await page.click('#play');
    await expect(inPlayer.filter({ hasText: 'HLS' })).toHaveCount(1);
    await expect(entries).toHaveCount(2);

    await page.click('#skip');
    await expect(inPlayer).toHaveCount(0);
    await expect(entries).toHaveCount(2);
    for (const fact of ['The Film', 'MP4', '480×270', '0:03']) {
      await expect(entries.first()).toContainText(fact);
    }
  });
});

test.describe('a video that is put away until it is started', () => {
  test('stays one entry with all its formats while a script plays one of them', async ({ mg }) => {
    const page = await mg.openPage('/players/put-away.html');
    const popup = await mg.popupFor(page);
    const entries = popup.getByRole('list', { name: 'Detected media' }).locator(':scope > li');
    await expect(entries).toHaveCount(1);
    await expect(entries).toContainText('Also as HLS and WEBM');

    await page.bringToFront();
    await page.getByRole('button', { name: 'Play The Landing' }).click();
    await expect(entries.first()).toContainText("Shown in the page's player.");
    await expect(entries).toHaveCount(1);
    for (const fact of ['The Landing', 'HLS', '0:03', 'Also as WEBM and MP4']) {
      await expect(entries).toContainText(fact);
    }
  });
});

test.describe('redirected files', () => {
  test('lists a file under the address of the page, not of the server it leads to', async ({
    mg,
  }) => {
    const page = await mg.openPage('/empty.html');
    const tabId = await mg.tabId(page);
    await page.evaluate(async () => {
      const video = document.createElement('video');
      video.src = '/redirect/served/f00d?file=media/video/sample.mp4&type=video/mp4';
      document.body.append(video);
      await new Promise((done) => video.addEventListener('loadeddata', done, { once: true }));
    });
    const records = await mg.waitForRecords(tabId, (items) =>
      items.some((record) => record.size != null && record.width != null),
    );
    expect(records).toHaveLength(1);
    expect(records[0]?.url).toContain('/redirect/');
    await mg.download(records);
    const [job] = await mg.waitForJobs((jobs) => jobs[0]?.state === 'completed', 30_000);
    expect(sha256(await savedFile(job?.finalPath ?? ''))).toBe(
      sha256(fixtureFile('media/video/sample.mp4')),
    );
  });
});

test.describe('a stream that the page loaded before MediaGrab was opened', () => {
  test('is found by following what the popup says', async ({ mg }) => {
    const page = await mg.openPage('/empty.html');
    await mg.setInBrowser({ hostAccess: 'ON_CLICK' });
    await page.goto(`${SITE}/players/heavy-stream.html`);
    const isLoaded = () =>
      page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1);
    await isLoaded();
    await mg.triggerAction(page);
    const popup = await mg.popupFor(page);
    const entries = popup.getByRole('list', { name: 'Detected media' }).locator(':scope > li');
    await expect(entries).toHaveCount(1);
    await expect(entries).toContainText(
      'choose "Detect automatically here", then reload the page.',
    );
    await expect(popup.getByRole('button', { name: 'Detect automatically here' })).toBeVisible();

    // A test cannot answer the browser's question, but it can allow it on the extensions page.
    await mg.setInBrowser({ hostAccess: 'ON_ALL_SITES' });
    await expect(entries).toContainText('before you opened MediaGrab: reload the page.');
    await page.reload();
    await isLoaded();
    await expect(entries.first()).toContainText('HLS');
    await expect(entries.first()).toContainText("Shown in the page's player.");
  });
});

test.describe('toolbar-only access on a busy page', () => {
  test.use({ build: 'standard' });

  test('reads and saves a stream from a video CDN without site access', async ({ mg }) => {
    // The CDN allows any site to read its files, but only without cookies
    // (Access-Control-Allow-Origin: *), like many video CDNs.
    const page = await mg.openPage('/players/classroom.html');
    await page.waitForFunction(
      () => document.querySelector<HTMLElement>('lesson-player')?.shadowRoot != null,
    );
    await mg.triggerAction(page);
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(tabId, (items) =>
      items.some((record) => record.url.includes('/hls/fmp4/master.m3u8')),
    );
    const master = records.find((record) => record.url.includes('/hls/fmp4/master.m3u8'));
    if (!master) throw new Error('missing master playlist');
    await mg.send({ type: 'stream/analyze', tabId, mediaId: master.id });
    const analysed = await mg.waitForRecords(tabId, (items) => {
      const state = items.find((record) => record.id === master.id)?.stream?.state;
      return state === 'ready' || state === 'failed';
    });
    const stream = analysed.find((record) => record.id === master.id);
    expect(stream?.stream).toMatchObject({ state: 'ready', error: null });

    if (!stream) throw new Error('stream disappeared');
    await mg.download([stream]);
    const [job] = await mg.waitForJobs(
      (jobs) => jobs[0]?.state === 'completed' || jobs[0]?.state === 'failed',
      60_000,
    );
    expect(job?.error ?? null).toBeNull();
    expect(job?.state).toBe('completed');
    expect(job?.stream?.outputs.map((output) => output.role)).toEqual(['muxed']);
  });

  test('reports that the stream may have been missed and how to find it', async ({ mg }) => {
    const page = await mg.openPage('/players/heavy-stream.html');
    // The player has loaded its stream before the user clicks the toolbar button.
    await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1);
    await mg.triggerAction(page);
    const tabId = await mg.tabId(page);
    const state = await until(
      () => mg.tabState(tabId),
      (value) =>
        value.scanned &&
        value.diagnostics.lastScanAt != null &&
        value.records.some((record) => record.player?.kind === 'element'),
      { what: 'the late scan' },
    );
    expect(state.diagnostics).toMatchObject({ resourceBufferFull: true, startedLate: true });
    expect(state.records.some((record) => record.category === 'stream')).toBe(false);
    expect(state.records.find((record) => record.player)?.player).toMatchObject({
      kind: 'element',
      mediaSource: true,
    });
  });
});
