import type { Page } from '@playwright/test';
import type { DownloadJob } from '../../src/core/download/types';
import { type MediaRecord } from '../../src/core/media/types';
import type { LibraryEntry } from '../../src/core/api';
import { CDN, expect, type ExtensionSession, SITE, test, until } from './harness';

/**
 * A synthetic course page, built after what a real classroom does: each lesson
 * is a stream whose address is signed anew for every request, the qualities get
 * other addresses in every answer, and the next lesson replaces the page's
 * content without loading a new page. It says nothing about any live site.
 */

interface LogEntry {
  path: string;
  status: number | null;
  referer: string | null;
}

/** A name by which a test finds its own requests, also when the server has served tests before. */
const newRun = (name: string) => `${name}-${Date.now().toString(36)}`;

/** What the video service was asked for in one test, found by the run in its signed addresses. */
async function requestsOf(run: string) {
  const log = (await (await fetch(`${CDN}/__log`)).json()) as LogEntry[];
  return log.flatMap((entry) => {
    const { pathname, searchParams } = new URL(entry.path, CDN);
    if (!pathname.startsWith('/signed/')) return [];
    const [, , ticket = '', file] = pathname.split('/');
    const claims = readClaims(
      file == null ? (searchParams.get('token')?.split('.')[1] ?? '') : ticket,
    );
    if (claims?.run !== run) return [];
    const kind = file == null ? 'stream' : file.endsWith('.m3u8') ? 'quality' : 'segment';
    // Requests of the page say where they come from. MediaGrab's do not.
    const own = entry.referer == null;
    return [{ kind, status: entry.status, own, quality: claims.playlist?.split('/').at(-2) }];
  });
}

/** What an address of the video service says about itself. */
interface Claims {
  run?: string;
  /** The file behind the address of a quality, and the answer that named this address. */
  playlist?: string;
  answer?: number;
}
function readClaims(encoded: string): Claims | null {
  try {
    return JSON.parse(Buffer.from(encoded, 'base64url').toString()) as Claims;
  } catch {
    return null;
  }
}
const isPlaylist = (request: { kind: string }) => request.kind === 'quality';
const askedByMediaGrab = async (run: string) =>
  (await requestsOf(run)).filter((request) => request.own);

const lesson = (number: number) => `fixtureLesson${String(number).padStart(7, '0')}`;
const PREVIEW = 'fixturePreview0000001';
const streamOf = (records: MediaRecord[], asset: string) =>
  records.find((record) => record.stream && record.url.includes(asset));
const parts = (records: MediaRecord[]) => records.filter((record) => record.partOf);

/** Waits until the players of a page have loaded all they ask for. */
async function settled(mg: ExtensionSession, tabId: number): Promise<MediaRecord[]> {
  let before = '';
  let same = 0;
  return until(
    async () => {
      const { records } = await mg.tabState(tabId);
      const now = JSON.stringify(records.map((record) => [record.id, record.duration]));
      same = now === before && records.length > 0 ? same + 1 : 0;
      before = now;
      return records;
    },
    () => same >= 8,
    { what: 'the page to settle', timeout: 30_000 },
  );
}

