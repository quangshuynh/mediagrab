import type { MediaRecord } from '../../src/core/media/types';
import { CDN, expect, SITE, test } from './harness';

/** Modern players: web components, embedded frames, Media Source playback. */
test.describe('players built from web components', () => {
  test('finds media inside open, closed and nested shadow roots', async ({ mg }) => {
    const page = await mg.openPage('/players/shadow.html');
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(
      tabId,
      (items) => items.filter((item) => item.methods.includes('dom')).length >= 3,
    );
    const byUrl = new Map(records.map((record) => [record.url.replace(SITE, ''), record]));
    expect(byUrl.get('/media/video/sample.mp4')).toMatchObject({
      title: 'Shadow lesson (open)',
      domSources: ['video'],
    });
    expect(byUrl.get('/media/video/sample.webm')).toMatchObject({
      title: 'Shadow lesson (closed)',
      domSources: ['video'],
    });
    // Inserted into a shadow root after the page loaded.
    expect(byUrl.get('/media/audio/tone.mp3')).toMatchObject({
      category: 'audio',
      title: 'Nested shadow audio',
      domSources: ['audio'],
    });
  });
});

test.describe('players built from web components (toolbar button only)', () => {
  test.use({ build: 'standard' });

  test('finds shadow DOM media when the popup is opened', async ({ mg }) => {
    const page = await mg.openPage('/players/shadow.html');
    await page.waitForTimeout(1000);
    await mg.triggerAction(page);
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(
      tabId,
      (items) => items.filter((item) => item.domSources.length > 0).length >= 3,
    );
    expect(records.map((record) => record.title).sort()).toEqual([
      'Nested shadow audio',
      'Shadow lesson (closed)',
      'Shadow lesson (open)',
    ]);
  });
});

test.describe('embedded players and course lessons', () => {
  test('lists a cross-origin player and the stream it plays when its site is allowed', async ({
    mg,
  }) => {
    const page = await mg.openPage('/players/embedded.html');
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(
      tabId,
      (items) =>
        items.some((item) => item.category === 'stream') &&
        items.some((item) => item.player?.mediaSource === true),
    );
    // The page and the player's own frame both report it: it is listed once.
    const players = records.filter((record) => record.player);
    expect(players).toHaveLength(1);
    expect(players[0]).toMatchObject({
      url: `${CDN}/players/frame-stream.html`,
      title: 'Lesson 1: Welcome',
      capability: 'none',
      unsupported: { code: 'embedded-player' },
      player: { kind: 'embed', mediaSource: true },
    });
    expect(records.find((record) => record.category === 'stream')).toMatchObject({
      url: `${CDN}/media/hls/fmp4/master.m3u8`,
      title: 'Lesson 1: Welcome',
      capability: 'stream',
    });
  });

  test('follows lessons that change without reloading the page', async ({ mg }) => {
    const page = await mg.openPage('/players/classroom.html');
    const tabId = await mg.tabId(page);
    let records = await mg.waitForRecords(
      tabId,
      (items) =>
        items.some((item) => item.url.includes('master.m3u8')) &&
        items.some((item) => item.player?.kind === 'element'),
    );
    expect(records.find((record) => record.category === 'stream')).toMatchObject({
      url: `${CDN}/media/hls/fmp4/master.m3u8?token=fixture-token-1`,
      // Named after the lesson's player, so it is not saved as "master".
      title: 'Lesson 1: Welcome',
    });
    expect(records.find((record) => record.player?.kind === 'element')).toMatchObject({
      title: 'Lesson 1: Welcome',
      unsupported: { code: 'blob-url' },
      player: { mediaSource: true },
    });

    await page.getByRole('link', { name: '2. Walkthrough' }).click();
    records = await mg.waitForRecords(tabId, (items) =>
      items.some((item) => item.provider === 'loom'),
    );
    expect(records.some((record) => record.url.includes('master.m3u8'))).toBe(false);
    expect(records.find((record) => record.provider === 'loom')).toMatchObject({
      title: 'Lesson 2: Walkthrough',
      unsupported: { code: 'embedded-player' },
      player: {
        kind: 'embed',
        watchUrl: 'https://www.loom.com/share/0123456789abcdef0123456789abcdef',
      },
    });

    await page.getByRole('link', { name: '3. Recap' }).click();
    records = await mg.waitForRecords(tabId, (items) =>
      items.some((item) => item.provider === 'youtube'),
    );
    expect(records.find((record) => record.provider === 'youtube')).toMatchObject({
      title: 'Lesson 3: Recap',
      unsupported: { code: 'official-download' },
      player: { videoId: 'MGtest00001', watchUrl: 'https://www.youtube.com/watch?v=MGtest00001' },
    });

    await page.getByRole('link', { name: '4. Replay' }).click();
    records = await mg.waitForRecords(tabId, (items) =>
      items.some((item) => item.title === 'Lesson 4: Replay'),
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      unsupported: { code: 'player-not-started' },
      player: { kind: 'element', started: false, mediaSource: false },
    });
  });
});

