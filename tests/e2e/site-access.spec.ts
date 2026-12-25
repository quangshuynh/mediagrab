import type { Page } from '@playwright/test';
import { CDN, expect, test, until, type ExtensionSession } from './harness';

/** A page on an ordinary domain name (the fixture site under another name). */
const DOMAIN_PAGE = 'http://videos.test:4173/video.html';
const POPUP_SIZE = { width: 420, height: 580 };

interface AccessRequest {
  origins: string[];
  /** The browser's answer: "pending" while its prompt waits for the user. */
  outcome: string;
}

/**
 * Opens one of MediaGrab's pages and records the website access it asks the
 * browser for. The browser refuses a request it cannot grant straight away;
 * one it accepts waits at its prompt for the user, whom a test cannot stand in
 * for, so it stays pending.
 */
async function openRecordingRequests(
  mg: ExtensionSession,
  path: string,
  viewport = { width: 1280, height: 900 },
): Promise<Page> {
  const page = await mg.context.newPage();
  await page.setViewportSize(viewport);
  await page.addInitScript(() => {
    interface PermissionsApi {
      request(query: { origins?: string[] }): Promise<boolean>;
    }
    type Namespace = { permissions?: PermissionsApi } | undefined;
    const log: Array<{ origins: string[]; outcome: string }> = [];
    Object.assign(window, { accessRequests: log });
    const scope = globalThis as { chrome?: Namespace; browser?: Namespace };
    const patched = new Set<PermissionsApi>();
    for (const permissions of [scope.chrome?.permissions, scope.browser?.permissions]) {
      if (!permissions || patched.has(permissions)) continue;
      patched.add(permissions);
      const request = permissions.request.bind(permissions);
      permissions.request = (query) => {
        const entry = { origins: query.origins ?? [], outcome: 'pending' };
        log.push(entry);
        const answer = request(query);
        answer.then(
          (granted) => {
            entry.outcome = granted ? 'granted' : 'declined';
          },
          (error: unknown) => {
            entry.outcome = `refused: ${error instanceof Error ? error.message : String(error)}`;
          },
        );
        return answer;
      };
    }
  });
  await page.goto(mg.extensionUrl(path));
  return page;
}

function accessRequests(page: Page): Promise<AccessRequest[]> {
  return page.evaluate(
    () => (window as unknown as { accessRequests: AccessRequest[] }).accessRequests,
  );
}

/** Expects one request for `origins` that the browser accepted and is asking the user about. */
async function expectPendingRequest(page: Page, origins: string[]): Promise<void> {
  await expect.poll(() => accessRequests(page)).toHaveLength(1);
  // A refusal comes back at once; an accepted request waits for the user.
  await page.waitForTimeout(1000);
  expect(await accessRequests(page)).toEqual([{ origins, outcome: 'pending' }]);
}

test.describe('site access (shipped build)', () => {
  test.use({ build: 'standard' });

  test('installs without access to any website', async ({ mg }) => {
    const settings = await mg.extensionPage('manager.html#settings');
    await expect(
      settings.getByRole('switch', { name: 'Allow access to all websites' }),
    ).not.toBeChecked();
    await expect(settings.getByText(/No individual sites/)).toBeVisible();
  });

  test('asks the browser for access to all websites when that is turned on', async ({ mg }) => {
    const settings = await openRecordingRequests(mg, 'manager.html#settings');
    const allSites = settings.getByRole('switch', { name: 'Allow access to all websites' });
    await allSites.click();
    await expectPendingRequest(settings, ['http://*/*', 'https://*/*']);
    // Nothing changes until the user allows it.
    await expect(allSites).not.toBeChecked();
  });

  test('asks for access to a site in a form the browser accepts', async ({ mg }) => {
    const page = await mg.openPage(DOMAIN_PAGE);
    await mg.triggerAction(page);
    const tabId = await mg.tabId(page);
    const popup = await openRecordingRequests(mg, `popup.html?tab=${tabId}`, POPUP_SIZE);
    await popup.getByRole('button', { name: 'Detect automatically here' }).click();
    // Each pattern must lie within one of the manifest's optional host permissions
    // (http://*/* and https://*/*), or the browser refuses the whole request.
    await expectPendingRequest(popup, [
      'http://videos.test/*',
      'https://videos.test/*',
      'http://*.videos.test/*',
      'https://*.videos.test/*',
    ]);
  });
});