test.describe('a course page with signed streams', () => {
  test('ties the lesson, its preview and their qualities together without asking the service', async ({
    mg,
  }) => {
    const run = newRun('tied');
    const page = await mg.openPage(`/players/course.html?again=4&preview&run=${run}`);
    const records = await settled(mg, await mg.tabId(page));
    const player = records.find((record) => record.player && !record.preview);
    // The page asked five times for the lesson, with a new address each time.
    const pageRequests = (await requestsOf(run)).filter((request) => request.kind === 'stream');
    expect(pageRequests).toHaveLength(6);
    expect(player).toBeDefined();
    expect(streamOf(records, lesson(1))).toMatchObject({
      title: 'Lesson 1: Welcome',
      preview: false,
      shownBy: { players: [player?.id] },
    });
    // The silent clip is not another lesson, and does not get the lesson's name.
    expect(streamOf(records, PREVIEW)).toMatchObject({ title: null, preview: true });
    const others = records.filter((record) => record.stream && !record.partOf);
    expect(others).toHaveLength(2);
    expect(parts(records).length).toBeGreaterThanOrEqual(5);
    expect(await askedByMediaGrab(run)).toEqual([]);
  });

  for (const [name, option] of [
    ['when it loads after the address has changed', ''],
    ['when it loads before the address changes', '&early=400'],
    ['when the lesson before is loaded once more', '&late=1200'],
  ] as const) {
    test(`shows only the next lesson ${name}`, async ({ mg }) => {
      const page = await mg.openPage(`/players/course.html?run=next${option}`);
      const tabId = await mg.tabId(page);
      await settled(mg, tabId);
      await page.click('[data-lesson="2"]');
      await page.waitForFunction(() => document.title.startsWith('Lesson 2'));
      if (option.includes('late')) await page.waitForTimeout(1500);
      const records = await settled(mg, tabId);
      expect(streamOf(records, lesson(1))).toBeUndefined();
      const stream = streamOf(records, lesson(2));
      expect(stream).toMatchObject({ title: 'Lesson 2: Your first project' });
      expect(parts(records).map((part) => part.partOf?.stream)).toEqual(
        parts(records).map(() => stream?.id),
      );
      const rest = records.filter((record) => !record.partOf && record !== stream);
      expect(rest.map((record) => [record.title, record.player?.kind])).toEqual([
        ['Lesson 2: Your first project', 'element'],
      ]);
    });
  }

  for (const [name, rate] of [
    ['', 1],
    // The browser then tells of the qualities before the page can tell of their stream.
    [', on a slow computer too', 8],
  ] as const) {
    test(`keeps the preview that stays, and no leftovers of the first lesson${name}`, async ({
      mg,
    }) => {
      const page = await mg.openPage('/players/course.html?preview&run=stays');
      const tabId = await mg.tabId(page);
      await settled(mg, tabId);
      const session = await mg.context.newCDPSession(page);
      await session.send('Emulation.setCPUThrottlingRate', { rate });
      await page.click('[data-lesson="3"]');
      await page.waitForFunction(() => document.title.startsWith('Lesson 3'));
      const records = await settled(mg, tabId);
      const main = records.filter((record) => record.stream && !record.partOf);
      expect(main.map((record) => [record.title, record.preview === true]).sort()).toEqual([
        [null, true],
        ['Lesson 3: Working with others', false],
      ]);
      const stream = streamOf(records, lesson(3));
      expect(parts(records).length).toBeGreaterThan(0);
      expect(parts(records).every((part) => part.partOf?.stream === stream?.id)).toBe(true);
    });
  }

  test('ties a quality that the player goes on to later to the lesson, not to the clip', async ({
    mg,
  }) => {
    const run = newRun('climbs');
    const page = await mg.openPage(`/players/course.html?preview&climb=2500&run=${run}`);
    const tabId = await mg.tabId(page);
    const ofLesson = (records: MediaRecord[]) => {
      const stream = streamOf(records, lesson(1));
      return parts(records).filter((part) => part.partOf?.stream === stream?.id);
    };
    // The first ones were asked for while both players were loading. The next two were not.
    const records = await mg.waitForRecords(tabId, (items) => ofLesson(items).length === 2);
    const preview = streamOf(records, PREVIEW);
    expect(parts(records).filter((part) => part.partOf?.stream === preview?.id)).toEqual([]);
    expect((await askedByMediaGrab(run)).length).toBe(0);
  });

  test('tells streams and players apart by their length when nothing names them', async ({
    mg,
  }) => {
    const page = await mg.openPage('/players/course.html?preview&anonymous&run=lengths');
    const tabId = await mg.tabId(page);
    const records = await settled(mg, tabId);
    const [stream, clip] = [streamOf(records, lesson(1)), streamOf(records, PREVIEW)];
    // Both players began at the same time. MediaGrab says so instead of guessing.
    expect(stream).toMatchObject({ title: null, shownBy: { by: null } });
    expect(stream?.shownBy?.players).toHaveLength(2);

    for (const { id } of [stream, clip].filter((record) => record != null)) {
      await mg.send({ type: 'stream/analyze', tabId, mediaId: id });
    }
    const read = (await mg.tabState(tabId)).records;
    expect(streamOf(read, lesson(1))).toMatchObject({
      title: 'Lesson 1: Welcome',
      preview: false,
      shownBy: { by: 'length' },
    });
    expect(streamOf(read, PREVIEW)).toMatchObject({ preview: true, shownBy: { by: 'length' } });
  });

  test('keeps the clip beside the next lesson, not the stream of the one before', async ({
    mg,
  }) => {
    const page = await mg.openPage('/players/course.html?preview&anonymous&run=clip-stays');
    const tabId = await mg.tabId(page);
    await settled(mg, tabId);
    await page.click('[data-lesson="2"]');
    await mg.waitForRecords(tabId, (records) => streamOf(records, lesson(2)) != null);
    await settled(mg, tabId);
    // Mostly only the lengths tell which of the first two streams the player of the clip shows.
    const popup = await mg.popupFor(page);
    const entries = popup.getByRole('list', { name: 'Detected media' }).locator(':scope > li');
    await expect(entries.filter({ hasText: '≈ 25 KB' })).toContainText('Preview clip');
    await expect(entries).toHaveCount(2);
    const { records } = await mg.tabState(tabId);
    expect(streamOf(records, PREVIEW)).toBeDefined();
    expect(streamOf(records, lesson(2))?.title).toBe('Lesson 2: Your first project');
    expect(streamOf(records, lesson(1))).toBeUndefined();
  });
});