test.describe('player guidance and diagnostics in the popup', () => {
  test('explains what each lesson offers and what to do next', async ({ mg }) => {
    const page = await mg.openPage('/players/classroom.html?lesson=3');
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(tabId, (items) => items.some((item) => item.provider === 'youtube'));
    const popup = await mg.popupFor(page);
    const status = popup.locator('span[data-page-status]');
    const list = popup.getByRole('list', { name: 'Detected media' });

    await expect(status).toHaveText('Official download required');
    await expect(list.getByRole('button', { name: 'Open on YouTube' })).toBeVisible();
    await expect(list.getByRole('button', { name: 'Open YouTube Studio' })).toBeVisible();
    await expect(list.getByRole('button', { name: /YouTube Help/ })).toBeVisible();
    // A player is explained, never offered for download.
    await expect(list.getByRole('button', { name: 'Download Lesson 3: Recap' })).toHaveCount(0);

    // The Loom frame's site was never allowed: MediaGrab cannot look inside it.
    await page.getByRole('link', { name: '2. Walkthrough' }).click();
    await expect(status).toHaveText('Additional site permission required');
    await expect(list.getByRole('button', { name: 'Allow loom.com' })).toBeVisible();
    await expect(list.getByRole('button', { name: 'Open on Loom' })).toBeVisible();

    await page.getByRole('link', { name: '4. Replay' }).click();
    await expect(status).toHaveText('Playback has not started');
    await expect(list.getByText(/Start playback, then scan again/)).toBeVisible();

    await page.getByRole('link', { name: '1. Welcome' }).click();
    await expect(status).toHaveText('Stream detected');
    // The stream and the player that shows it are one entry.
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list.locator('[data-player-status="stream"]')).toBeVisible();
  });

  test('shows diagnostics and exports them without page addresses, titles or tokens', async ({
    mg,
  }) => {
    const page = await mg.openPage('/players/classroom.html');
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(
      tabId,
      (items) =>
        items.some((item) => item.url.includes('master.m3u8')) &&
        items.some((item) => item.player?.kind === 'element'),
    );
    const popup = await mg.popupFor(page);
    await popup.getByRole('button', { name: 'Diagnostics' }).click();
    const dialog = popup.getByRole('dialog', { name: 'Diagnostics' });
    await expect(dialog.getByText('Stream detected', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Always on this site')).toBeVisible();

    const href =
      (await dialog.getByRole('link', { name: 'Save report' }).getAttribute('href')) ?? '';
    const json = decodeURIComponent(href.replace(/^data:application\/json;charset=utf-8,/, ''));
    expect(JSON.parse(json)).toMatchObject({
      format: 'mediagrab-diagnostics/1',
      page: { origin: SITE, status: 'stream' },
      detector: { state: 'active' },
    });
    for (const secret of ['fixture-token-1', 'classroom', 'lesson=', 'Welcome', 'master.m3u8']) {
      expect(json).not.toContain(secret);
    }
  });
});

test.describe('several players on one page', () => {
  test('lists each player and media item with its own status', async ({ mg }) => {
    const page = await mg.openPage('/players/several.html');
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(
      tabId,
      (items) =>
        items.some((item) => item.capability === 'direct') &&
        items.some((item) => item.url.endsWith('master.m3u8') && item.title != null) &&
        items.some((item) => item.player?.mediaSource) &&
        items.some((item) => item.title === 'Replay') &&
        items.some((item) => item.provider === 'loom') &&
        items.some((item) => item.provider === 'youtube'),
    );

    expect(records.filter((record) => record.title === 'Introduction')).toEqual([
      expect.objectContaining({ url: `${SITE}/media/video/sample.mp4`, capability: 'direct' }),
    ]);
    // The stream is named after the player that plays it, not after the idle one.
    expect(
      records.find((record) => record.url === `${CDN}/media/hls/fmp4/master.m3u8`),
    ).toMatchObject({ title: 'Course stream', capability: 'stream' });
    expect(records.find((record) => record.player?.mediaSource)).toMatchObject({
      title: 'Course stream',
      unsupported: { code: 'blob-url' },
    });
    expect(records.filter((record) => record.title === 'Replay')).toEqual([
      expect.objectContaining({
        unsupported: expect.objectContaining({ code: 'player-not-started' }),
      }),
    ]);
    expect(records.find((record) => record.provider === 'loom')).toMatchObject({
      title: 'Walkthrough on Loom',
      unsupported: { code: 'embedded-player' },
      player: { watchUrl: 'https://www.loom.com/share/fedcba9876543210fedcba9876543210' },
    });
    expect(records.find((record) => record.provider === 'youtube')).toMatchObject({
      title: 'Recap on YouTube',
      unsupported: { code: 'official-download' },
      player: { videoId: 'MGtest00002' },
    });

    const popup = await mg.popupFor(page);
    await expect(popup.locator('span[data-page-status]')).toHaveText('Stream detected');
    // Opening the popup reads the master playlist: the media playlists the
    // player fetched become parts of that one stream.
    await mg.waitForRecords(
      tabId,
      (items) => items.filter((item) => item.category === 'stream').length === 1,
    );
    const list = popup.getByRole('list', { name: 'Detected media' });
    const notices = list.locator('[data-player-status]');
    await expect(notices).toHaveCount(4);
    const statuses = await notices.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('data-player-status')),
    );
    expect(statuses.sort()).toEqual([
      'not-started',
      'official-download',
      'permission-required',
      'stream',
    ]);

    // The file and the stream can be saved; each player only says what to do next.
    await expect(list.getByRole('button', { name: 'Download Introduction' })).toBeVisible();
    await expect(list.getByRole('button', { name: 'Download', exact: true })).toHaveCount(1);
    await expect(list.getByRole('button', { name: 'Allow loom.com' })).toBeVisible();
    await expect(list.getByRole('button', { name: 'Open YouTube Studio' })).toBeVisible();
    await expect(list.getByText(/Start playback, then scan again/)).toHaveCount(1);
    for (const name of ['Course stream', 'Replay', 'Walkthrough on Loom', 'Recap on YouTube']) {
      await expect(list.getByRole('button', { name: `Download ${name}` })).toHaveCount(0);
    }
  });
});