test.describe('site access and the detection list', () => {
  // The e2e build is allowed on the fixture site.
  test('does not offer automatic detection on an allowed site left off the list', async ({
    mg,
  }) => {
    await mg.updateSettings({ detection: { scope: 'allowlist-only', allowlist: ['videos.test'] } });
    const page = await mg.openPage('/video.html');
    const popup = await mg.popupFor(page);
    await expect(popup.getByText('Not on your list of sites to detect on')).toBeVisible();
    await expect(popup.getByRole('button', { name: 'Detect automatically here' })).toHaveCount(0);
  });
});

test.describe('access taken back on the extensions page of the browser', () => {
  test('stops detection at once, also in pages that are open', async ({ mg }) => {
    const page = await mg.openPage('/dynamic.html');
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(tabId, (items) => items.length >= 2);

    await mg.setInBrowser({ hostAccess: 'ON_CLICK' });
    await expect
      .poll(() => mg.worker.evaluate(() => chrome.scripting.getRegisteredContentScripts()))
      .toEqual([]);
    await page.bringToFront();
    await page.getByRole('button', { name: 'Insert audio' }).click();
    await page.waitForTimeout(2500);
    expect((await mg.tabState(tabId)).records).toHaveLength(2);

    const popup = await mg.extensionPage(`popup.html?tab=${tabId}`, POPUP_SIZE);
    await expect(popup.getByRole('button', { name: 'Detect automatically here' })).toBeVisible();
  });
});

test.describe('excluded sites', () => {
  /** The excluded site's name is the fixture site's own address. */
  const EXCLUDED = { detection: { blocklist: ['127.0.0.1'] } };

  test('excluding a site stops detection in its open pages and forgets what was found', async ({
    mg,
  }) => {
    const page = await mg.openPage('/dynamic.html');
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(tabId, (items) => items.length >= 2);
    const badge = () =>
      mg.worker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId);
    await until(badge, (text) => text === '2', { what: 'the badge to show two items' });

    await mg.updateSettings(EXCLUDED);
    const library = await mg.extensionPage('manager.html#library');
    await expect(library.getByText('Nothing detected yet')).toBeVisible();
    await until(badge, (text) => text === '', { what: 'the badge to be cleared' });

    await page.getByRole('button', { name: 'Insert audio' }).click();
    await page.waitForTimeout(2500);
    expect((await mg.tabState(tabId)).records).toEqual([]);
    expect(await badge()).toBe('');

    // Allowed again: the page is scanned once more when the user opens MediaGrab on it.
    await mg.updateSettings({ detection: { blocklist: [] } });
    await mg.popupFor(page);
    await mg.waitForRecords(tabId, (items) => items.some((r) => r.url.endsWith('tone.flac')));
  });

  test('a player from an excluded site is not scanned inside another page', async ({ mg }) => {
    await mg.updateSettings({ detection: { blocklist: ['localhost'] } });
    const page = await mg.openPage('/players/embedded.html');
    const tabId = await mg.tabId(page);
    const popup = await mg.popupFor(page);
    await until(
      () => mg.tabState(tabId),
      (state) => state.scanned,
      { what: 'the page scan' },
    );
    await popup.waitForTimeout(2500);
    const state = await mg.tabState(tabId);
    // The page itself says there is a player; what it plays stays unknown.
    expect(state.records.map((record) => [record.category, record.url])).toEqual([
      ['video', `${CDN}/players/frame-stream.html`],
    ]);
    expect(state.diagnostics.detectorFrames).toBe(1);
  });
});