test.describe('the last quality that a player asks for', () => {
  for (const [place, framed] of [
    ['on the page itself', ''],
    ['in one frame for all lessons', '&framed=stays'],
  ] as const) {
    for (const [moment, option, reached] of [
      ['just before the user goes on', 'climb=600&ahead', 'high'],
      // By then the video has played for more than two seconds.
      ['while the page gets the next lesson', 'climb=1100&after=2000', 'medium'],
    ] as const) {
      test(`is not taken for the next lesson, ${place}: ${moment}`, async ({ mg }) => {
        const run = newRun('climb');
        const page = await mg.openPage(`/players/course.html?${option}${framed}&run=${run}`);
        const tabId = await mg.tabId(page);
        const askedByPage = async (quality: string) =>
          (await requestsOf(run)).filter((request) => !request.own && request.quality === quality);
        await expect.poll(async () => (await askedByPage(reached)).length).toBeGreaterThan(0);
        await page.click('[data-lesson="2"]');
        await mg.waitForRecords(tabId, (records) => streamOf(records, lesson(2)) != null);
        // Both lessons went up to the best quality.
        await expect
          .poll(async () => (await askedByPage('high')).filter(isPlaylist).length)
          .toBe(2);
        // For five seconds after a change of address, late requests are overlooked anyway.
        await page.waitForTimeout(5000);
        const popup = await mg.popupFor(page);
        await popup.waitForTimeout(1000);
        const records = await settled(mg, tabId);
        const streams = records.filter((record) => record.stream && !record.partOf);
        expect(streams.map(({ title }) => title)).toEqual(['Lesson 2: Your first project']);
        // The qualities that are counted to it were all named by one answer of the service.
        const answers = parts(records).map(
          ({ url }) => readClaims(new URL(url).pathname.split('/')[2] ?? '')?.answer,
        );
        expect(answers.length).toBeGreaterThan(0);
        expect(new Set(answers).size).toBe(1);
      });
    }
  }
});

