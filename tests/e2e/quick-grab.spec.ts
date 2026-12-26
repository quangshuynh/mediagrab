import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import type { Browser } from '../../src/platform/browser';
import {
  CDN,
  expect,
  fixtureFile,
  listFiles,
  sha256,
  SITE,
  test,
  until,
  type ExtensionSession,
} from './harness';

/**
 * Saving from the browser's own menu, and the keyboard shortcuts. The menu
 * itself belongs to the browser, and no test can click on it: these tests
 * report the choice as the browser does.
 */

type Choice = Partial<Browser.contextMenus.OnClickData>;
type Dispatching<T extends unknown[]> = { dispatch: (...args: T) => void };

/** Picks one of MediaGrab's items on something in a page. */
async function pick(mg: ExtensionSession, page: Page, choice: Choice): Promise<number> {
  const tabId = await mg.tabId(page);
  await page.bringToFront();
  await mg.worker.evaluate(
    async ([tabId, info]) => {
      const { onClicked } = chrome.contextMenus;
      const tab = await chrome.tabs.get(tabId);
      (onClicked as unknown as Dispatching<[object, object]>).dispatch(
        { editable: false, pageUrl: tab.url, ...info },
        tab,
      );
    },
    [tabId, choice] as const,
  );
  return tabId;
}
const onMedia = (mediaType: 'video' | 'image', srcUrl: string): Choice => ({
  menuItemId: 'save-media',
  mediaType,
  srcUrl,
});
const onLink = (linkUrl: string): Choice => ({ menuItemId: 'save-link', linkUrl });

const badge = (mg: ExtensionSession, tabId: number) =>
  mg.worker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId);
const seesBadge = (mg: ExtensionSession, tabId: number, text: string) =>
  until(
    () => badge(mg, tabId),
    (value) => value === text,
    { what: `the sign "${text}"`, interval: 40 },
  );
const seesNumber = (mg: ExtensionSession, tabId: number) =>
  until(
    () => badge(mg, tabId),
    (value) => Number(value) > 0,
    { what: 'the number' },
  );
const openPopups = (mg: ExtensionSession) =>
  mg.worker.evaluate(
    async () => (await chrome.runtime.getContexts({ contextTypes: ['POPUP'] })).length,
  );
/** What the toolbar popup shows once it says the given words. */
async function popupSaying(mg: ExtensionSession, words: string): Promise<string> {
  const popup = await mg.realPopup();
  const text = await until(
    () => popup.text(),
    (value) => value.includes(words),
    { what: `"${words}" in the popup` },
  );
  popup.close();
  return text;
}

