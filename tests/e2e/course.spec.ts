import { type MediaRecord } from '../../src/core/media/types';
import { CDN, expect, type ExtensionSession, test, until } from './harness';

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

/** What the video service was asked for in one test, found by the run in its signed addresses. */
async function requestsOf(run: string) {
  const log = (await (await fetch(`${CDN}/__log`)).json()) as LogEntry[];
  return log.flatMap((entry) => {
    const { pathname, searchParams } = new URL(entry.path, CDN);
    if (!pathname.startsWith('/signed/')) return [];
    const [, , ticket = '', file] = pathname.split('/');
    const claims = file == null ? (searchParams.get('token')?.split('.')[1] ?? '') : ticket;
    try {
      const { run: marked } = JSON.parse(Buffer.from(claims, 'base64url').toString()) as {
        run?: string;
      };
      if (marked !== run) return [];
    } catch {
      return [];
    }
    const kind = file == null ? 'stream' : file.endsWith('.m3u8') ? 'quality' : 'segment';
    // Requests of the page say where they come from. MediaGrab's do not.
    return [{ kind, status: entry.status, own: entry.referer == null }];
  });
}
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
    const page = await mg.openPage('/players/course.html?again=4&preview&run=tied');
    const records = await settled(mg, await mg.tabId(page));
    const player = records.find((record) => record.player && !record.preview);
    // The page asked five times for the lesson, with a new address each time.
    const pageRequests = (await requestsOf('tied')).filter((request) => request.kind === 'stream');
    expect(pageRequests).toHaveLength(6);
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
    expect(await askedByMediaGrab('tied')).toEqual([]);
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

  test('keeps the preview that stays on the page, and no leftovers of the first lesson', async ({
    mg,
  }) => {
    const page = await mg.openPage('/players/course.html?preview&run=stays');
    const tabId = await mg.tabId(page);
    await settled(mg, tabId);
    await page.click('[data-lesson="3"]');
    await page.waitForFunction(() => document.title.startsWith('Lesson 3'));
    const records = await settled(mg, tabId);
    const main = records.filter((record) => record.stream && !record.partOf);
    expect(main.map((record) => [record.title, record.preview === true]).sort()).toEqual([
      [null, true],
      ['Lesson 3: Working with others', false],
    ]);
    const stream = streamOf(records, lesson(3));
    expect(parts(records).every((part) => part.partOf?.stream === stream?.id)).toBe(true);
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
});