test.describe('lessons that a video service plays in a frame', () => {
  /** The lessons whose streams are listed for the page that is shown. */
  const lessonsIn = (records: MediaRecord[]) =>
    records
      .filter((record) => record.stream && !record.partOf)
      .map((record) => Number(/fixtureLesson(\d+)/.exec(record.url)?.[1]));

  for (const [name, framed] of [
    ['when a new frame takes the place of the one before', 'anew'],
    ['when the frame goes on and has its new name later than its address', 'stays'],
  ] as const) {
    test(`are kept with their names ${name}`, async ({ mg }) => {
      const page = await mg.openPage(`/players/course.html?framed=${framed}&after=700&run=framed`);
      const tabId = await mg.tabId(page);
      await mg.waitForRecords(tabId, (items) => lessonsIn(items).includes(1));
      await settled(mg, tabId);
      for (const number of [2, 3, 1]) {
        await page.click(`[data-lesson="${number}"]`);
        await mg.waitForRecords(tabId, (items) => lessonsIn(items).includes(number));
        // By then the page has told what has become of the frame.
        await page.waitForTimeout(2000);
        const { records } = await mg.tabState(tabId);
        expect(lessonsIn(records)).toEqual([number]);
        expect(streamOf(records, lesson(number))?.title).toMatch(new RegExp(`^Lesson ${number}`));
      }
    });
  }

  test('are earlier ones once the frame has gone on to the next', async ({ mg }) => {
    const page = await mg.openPage(`/players/course.html?framed=stays&run=one-frame`);
    const tabId = await mg.tabId(page);
    await settled(mg, tabId);
    for (const number of [2, 3]) {
      await page.click(`[data-lesson="${number}"]`);
      await mg.waitForRecords(tabId, (items) => lessonsIn(items).includes(number));
      await settled(mg, tabId);
    }
    // The popup looks at the page anew, and the frame still knows of all that it has loaded.
    const popup = await mg.popupFor(page);
    const entries = popup.getByRole('list', { name: 'Detected media' }).locator(':scope > li');
    await popup.waitForTimeout(2000);
    expect(lessonsIn((await mg.tabState(tabId)).records)).toEqual([3]);
    await popup.getByRole('combobox', { name: 'Show media of' }).selectOption('This site');
    await expect(entries).toHaveCount(3);
    await expect(entries.filter({ has: popup.locator('[data-place]') })).toHaveCount(2);
  });

  test('are out of the way too when the user went through them quickly', async ({ mg }) => {
    const page = await mg.openPage(`/players/course.html?framed=stays&run=quickly`);
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(tabId, (items) => lessonsIn(items).includes(1));
    for (const number of [2, 3]) {
      // Nobody looks at a lesson for less time than this.
      await page.waitForTimeout(200);
      await page.click(`[data-lesson="${number}"]`);
      await mg.waitForRecords(tabId, (items) => lessonsIn(items).includes(number));
    }
    // The frame may tell of the first two only now that the page shows the third.
    const popup = await mg.popupFor(page);
    await popup.waitForTimeout(2500);
    const { records: current } = await mg.tabState(tabId);
    expect(lessonsIn(current)).toEqual([3]);
    expect(streamOf(current, lesson(3))?.title).toMatch(/^Lesson 3/);
    const { records } = await mg.send<{ records: MediaRecord[] }>({ type: 'library/list' });
    expect(new Set(lessonsIn(records))).toEqual(new Set([1, 2, 3]));
  });
});

test.describe('lessons that a script plays in one player', () => {
  // The markup goes on naming the first lesson's stream, and browsers that can play such streams
  // turn to it whenever the script lets go of the player.
  for (const [name, option, kept] of [
    ['on one page', '', [1, 2, 3]],
    ['with an address for each', '&routes', [3]],
  ] as const) {
    test(`have their own streams and names, ${name}`, async ({ mg }) => {
      const page = await mg.openPage(`/players/same-player.html?gap=150&run=one-player${option}`);
      const tabId = await mg.tabId(page);
      const isNamed = (number: number) => (records: MediaRecord[]) =>
        streamOf(records, lesson(number))?.title === `Lesson ${number}`;
      await mg.waitForRecords(tabId, isNamed(1));
      for (const number of [2, 3]) {
        await page.click(`[data-lesson="${number}"]`);
        await mg.waitForRecords(tabId, isNamed(number));
        // For five seconds MediaGrab overlooks what the page before asks for once more.
        if (number === 2) await page.waitForTimeout(5500);
      }
      const records = await settled(mg, tabId);
      const streams = records.filter((record) => record.stream && !record.partOf);
      const found = streams.map(({ url, title }) => [/fixture\w+/.exec(url)?.[0], title]);
      expect(found.sort()).toEqual(kept.map((number) => [lesson(number), `Lesson ${number}`]));
      const player = records.find((record) => record.player);
      expect(player?.title).toBe('Lesson 3');
      expect(player?.thumbnailUrl).toBe(`${SITE}/media/images/photo-1280.jpg`);
      expect(streamOf(records, lesson(3))?.shownBy).toMatchObject({ players: [player?.id] });
      expect(records.filter((record) => !record.stream && !record.player)).toEqual([]);
    });
  }

  test('are listed once they were read, even if they are named like a quality', async ({ mg }) => {
    const page = await mg.openPage(`/players/same-player.html?routes&named=variant&run=named`);
    const tabId = await mg.tabId(page);
    for (const number of [2, 3]) {
      await settled(mg, tabId);
      await page.click(`[data-lesson="${number}"]`);
      await mg.waitForRecords(tabId, (records) => streamOf(records, lesson(number)) != null);
    }
    const popup = await mg.popupFor(page);
    const entries = popup.getByRole('list', { name: 'Detected media' }).locator(':scope > li');
    await expect(entries.first().getByRole('combobox', { name: 'Video quality' })).toBeVisible();
    await expect(entries).toHaveCount(1);
    await expect(entries.first()).toContainText('Lesson 3');
  });
});

