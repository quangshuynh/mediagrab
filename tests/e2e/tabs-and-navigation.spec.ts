import { expect, SITE, test } from './harness';

test.describe('per-tab state', () => {
  test('keeps media of different tabs apart', async ({ mg }) => {
    const videoPage = await mg.openPage('/video.html');
    const audioPage = await mg.openPage('/audio.html');
    const videoTab = await mg.tabId(videoPage);
    const audioTab = await mg.tabId(audioPage);
    const video = await mg.waitForRecords(videoTab, (items) => items.length >= 8);
    const audio = await mg.waitForRecords(audioTab, (items) => items.length >= 7);
    expect(video.every((record) => record.tabId === videoTab)).toBe(true);
    expect(audio.every((record) => record.tabId === audioTab)).toBe(true);
    expect(video.some((record) => record.category === 'audio')).toBe(false);
    expect(audio.some((record) => record.category === 'video')).toBe(false);
  });

  test('clears a tab when it navigates to another page', async ({ mg }) => {
    const page = await mg.openPage('/video.html');
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(tabId, (items) =>
      items.some((record) => record.url.endsWith('sample.mp4')),
    );
    await page.goto(`${SITE}/audio.html`);
    const records = await mg.waitForRecords(
      tabId,
      (items) => items.length > 0 && items.every((record) => !record.url.includes('/video/')),
    );
    expect(records.some((record) => record.url.endsWith('tone.mp3'))).toBe(true);
  });

  test('starts a fresh page on single-page-app route changes', async ({ mg }) => {
    const page = await mg.openPage('/spa.html');
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(tabId, (items) =>
      items.some((record) => record.url.endsWith('sample.mp4')),
    );
    await page.getByRole('link', { name: 'Route two' }).click();
    const records = await mg.waitForRecords(
      tabId,
      (items) =>
        items.some((record) => record.url.endsWith('tone.mp3')) &&
        !items.some((record) => record.url.endsWith('sample.mp4')),
    );
    expect(records.every((record) => record.pageUrl.includes('view=two'))).toBe(true);
  });

  test('files media under the title a page sets after its address', async ({ mg }) => {
    const page = await mg.openPage('/empty.html');
    const tabId = await mg.tabId(page);
    await page.evaluate(() => {
      document.title = 'Lesson 1';
      history.pushState({}, '', '?lesson=2');
      document.body.innerHTML = '<video src="/media/video/sample.mp4" controls></video>';
      // Like many course pages: the title follows when the lesson has loaded.
      setTimeout(() => (document.title = 'Lesson 2'), 1500);
    });
    const early = await mg.waitForRecords(tabId, (items) => items.length > 0);
    expect(early[0]).toMatchObject({ pageTitle: 'Lesson 1' });
    const records = await mg.waitForRecords(tabId, (items) => items[0]?.pageTitle === 'Lesson 2');
    expect(records).toHaveLength(1);
    expect(records[0]?.pageUrl).toContain('lesson=2');
  });

  test('forgets a tab when it closes', async ({ mg }) => {
    const page = await mg.openPage('/video.html');
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(tabId, (items) => items.length > 0);
    await page.close();
    await expect
      .poll(
        async () =>
          (await mg.send<{ records: unknown[] }>({ type: 'library/list' })).records.length,
      )
      .toBe(0);
  });

  test('keeps detected media across a service worker restart', async ({ mg }) => {
    const page = await mg.openPage('/video.html');
    const tabId = await mg.tabId(page);
    const before = await mg.waitForRecords(tabId, (items) => items.length >= 8);
    await mg.send({ type: 'media/set-hidden', tabId, mediaIds: [before[0]?.id], hidden: true });
    await page.waitForTimeout(600); // Let the debounced write to session storage happen.
    await mg.stopServiceWorker();
    const after = await mg.waitForRecords(tabId, (items) => items.length >= 8);
    expect(after.map((record) => record.id).sort()).toEqual(
      before.map((record) => record.id).sort(),
    );
    expect(after.find((record) => record.id === before[0]?.id)?.hidden).toBe(true);
  });

  test('reads a stream again whose check ended with the service worker', async ({ mg }) => {
    const page = await mg.openPage('/empty.html');
    const name = `slow-${Date.now().toString(36)}.m3u8`;
    const asked = async () => {
      const log = (await (await fetch(`${SITE}/__log`)).json()) as Array<{ path: string }>;
      return log.filter((entry) => entry.path.includes(name)).length;
    };
    await page.evaluate((href) => {
      document.body.append(
        Object.assign(document.createElement('a'), { href, textContent: 'Film' }),
      );
    }, `/served/${name}?file=media/hls/ts-mp3/index.m3u8&wait=3000`);
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(tabId, (items) => items.length === 1);
    const popup = await mg.popupFor(page);
    await expect(popup.getByText('Reading the stream manifest')).toBeVisible();
    await expect.poll(asked).toBe(1);
    await page.waitForTimeout(500); // The state is written by now.
    await mg.stopServiceWorker();
    await expect(popup.getByRole('combobox', { name: 'Video quality' })).toBeVisible();
    expect(await asked()).toBe(2);
  });
});