test.describe('a stream whose pieces come from a server that MediaGrab may not read', () => {
  test('is tried once more, and goes on by itself when the user allows it', async ({ mg }) => {
    const run = `run-${Date.now()}-${test.info().workerIndex}`;
    const folder = `${CDN}/site-only/${run}/media/hls/fmp4/`;
    const page = await mg.openPage('/empty.html');
    const tabId = await mg.tabId(page);
    await mg.setInBrowser({ hostAccess: 'ON_CLICK' });
    await page.bringToFront();
    await page.addScriptTag({ url: '/assets/mini-player.js' });
    await page.evaluate((url) => {
      const video = document.createElement('video');
      video.controls = true;
      document.body.append(video);
      const { MiniPlayer } = window as unknown as {
        MiniPlayer: { playHls(video: HTMLVideoElement, url: string): Promise<void> };
      };
      void MiniPlayer.playHls(video, url);
      // The server lets the player of the page read all of it.
      return new Promise((playable) => video.addEventListener('canplay', playable));
    }, `${folder}master.m3u8`);
    await mg.triggerAction(page);
    const popup = await openRecordingRequests(mg, `popup.html?tab=${tabId}`, POPUP_SIZE);
    const stream = popup.getByRole('listitem').filter({ hasText: 'HLS' });
    await stream.getByRole('button', { name: 'Download' }).click();

    const allow = stream.getByRole('button', { name: 'Allow access' });
    await expect(stream).toContainText('MediaGrab needs access to localhost to read this stream.');
    await expect(stream.getByRole('button', { name: 'Retry' })).toHaveCount(0);
    const pieces = async () => {
      const response = await fetch(`${CDN}/__log`);
      const log = (await response.json()) as Array<{ path: string; origin: string | null }>;
      return log.filter(
        ({ path, origin }) =>
          path.startsWith(`/site-only/${run}/`) &&
          !path.endsWith('.m3u8') &&
          origin?.startsWith('chrome-extension://') === true,
      );
    };
    // The first piece shows what is missing. The connection may just have broken, so it is asked
    // for a second time. Nothing else is, also later on.
    await popup.waitForTimeout(2500);
    expect(await pieces()).toHaveLength(2);
    expect((await mg.jobs()).map(({ state, attempts }) => [state, attempts])).toEqual([
      ['failed', 2],
    ]);
    await allow.click();
    await expectPendingRequest(popup, ['http://localhost/*']);

    // A test cannot answer the browser's question, but it can allow it on the extensions page.
    await mg.setInBrowser({ hostAccess: 'ON_ALL_SITES' });
    const [job] = await mg.waitForJobs((jobs) => jobs.every(({ state }) => state === 'completed'));
    expect(job?.finalPath).toMatch(/\.mp4$/);
    await expect(allow).toHaveCount(0);
  });
});

test.describe('an allowed player inside a page that is not allowed', () => {
  test('keeps the stream it found when the user opens MediaGrab on the page', async ({ mg }) => {
    const page = await mg.context.newPage();
    await page.goto('http://videos.test:4173/players/embedded.html');
    const stream = `${CDN}/media/hls/fmp4/master.m3u8`;
    const library = () =>
      mg.send<{ records: Array<{ tabId: number; url: string; pageUrl: string }> }>({
        type: 'library/list',
      });
    const before = await until(
      library,
      ({ records }) => records.some((record) => record.url === stream),
      { what: "the player's stream" },
    );
    const found = before.records.find((record) => record.url === stream);

    await mg.triggerAction(page);
    const tabId = found?.tabId ?? 0;
    // The page's own detector lists the embedded player: the page has been scanned.
    const records = await mg.waitForRecords(tabId, (items) =>
      items.some((record) => record.url === `${CDN}/players/frame-stream.html`),
    );
    expect(records.find((record) => record.url === stream)).toMatchObject({
      category: 'stream',
      pageUrl: 'http://videos.test:4173/players/embedded.html',
    });
  });

  test('tells apart the lessons that a course loads one after the other', async ({ mg }) => {
    interface Entry {
      tabId: number;
      url: string;
      pageUrl: string;
      earlier: boolean;
    }
    const lessons = [
      { player: '/players/frame-stream.html', media: `${CDN}/media/hls/fmp4/master.m3u8` },
      { player: '/audio.html', media: `${CDN}/media/audio/tone.mp3` },
    ];
    const course = 'http://videos.test:4173/empty.html';
    const page = await mg.context.newPage();
    let found: Entry[] = [];
    for (const [index, { player, media }] of lessons.entries()) {
      await page.goto(`${course}?lesson=${index + 1}`);
      await page.evaluate((src) => {
        const frame = document.createElement('iframe');
        frame.src = src;
        document.body.append(frame);
      }, `${CDN}${player}`);
      const { records } = await until(
        () => mg.send<{ records: Entry[] }>({ type: 'library/list' }),
        (library) => library.records.some(({ url, earlier }) => url === media && !earlier),
        { what: `the media of lesson ${index + 1}` },
      );
      found = records;
    }
    const [first, second] = lessons.map(({ media }) => found.find(({ url }) => url === media));
    expect(first?.earlier).toBe(true);
    expect(second?.earlier).toBe(false);

    await mg.triggerAction(page);
    const tabId = second?.tabId ?? 0;
    const state = await until(
      () => mg.tabState(tabId),
      ({ pageUrl, records }) => pageUrl === `${course}?lesson=2` && records.length > 0,
      { what: 'the scan of the second lesson' },
    );
    expect(state.records.map(({ url }) => url)).not.toContain(lessons[0]?.media);
    expect(state.records.find(({ url }) => url === lessons[1]?.media)?.pageUrl).toBe(
      `${course}?lesson=2`,
    );
  });
});