test.describe('the course page in the popup', () => {
  const listOf = (popup: Page) => popup.getByRole('list', { name: 'Detected media' });
  /** The entries themselves, without what opens beneath them. */
  const entries = (popup: Page) => listOf(popup).locator(':scope > li');
  const statusOf = (popup: Page) => popup.locator('span[data-page-status]');

  test('lists the lesson and its preview once each, and asks for each only once', async ({
    mg,
  }) => {
    const run = newRun('popup');
    const page = await mg.openPage(`/players/course.html?again=4&preview&run=${run}`);
    await settled(mg, await mg.tabId(page));
    const popup = await mg.popupFor(page);
    await expect(statusOf(popup)).toHaveText('Stream detected');
    await expect(entries(popup)).toHaveCount(2);
    const [first, second] = [entries(popup).nth(0), entries(popup).nth(1)];
    await expect(first).toContainText('Lesson 1: Welcome');
    await expect(first.getByRole('combobox', { name: 'Video quality' })).toBeVisible();
    await expect(first.locator('[data-player-status="stream"]')).toBeVisible();
    // The short clip is told apart from the lesson, and comes after it.
    await expect(second).toContainText('Preview clip');
    await expect(second.locator('[data-preview]')).toBeVisible();

    const more = popup.locator('[data-unassigned]');
    await expect(more).toContainText(/more playlists/);
    await more.getByRole('button').click();
    await expect(more).toContainText('The page does not say of which one.');
    // The master playlist of each stream, and one of its qualities: nothing else, and nothing twice.
    const asked = await askedByMediaGrab(run);
    expect(asked.map((request) => request.kind).sort()).toEqual([
      'quality',
      'quality',
      'stream',
      'stream',
    ]);
  });

  test('says that the service refuses a lesson, and leaves the service alone', async ({ mg }) => {
    const run = newRun('refused');
    const page = await mg.openPage(`/players/course.html?again=4&restricted&run=${run}`);
    await settled(mg, await mg.tabId(page));
    const popup = await mg.popupFor(page);
    await expect(entries(popup)).toHaveCount(1);
    await expect(popup.locator('[data-stream-failure="refused"]')).toContainText('HTTP 403');
    await expect(statusOf(popup)).toHaveText('Stream found, but not available');
    // MediaGrab may read this server: no permission would help.
    await expect(popup.locator('[data-access-notice]')).toHaveCount(0);
    expect(await askedByMediaGrab(run)).toHaveLength(1);
    await popup.getByRole('button', { name: 'Check again' }).click();
    await expect
      .poll(async () => (await askedByMediaGrab(run)).map((request) => request.status))
      .toEqual([403, 403]);

    // The diagnostics say it too, and a scan that the user asks for asks the service once more.
    await popup.getByRole('button', { name: 'Diagnostics' }).click();
    const dialog = popup.getByRole('dialog', { name: 'Diagnostics' });
    await expect(dialog.getByText('Refused by the server (HTTP 403)')).toBeVisible();
    await dialog.getByRole('button', { name: 'Scan and check again' }).click();
    await expect.poll(async () => (await askedByMediaGrab(run)).length).toBe(3);

    // Only opening MediaGrab does not.
    const next = await mg.popupFor(page);
    await expect(next.locator('[data-stream-failure="refused"]')).toBeVisible();
    await page.waitForTimeout(500);
    expect(await askedByMediaGrab(run)).toHaveLength(3);
  });

  test('says when the address of a lesson has expired, without asking for it', async ({ mg }) => {
    const run = newRun('expired');
    const page = await mg.openPage(`/players/course.html?ttl=3&run=${run}`);
    const tabId = await mg.tabId(page);
    const [found] = (await settled(mg, tabId)).filter((record) => record.stream);
    const claims = new URL(found?.url ?? '').searchParams.get('token')?.split('.')[1] ?? '';
    const { exp } = JSON.parse(Buffer.from(claims, 'base64url').toString()) as { exp: number };
    await page.waitForTimeout(Math.max(0, exp * 1000 - Date.now()) + 1100);
    const popup = await mg.popupFor(page);
    await expect(popup.locator('[data-stream-failure="expired"]')).toContainText('Reload the page');
    expect(await askedByMediaGrab(run)).toEqual([]);
    // As the message says, the page brings a new address.
    await page.reload();
    await expect(entries(popup).getByRole('combobox', { name: 'Video quality' })).toBeVisible();
  });
});

