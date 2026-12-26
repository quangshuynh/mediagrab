import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { SITE, test, until, type ExtensionSession } from './harness';

/**
 * Captures the README and docs screenshots from the real extension running in
 * Chromium (`npm run screenshots`). Nothing here is mocked: every image shows
 * the actual UI with media detected on the local fixture site.
 */

const OUT = join('docs', 'screenshots');
mkdirSync(OUT, { recursive: true });
test.describe.configure({ mode: 'serial' });

async function crisp(page: Page, width: number, height: number): Promise<void> {
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 2,
    mobile: false,
  });
}

async function popupShot(
  mg: ExtensionSession,
  path: string,
  name: string,
  prepare?: (popup: Page) => Promise<void>,
) {
  const page = await mg.openPage(path);
  const tabId = await mg.tabId(page);
  await mg.waitForRecords(tabId, (items) => items.length > 0, 20_000).catch(() => undefined);
  const popup = await mg.popupFor(page);
  await crisp(popup, 420, 580);
  await popup.waitForTimeout(800);
  if (prepare) await prepare(popup);
  await popup.waitForTimeout(400);
  await popup.screenshot({ path: join(OUT, `${name}.png`) });
  return { page, popup, tabId };
}

test('popup screenshots', async ({ mg }) => {
  await popupShot(mg, '/video.html', 'popup-video');
  await popupShot(mg, '/audio.html', 'popup-audio');
  await popupShot(mg, '/images.html', 'popup-images', async (popup) => {
    await popup.getByRole('button', { name: /^Images/ }).click();
  });
  await popupShot(mg, '/streams.html', 'popup-stream-quality', async (popup) => {
    await popup.getByRole('combobox', { name: 'Video quality' }).first().waitFor();
  });
  await popupShot(mg, '/protected.html', 'popup-unsupported', async (popup) => {
    await popup
      .getByText(/encrypted or DRM-protected/)
      .first()
      .waitFor();
  });
  await popupShot(mg, '/empty.html', 'popup-empty', async (popup) => {
    await popup.getByRole('heading', { name: 'No media found on this page' }).waitFor();
  });
  await mg.updateSettings({ appearance: { theme: 'dark' } });
  await popupShot(mg, '/video.html', 'popup-dark');
});

test('player guidance and diagnostics screenshots', async ({ mg }) => {
  await popupShot(mg, '/players/several.html', 'popup-players', async (popup) => {
    await popup.getByRole('button', { name: 'Allow loom.com' }).waitFor();
    await popup.getByRole('button', { name: 'Download', exact: true }).waitFor();
    // The players that need something are below the media that can be saved.
    await popup
      .getByRole('listitem')
      .last()
      .evaluate((entry) => entry.scrollIntoView({ block: 'end' }));
  });
  await popupShot(mg, '/players/classroom.html?lesson=3', 'popup-youtube', async (popup) => {
    await popup.getByRole('button', { name: 'Open YouTube Studio' }).waitFor();
  });
  const { popup } = await popupShot(
    mg,
    '/players/classroom.html',
    'popup-lesson-stream',
    async (shown) => {
      await shown.getByRole('button', { name: 'Download', exact: true }).waitFor();
    },
  );
  await popup.getByRole('button', { name: 'Diagnostics' }).click();
  const dialog = popup.getByRole('dialog', { name: 'Diagnostics' });
  await dialog.getByText('Stream detected', { exact: true }).waitFor();
  await popup.waitForTimeout(400);
  await popup.screenshot({ path: join(OUT, 'popup-diagnostics.png') });
});

test('screenshot of the lessons of a site', async ({ mg }) => {
  const page = await mg.openPage('/players/course.html');
  const tabId = await mg.tabId(page);
  const shows = (lesson: number) =>
    mg.waitForRecords(tabId, (items) =>
      items.some((item) => item.stream && item.title?.startsWith(`Lesson ${lesson}`)),
    );
  await shows(1);
  await page.click('[data-lesson="2"]');
  await shows(2);
  const popup = await mg.popupFor(page);
  await crisp(popup, 420, 580);
  await popup.getByRole('combobox', { name: 'Video quality' }).waitFor();
  await popup.getByRole('combobox', { name: 'Show media of' }).selectOption('This site');
  await popup.locator('[data-place]').first().waitFor();
  await popup.waitForTimeout(800);
  await popup.screenshot({ path: join(OUT, 'popup-this-site.png') });
});