test.describe("the browser's menu", () => {
  test('saves a video of a page that MediaGrab has not looked at', async ({ mg }) => {
    await mg.updateSettings({ detection: { autoDetect: false } });
    const page = await mg.openPage('/video.html');
    const file = 'media/video/sample.mp4';
    expect((await mg.tabState(await mg.tabId(page))).scanned).toBe(false);
    const tabId = await pick(mg, page, onMedia('video', `${SITE}/${file}`));
    await seesBadge(mg, tabId, '✓');
    const [job] = await mg.waitForJobs((jobs) => jobs[0]?.state === 'completed');
    // The name is the one that the page gives the video.
    expect(job?.media?.title).toBe('Test pattern (MP4)');
    const [saved = ''] = listFiles(mg.downloadsDir);
    expect(sha256(fixtureFile(file))).toBe(sha256(readFileSync(saved)));
    // The browser shows the download by itself. Then the number is back.
    expect(await openPopups(mg)).toBe(0);
    await seesNumber(mg, tabId);
  });

  test('saves the stream that a player shows, and opens the popup meanwhile', async ({ mg }) => {
    const page = await mg.openPage('/players/course.html?preview&run=menu');
    // The lesson has the browser's own controls, the preview beside it has none.
    const lesson = page.locator('video[controls]');
    await expect(lesson).toHaveJSProperty('readyState', 4);
    const source = await lesson.evaluate((video: HTMLVideoElement) => video.currentSrc);
    expect(source).toMatch(/^blob:/);
    await pick(mg, page, onMedia('video', source));
    await popupSaying(mg, 'Lesson 1: Welcome');
    const [job] = await mg.waitForJobs((jobs) => jobs[0]?.state === 'completed');
    expect(job).toMatchObject({ kind: 'stream', media: { title: 'Lesson 1: Welcome' } });
    expect(job?.finalPath).toMatch(/\.mp4$/);
  });

  test('saves a file from a link, whether or not the page tells of it', async ({ mg }) => {
    const page = await mg.openPage('/empty.html');
    await pick(mg, page, onLink(`${CDN}/media/audio/tone.mp3`));
    const [job] = await mg.waitForJobs((jobs) => jobs[0]?.state === 'completed');
    expect(job?.url).toBe(`${CDN}/media/audio/tone.mp3`);
    // What was saved is listed on its page like everything else.
    const { records } = await mg.tabState(await mg.tabId(page));
    expect(records.map(({ url }) => url)).toContain(`${CDN}/media/audio/tone.mp3`);
  });

  test('says in the popup why something cannot be saved, once', async ({ mg }) => {
    const page = await mg.openPage('/players/classroom.html?lesson=3');
    const frameUrl = await page.locator('iframe').getAttribute('data-src');
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(tabId, (items) => items.some((item) => item.provider === 'youtube'));
    await pick(mg, page, {
      ...onMedia('video', 'blob:https://www.youtube-nocookie.com/1'),
      frameUrl: frameUrl ?? '',
      frameId: 7,
    });
    await popupSaying(mg, 'YouTube does not');
    expect(await mg.jobs()).toEqual([]);
    // It has been read, so nothing points to it any more.
    await seesBadge(mg, tabId, '');
    expect((await mg.tabState(tabId)).note).toBeNull();
  });

  test('does not download twice what is on its way', async ({ mg }) => {
    const page = await mg.openPage('/downloads.html');
    const large = page.getByText('32 MiB generated file');
    const link = await large.evaluate((anchor: HTMLAnchorElement) => anchor.href);
    await pick(mg, page, onLink(link));
    await mg.waitForJobs((jobs) => jobs[0]?.state === 'downloading');
    await pick(mg, page, onLink(link));
    await popupSaying(mg, 'This is already in the download queue.');
    // The window of this test is low: what is at the popup's end has to be in sight there, too.
    const popup = await mg.realPopup();
    const [end, room] = await until(
      () =>
        popup.evaluate<[number, number]>(
          '[document.querySelector("[role=status]").getBoundingClientRect().bottom, innerHeight]',
        ),
      ([bottom, height]) => bottom <= height,
      { what: 'the notice to be in sight' },
    );
    expect(end).toBeLessThanOrEqual(room);
    expect(room).toBeGreaterThan(300);
    popup.close();
    const jobs = await mg.jobs();
    expect(jobs).toHaveLength(1);
    await mg.send({ type: 'download/action', jobId: jobs[0]?.id, action: 'cancel' });
  });

  test('tells of a download that fails when nobody is looking', async ({ mg }) => {
    const page = await mg.openPage('/downloads.html');
    const tabId = await pick(mg, page, onLink(`${SITE}/forbidden/media/video/sample.mkv`));
    await seesBadge(mg, tabId, '!');
    expect(await openPopups(mg)).toBe(0);
    const title = await mg.worker.evaluate((id) => chrome.action.getTitle({ tabId: id }), tabId);
    expect(title).toMatch(/was not saved.*403/);
    const popup = await mg.popupFor(page);
    await expect(popup.getByRole('alert')).toContainText('was not saved');
    await popup.getByRole('button', { name: 'Dismiss' }).click();
    await expect(popup.getByRole('alert')).toHaveCount(0);
    await seesNumber(mg, tabId);
  });
});

test.describe('Quick Grab in Settings', () => {
  test.use({ build: 'standard' });

  test('its items are there from the start, until the user turns them off', async ({ mg }) => {
    await expect.poll(() => mg.menuItems()).toEqual(['save-media', 'save-link']);
    const settings = await mg.extensionPage('manager.html#settings');
    const section = settings.getByRole('region', { name: 'Quick Grab' });
    const choice = section.getByRole('switch', { name: /Save with MediaGrab/ });
    await expect(choice).toBeChecked();
    await choice.click();
    await expect.poll(() => mg.menuItems()).toEqual([]);
    await choice.click();
    await expect.poll(() => mg.menuItems()).toEqual(['save-media', 'save-link']);
  });

  test('shows the shortcuts that the browser has, and where to change them', async ({ mg }) => {
    const settings = await mg.extensionPage('manager.html#settings');
    const section = settings.getByRole('region', { name: 'Quick Grab' });
    // As the browser writes them: Brave names Shift first.
    await expect(section.getByText(/^(Alt\+Shift|Shift\+Alt)\+G$/)).toBeVisible();
    await expect(section.getByText(/^(Alt\+Shift|Shift\+Alt)\+M$/)).toBeVisible();
    const opened = mg.context.waitForEvent('page');
    await section.getByRole('button', { name: 'Change shortcuts' }).click();
    const page = await opened;
    await expect.poll(() => page.url()).toMatch(/^\w+:\/\/extensions\/shortcuts/);
  });

  test('the shortcut for the download manager goes to the one that is open', async ({ mg }) => {
    const managers = () => mg.context.pages().filter((page) => page.url().includes('manager.html'));
    expect(managers()).toHaveLength(1);
    await mg.openPage('/empty.html');
    await mg.worker.evaluate(() =>
      (chrome.commands.onCommand as unknown as Dispatching<[string]>).dispatch('open-downloads'),
    );
    const [manager] = managers();
    if (!manager) throw new Error('no manager');
    await expect(manager.getByRole('heading', { name: 'Downloads', level: 1 })).toBeVisible();
    expect(managers()).toHaveLength(1);
    expect(await manager.evaluate(() => document.visibilityState)).toBe('visible');
  });
});