test.describe('lessons that were open before', () => {
  const entries = (page: Page) =>
    page.getByRole('list', { name: 'Detected media' }).locator(':scope > li');

  test('are out of the way, and can still be found and saved', async ({ mg }) => {
    const run = newRun('earlier');
    const page = await mg.openPage(`/players/course.html?run=${run}`);
    const tabId = await mg.tabId(page);
    await settled(mg, tabId);
    await page.click('[data-lesson="2"]');
    await page.waitForFunction(() => document.title.startsWith('Lesson 2'));
    await settled(mg, tabId);

    const popup = await mg.popupFor(page);
    await expect(entries(popup)).toHaveCount(1);
    await expect(entries(popup)).toContainText('Lesson 2: Your first project');
    await expect(entries(popup).getByRole('combobox', { name: 'Video quality' })).toBeVisible();

    await popup.getByRole('combobox', { name: 'Show media of' }).selectOption('This site');
    await expect(entries(popup)).toHaveCount(2);
    const earlier = entries(popup).nth(1);
    await expect(earlier).toContainText('Lesson 1: Welcome');
    await expect(earlier.locator('[data-place]')).toHaveText('Earlier page');
    // What the header says is about the page in front.
    await expect(popup.getByText('1 found')).toBeVisible();
    // One playlist and one of its qualities were read: those of the lesson that is open.
    expect(await askedByMediaGrab(run)).toHaveLength(2);

    await earlier.getByRole('button', { name: 'Check stream' }).click();
    await earlier.getByRole('combobox', { name: 'Video quality' }).selectOption({ index: 1 });
    await earlier.getByRole('button', { name: 'Download', exact: true }).click();
    const [job] = await mg.waitForJobs((jobs) => jobs.some((one) => one.state === 'completed'));
    expect(job?.filename).toContain('Lesson 1');
  });

  test('are told apart by the fragment of the address too, where it names the lesson', async ({
    mg,
  }) => {
    const page = await mg.openPage(`/players/course.html?fragments&run=${newRun('fragments')}`);
    const tabId = await mg.tabId(page);
    // The start page, and a place on it, are still the same page.
    await page.evaluate(() => {
      history.replaceState({}, '', '#/');
      location.hash = '#lessons';
    });
    await settled(mg, tabId);
    const popup = await mg.popupFor(page);
    const scope = popup.getByRole('combobox', { name: 'Show media of' });
    await scope.selectOption('This site');
    await expect(entries(popup)).toHaveCount(1);
    await expect(entries(popup)).toContainText('Lesson 1: Welcome');
    await expect(entries(popup).locator('[data-place]')).toHaveCount(0);
    await popup.close();

    await page.bringToFront();
    await page.click('[data-lesson="2"]');
    await page.waitForFunction(() => document.title.startsWith('Lesson 2'));
    const records = await settled(mg, tabId);
    expect(records.every((record) => record.pageUrl.endsWith('#/lessons/2'))).toBe(true);
    expect(streamOf(records, lesson(2))).toBeDefined();
    expect(streamOf(records, lesson(1))).toBeUndefined();
    const again = await mg.popupFor(page);
    await expect(entries(again)).toHaveCount(1);
    await expect(entries(again)).toContainText('Lesson 2: Your first project');
    await again.getByRole('combobox', { name: 'Show media of' }).selectOption('This site');
    await expect(entries(again)).toHaveCount(2);
    await expect(entries(again).nth(1)).toContainText('Lesson 1: Welcome');
  });

  test('leave the player of the page that follows them alone', async ({ mg }) => {
    const page = await mg.openPage('/players/course.html?run=page-load');
    const tabId = await mg.tabId(page);
    await settled(mg, tabId);
    // A page of its own, which counts its players from the start again.
    await page.goto(`${SITE}/empty.html`);
    await page.evaluate(() => {
      const video = Object.assign(document.createElement('video'), { controls: true });
      video.title = 'Interview';
      document.body.append(video);
    });
    await mg.waitForRecords(tabId, (items) => items.some((item) => item.title === 'Interview'));
    const popup = await mg.popupFor(page);
    await popup.getByRole('combobox', { name: 'Show media of' }).selectOption('This site');
    await expect(entries(popup)).toHaveCount(2);
    await expect(entries(popup).nth(0)).toContainText('Interview');
    await expect(entries(popup).nth(0)).toContainText('has not loaded a video yet');
    const earlier = entries(popup).nth(1);
    await expect(earlier.locator('[data-place]')).toHaveText('Earlier page');
    await expect(earlier).toContainText('Lesson 1: Welcome');
    await expect(earlier).not.toContainText("the page's player");

    // Putting the lesson away does not put away what the open page has.
    await earlier.getByRole('button', { name: 'More actions' }).click();
    await popup.getByRole('menuitem', { name: 'Hide' }).click();
    await expect(entries(popup)).toHaveCount(1);
    await expect(entries(popup)).toContainText('Interview');
  });

  test('are marked in the library, which can show only them or the open pages', async ({ mg }) => {
    const page = await mg.openPage('/players/course.html?run=library');
    const tabId = await mg.tabId(page);
    await settled(mg, tabId);
    await page.click('[data-lesson="2"]');
    await page.waitForFunction(() => document.title.startsWith('Lesson 2'));
    await settled(mg, tabId);
    const manager = await mg.extensionPage('manager.html#library');
    const rows = manager.getByRole('main').getByRole('listitem');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('Lesson 2');
    await expect(rows.nth(1).locator('[data-place]')).toHaveText('Earlier page');
    const pages = manager.getByRole('combobox', { name: 'Pages' });
    await pages.selectOption('Earlier pages');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('Lesson 1');
    await pages.selectOption('Open pages');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('Lesson 2');
    await pages.selectOption('All pages');
    await manager.getByRole('combobox', { name: 'Group by' }).selectOption('Group by page');
    await expect(manager.getByRole('heading', { level: 2 })).toHaveText([/^Lesson 2/, /^Lesson 1/]);
  });

  test('are forgotten when the user does not want them kept', async ({ mg }) => {
    const page = await mg.openPage('/players/course.html?run=forgotten');
    const tabId = await mg.tabId(page);
    await settled(mg, tabId);
    await page.goto(`${SITE}/images.html`);
    const listed = async () =>
      (await mg.send<{ records: LibraryEntry[] }>({ type: 'library/list' })).records.filter(
        (record) => record.earlier,
      );
    await expect
      .poll(async () => (await listed()).map((record) => record.title))
      .toEqual(['Lesson 1: Welcome']);
    await mg.updateSettings({ privacy: { keepEarlierMedia: false } });
    await expect.poll(listed).toEqual([]);
  });
});