test.describe('a player that starts later', () => {
  test('is no longer described as not started', async ({ mg }) => {
    const page = await mg.openPage('/players/several.html');
    const tabId = await mg.tabId(page);
    // The stream may be named after the player as well.
    const reason = (items: MediaRecord[]) =>
      items.find((item) => item.player && item.title === 'Replay')?.unsupported?.code;
    await mg.waitForRecords(tabId, (items) => reason(items) === 'player-not-started');
    const library = await mg.extensionPage('manager.html#library');
    const advice = library.getByText(/Start playback, then scan again/);
    await expect(advice).toHaveCount(1);

    await page.evaluate((stream) => {
      const { MiniPlayer } = window as unknown as {
        MiniPlayer: { playHls(video: Element, url: string): Promise<void> };
      };
      const player = document.querySelector('course-player[title="Replay"]');
      const video = player?.shadowRoot?.querySelector('video');
      if (!video) throw new Error('The page has no such player');
      void MiniPlayer.playHls(video, stream);
    }, `${CDN}/media/hls/fmp4/master.m3u8`);
    await mg.waitForRecords(tabId, (items) => reason(items) === 'blob-url');
    await expect(advice).toHaveCount(0);
  });
});

test.describe('embedded players and course lessons (toolbar button only)', () => {
  test.use({ build: 'standard' });

  test('lists a cross-origin player MediaGrab may not read', async ({ mg }) => {
    const page = await mg.openPage('/players/embedded.html');
    await page.waitForTimeout(1500);
    await mg.triggerAction(page);
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(tabId, (items) => items.length > 0);
    // The frame's origin was not granted, so only the player itself is visible.
    expect(records).toEqual([
      expect.objectContaining({
        url: `${CDN}/players/frame-stream.html`,
        unsupported: expect.objectContaining({ code: 'embedded-player' }),
      }),
    ]);
  });

  test('keeps scanning when the next lesson opens in the same page', async ({ mg }) => {
    const page = await mg.openPage('/players/classroom.html');
    await page.waitForTimeout(1500);
    await mg.triggerAction(page);
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(tabId, (items) => items.some((item) => item.category === 'stream'));

    // No second click on the toolbar button: the lesson changes in place.
    await page.getByRole('link', { name: '2. Walkthrough' }).click();
    const records = await mg.waitForRecords(tabId, (items) =>
      items.some((item) => item.provider === 'loom'),
    );
    expect(records.map((record) => record.title)).toEqual(['Lesson 2: Walkthrough']);
    const state = await mg.tabState(tabId);
    expect(state.pageUrl).toBe(`${SITE}/players/classroom.html?lesson=2`);
  });
});