test('manager screenshots', async ({ mg }) => {
  for (const path of ['/video.html', '/audio.html', '/images.html', '/creator.html']) {
    const page = await mg.openPage(path);
    await mg.waitForRecords(await mg.tabId(page), (items) => items.length > 0);
  }

  const library = await mg.extensionPage('manager.html#library');
  await crisp(library, 1440, 900);
  await library.getByRole('combobox', { name: 'Group by' }).selectOption('type');
  await library.getByRole('button', { name: 'Test pattern (MP4)', exact: true }).first().click();
  await library.waitForFunction(() => document.querySelector('video')?.readyState === 4);
  // The browser's own loading sign turns to the end before it goes away.
  await library.waitForTimeout(2000);
  await library.screenshot({ path: join(OUT, 'manager-library.png') });

  // A finished download with attribution, a refused one, then a busy queue.
  const creator = mg.context.pages().find((page) => page.url().endsWith('/creator.html'));
  if (!creator) throw new Error('creator page missing');
  const creatorRecords = (await mg.tabState(await mg.tabId(creator))).records;
  await mg.download(creatorRecords.filter((record) => record.title === 'CC0 test pattern'));
  const audio = mg.context.pages().find((page) => page.url().endsWith('/audio.html'));
  if (!audio) throw new Error('audio page missing');
  const audioRecords = (await mg.tabState(await mg.tabId(audio))).records;
  await mg.download(audioRecords.filter((record) => /\.(?:wav|flac)$/.test(record.url)));
  const downloads = await mg.openPage('/downloads.html');
  const downloadsTab = await mg.tabId(downloads);
  await downloads.evaluate(() => {
    for (const [name, size] of [
      ['Interview B-roll', 48],
      ['Drone flyover', 64],
      ['Ambient bed', 40],
    ] as const) {
      const link = document.createElement('a');
      link.href = `/generated/${name.toLowerCase().replace(/\s+/g, '-')}.mp4?bytes=${size * 1048576}&rate=3145728`;
      link.textContent = name;
      document.querySelector('main')?.append(link);
    }
  });
  const named = (url: string) =>
    ['interview', 'drone', 'ambient'].some((name) => url.includes(`/generated/${name}`));
  const queued = await mg.waitForRecords(
    downloadsTab,
    (items) => items.filter((record) => named(record.url)).length === 3,
  );
  const forbidden = queued.filter((record) => record.url.includes('/forbidden/'));
  await mg.download(forbidden);
  await mg.waitForJobs(
    (jobs) =>
      jobs.filter((job) => job.state === 'completed').length >= 3 &&
      jobs.some((job) => job.state === 'failed'),
  );
  await mg.updateSettings({ downloads: { maxConcurrent: 2 } });
  await mg.download(queued.filter((record) => named(record.url)));

  const queue = await mg.extensionPage('manager.html#downloads');
  await crisp(queue, 1440, 900);
  await until(
    () => mg.jobs(),
    (jobs) => jobs.filter((job) => job.state === 'downloading' && job.speed != null).length === 2,
    {
      what: 'two downloads with measured speed',
    },
  );
  await queue.waitForTimeout(1200);
  await queue.screenshot({ path: join(OUT, 'manager-downloads.png') });
  await mg.waitForJobs(
    (jobs) => jobs.every((job) => ['completed', 'failed'].includes(job.state)),
    90_000,
  );

  const history = await mg.extensionPage('manager.html#history');
  await crisp(history, 1440, 900);
  await history.getByRole('cell', { name: 'Drone flyover' }).waitFor();
  await history.screenshot({ path: join(OUT, 'manager-history.png') });

  const inventory = await mg.extensionPage('manager.html#inventory');
  await crisp(inventory, 1440, 900);
  await inventory.getByRole('cell', { name: 'MediaGrab Test Studio' }).waitFor();
  await inventory.screenshot({ path: join(OUT, 'manager-inventory.png') });

  const settings = await mg.extensionPage('manager.html#settings');
  await crisp(settings, 1440, 900);
  await settings.waitForTimeout(500);
  await settings.screenshot({ path: join(OUT, 'manager-settings.png') });
  await settings
    .getByRole('heading', { name: 'Downloads and file names' })
    .evaluate((heading) => heading.closest('section')?.scrollIntoView());
  await settings.waitForTimeout(400);
  await settings.screenshot({ path: join(OUT, 'manager-settings-downloads.png') });
  await settings
    .getByRole('heading', { name: 'Quick Grab' })
    .evaluate((heading) => heading.closest('section')?.scrollIntoView());
  await settings.waitForTimeout(400);
  await settings.screenshot({ path: join(OUT, 'manager-quick-grab.png') });
  void SITE;
});

test.describe('shipped build', () => {
  test.use({ build: 'standard' });

  test('permission flow screenshots', async ({ mg }) => {
    const page = await mg.openPage('/video.html');
    await mg.triggerAction(page);
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(tabId, (items) => items.length > 0);
    // The real toolbar popup, in the size the browser gives it.
    const popup = await mg.realPopup();
    await new Promise((resolve) => setTimeout(resolve, 800));
    await popup.screenshot(join(OUT, 'popup-permission-prompt.png'));
    popup.close();

    const settings = await mg.extensionPage('manager.html#settings');
    await crisp(settings, 1440, 900);
    await settings.getByRole('heading', { name: 'Site access' }).scrollIntoViewIfNeeded();
    await settings.waitForTimeout(400);
    await settings.screenshot({ path: join(OUT, 'manager-site-access.png') });
  });
});