test.describe('saving lessons', () => {
  const names = (jobs: DownloadJob[]) =>
    jobs.map((job) => job.filename.split('/').at(-1)?.replace(/ \[.*/, '')).sort();
  const completed = (count: number) => (jobs: DownloadJob[]) =>
    jobs.filter((job) => job.state === 'completed').length === count;

  test('works for several at once, also for those nobody has looked at', async ({ mg }) => {
    const run = newRun('several');
    const page = await mg.openPage(`/players/course.html?run=${run}`);
    const tabId = await mg.tabId(page);
    await settled(mg, tabId);
    for (const number of [2, 3]) {
      await page.click(`[data-lesson="${number}"]`);
      await page.waitForFunction((n) => document.title.startsWith(`Lesson ${n}`), number);
      await settled(mg, tabId);
    }
    const manager = await mg.extensionPage('manager.html#library');
    await expect(manager.getByRole('checkbox', { name: /^Select Lesson/ })).toHaveCount(3);
    for (const box of await manager.getByRole('checkbox', { name: /^Select Lesson/ }).all()) {
      await box.check();
    }
    await manager.getByRole('button', { name: 'Download selected' }).click();
    await expect(manager.getByText('Added 3 downloads to the queue.')).toBeVisible();
    const jobs = await mg.waitForJobs(completed(3));
    expect(names(jobs).map((name) => name?.slice(0, 8))).toEqual([
      'Lesson 1',
      'Lesson 2',
      'Lesson 3',
    ]);
    const streams = (await askedByMediaGrab(run)).filter((request) => request.kind === 'stream');
    expect(streams).toHaveLength(3);
  });

  test('asks for the qualities anew when their addresses have run out', async ({ mg }) => {
    const run = newRun('renewed');
    const page = await mg.openPage(`/players/course.html?parts=2&run=${run}`);
    const tabId = await mg.tabId(page);
    const records = await settled(mg, tabId);
    const popup = await mg.popupFor(page);
    const quality = popup.getByRole('combobox', { name: 'Video quality' });
    await quality.selectOption({ index: 1 });
    const chosen = await quality.locator('option:checked').textContent();
    await page.waitForTimeout(3100);
    await popup.getByRole('button', { name: 'Download', exact: true }).click();
    const [job] = await mg.waitForJobs(completed(1));
    expect(chosen).toContain(job?.media?.quality ?? 'a quality');
    const kinds = (await askedByMediaGrab(run)).map((request) => [request.kind, request.status]);
    expect(kinds.filter(([kind]) => kind === 'stream')).toHaveLength(2);
    // Addresses that have run out are not even tried.
    expect(kinds.filter(([, status]) => status !== 200)).toEqual([]);
    expect(streamOf(records, lesson(1))).toBeDefined();
  });

  test('works after all once the page has been loaded again', async ({ mg }) => {
    const page = await mg.openPage('/players/course.html?ttl=8&run=again');
    const tabId = await mg.tabId(page);
    const popup = await mg.popupFor(page);
    await expect(popup.getByRole('combobox', { name: 'Video quality' })).toBeVisible();
    await page.waitForTimeout(9100);
    await popup.getByRole('button', { name: 'Download', exact: true }).click();
    const [failed] = await mg.waitForJobs((jobs) => jobs.some((job) => job.state === 'failed'));
    expect(failed?.error).toContain('The address has expired. Reload the page');
    await page.reload();
    await settled(mg, tabId);
    await mg.send({ type: 'download/action', jobId: failed?.id, action: 'retry' });
    await mg.waitForJobs(completed(1));
  });
});

test.describe('a page that MediaGrab sees only when asked', () => {
  test.use({ build: 'standard' });

  test('is an earlier page as soon as its tab shows another one', async ({ mg }) => {
    const page = await mg.openPage('/players/course.html?run=asked');
    await mg.triggerAction(page);
    const tabId = await mg.tabId(page);
    await settled(mg, tabId);
    const found = async () =>
      (await mg.send<{ records: LibraryEntry[] }>({ type: 'library/list' })).records.map(
        (record) => [record.title, record.earlier],
      );
    expect(await found()).toContainEqual(['Lesson 1: Welcome', false]);
    // MediaGrab has no access to this page, and nobody asks it to look.
    await page.goto(`${CDN}/images.html`);
    await expect.poll(found).toEqual([['Lesson 1: Welcome', true]]);
    // The browser brings the page back as it was, without loading it. MediaGrab goes on watching it.
    await page.goBack({ waitUntil: 'commit' });
    await expect.poll(found).toContainEqual(['Lesson 1: Welcome', false]);
  });
});

test.describe('the course page when MediaGrab may read only the page', () => {
  test.use({ build: 'standard' });

  test('asks once for the servers of its streams', async ({ mg }) => {
    const page = await mg.openPage('/players/course.html?again=4&preview&restricted&run=access');
    await mg.triggerAction(page);
    await settled(mg, await mg.tabId(page));
    const popup = await mg.popupFor(page);
    await expect(popup.locator('[data-access-notice]')).toContainText('localhost');
    await expect(popup.getByRole('button', { name: /^Allow/ })).toHaveCount(1);
    await expect(popup.locator('span[data-page-status]')).toHaveText(
      'Additional site permission required',
    );
  });
});
