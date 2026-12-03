import { readFileSync } from 'node:fs';
import { expect, listFiles, test, until } from './harness';

test.describe('popup', () => {
  test('filters by category, searches and sorts', async ({ mg }) => {
    const page = await mg.openPage('/video.html');
    const popup = await mg.popupFor(page);
    const list = popup.getByRole('list', { name: 'Detected media' });
    await expect(list.getByRole('listitem')).toHaveCount(8);

    await popup.getByRole('tab', { name: /Subtitles/ }).click();
    await expect(list.getByRole('listitem')).toHaveCount(4);
    await expect(list.getByText('English')).toBeVisible();

    await popup.getByRole('tab', { name: /All/ }).click();
    await popup.getByRole('searchbox', { name: 'Search media' }).fill('matroska');
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list.getByText('Matroska (MKV)')).toBeVisible();
  });

  test('hides an item and shows it again', async ({ mg }) => {
    const page = await mg.openPage('/audio.html');
    const popup = await mg.popupFor(page);
    const list = popup.getByRole('list', { name: 'Detected media' });
    const row = list.getByRole('listitem').filter({ hasText: 'FLAC' });
    await row.getByRole('button', { name: 'More actions' }).click();
    await popup.getByRole('menuitem', { name: 'Hide' }).click();
    await expect(row).toHaveCount(0);
    await popup.getByRole('button', { name: '1 hidden item' }).click();
    await expect(row).toHaveCount(1);
    await expect(row).toBeVisible();
  });

  test('shows details with unknown values marked as unknown', async ({ mg }) => {
    const page = await mg.openPage('/video.html');
    const popup = await mg.popupFor(page);
    const row = popup.getByRole('listitem').filter({ hasText: 'Matroska (MKV)' });
    await row.getByRole('button', { name: 'More actions' }).click();
    await popup.getByRole('menuitem', { name: 'Details' }).click();
    const dialog = popup.getByRole('dialog');
    await expect(dialog.getByText('Codecs')).toBeVisible();
    await expect(
      dialog
        .getByRole('definition')
        .filter({ hasText: /^Unknown$/ })
        .first(),
    ).toBeVisible();
    await expect(dialog.getByText('video/x-matroska (from file extension)')).toBeVisible();
  });
});

test.describe('settings', () => {
  test('switches to the dark theme and validates filename templates', async ({ mg }) => {
    const settings = await mg.extensionPage('manager.html#settings');
    await settings.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
    await expect(settings.locator('html')).toHaveAttribute('data-theme', 'dark');

    const template = settings.getByRole('textbox', { name: 'File name template' });
    await template.fill('{title}-{author}');
    await expect(settings.getByText('Unknown token: {author}')).toBeVisible();
    await template.fill('{project}/{domain}/{title}_{resolution}.{extension}');
    await expect(
      settings.getByText(
        /Example: Downloads\/MediaGrab\/example\.com\/Big Buck Bunny_1920x1080\.mp4/,
      ),
    ).toBeVisible();
  });

  test('draws each switch with its knob inside the track, on the side of its state', async ({
    mg,
  }) => {
    const settings = await mg.extensionPage('manager.html#settings');
    const switches = settings.getByRole('switch');
    await expect(switches.first()).toBeVisible();
    const knobs = await switches.evaluateAll((elements) =>
      elements.map((element) => {
        const track = element.getBoundingClientRect();
        const knob = element.firstElementChild?.getBoundingClientRect() ?? track;
        return {
          on: element.getAttribute('aria-checked') === 'true',
          left: knob.left - track.left,
          right: track.right - knob.right,
        };
      }),
    );
    expect(knobs.filter((knob) => knob.on).length).toBeGreaterThan(0);
    expect(knobs.filter((knob) => !knob.on).length).toBeGreaterThan(0);
    for (const knob of knobs) {
      expect(knob.left).toBeGreaterThanOrEqual(0);
      expect(knob.right).toBeGreaterThanOrEqual(0);
      if (knob.on) expect(knob.right).toBeLessThan(knob.left);
      else expect(knob.left).toBeLessThan(knob.right);
    }
  });

  test('never scans excluded sites, not even on request', async ({ mg }) => {
    await mg.updateSettings({ detection: { blocklist: ['127.0.0.1'] } });
    await expect
      .poll(() => mg.worker.evaluate(() => chrome.scripting.getRegisteredContentScripts()))
      .toEqual([expect.objectContaining({ excludeMatches: ['*://127.0.0.1/*'] })]);
    const page = await mg.openPage('/video.html');
    const popup = await mg.popupFor(page);
    await expect(popup.getByRole('heading', { name: 'This site is excluded' })).toBeVisible();
    const tabId = await mg.tabId(page);
    expect((await mg.tabState(tabId)).records).toEqual([]);
  });

  test('turning automatic detection off stops background scanning', async ({ mg }) => {
    await mg.updateSettings({ detection: { autoDetect: false } });
    await expect
      .poll(() => mg.worker.evaluate(() => chrome.scripting.getRegisteredContentScripts()))
      .toEqual([]);
    const page = await mg.openPage('/audio.html');
    const tabId = await mg.tabId(page);
    await page.waitForTimeout(1500);
    expect((await mg.tabState(tabId)).records).toEqual([]);
    // Opening MediaGrab still scans on request.
    await mg.popupFor(page);
    await mg.waitForRecords(tabId, (items) => items.length >= 7);
  });
});

test.describe('creator workflow and data controls', () => {
  test('edits attribution and exports the inventory as CSV', async ({ mg }) => {
    const page = await mg.openPage('/creator.html');
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(tabId, (items) =>
      items.some((record) => record.title === 'CC0 test pattern'),
    );
    await until(
      () => mg.tabState(tabId),
      (state) => state.meta?.author != null,
      { what: 'page metadata' },
    );
    await mg.download(records.filter((record) => record.title === 'CC0 test pattern'));
    await mg.waitForJobs((jobs) => jobs[0]?.state === 'completed');

    const inventory = await mg.extensionPage('manager.html#inventory');
    await expect(inventory.getByRole('cell', { name: 'MediaGrab Test Studio' })).toBeVisible();
    await inventory.getByRole('button', { name: 'Edit attribution for CC0 test pattern' }).click();
    await inventory.getByRole('textbox', { name: 'Licence', exact: true }).fill('CC0 1.0');
    await inventory.getByRole('textbox', { name: 'Tags' }).fill('b-roll, test pattern');
    await inventory.getByRole('button', { name: 'Save attribution' }).click();
    await expect(inventory.getByRole('cell', { name: 'CC0 1.0' })).toBeVisible();

    await inventory.getByRole('button', { name: 'Export CSV' }).click();
    const csvPath = await until(
      () =>
        Promise.resolve(
          listFiles(mg.downloadsDir).find((file) => /mediagrab-inventory-.*\.csv$/.test(file)) ??
            null,
        ),
      (value) => value != null,
      { what: 'the CSV export' },
    );
    const csv = readFileSync(csvPath ?? '', 'utf8');
    expect(csv.split('\r\n')[0]).toContain(
      'Title,Website,Source page URL,Media URL,Creator,License',
    );
    expect(csv).toContain('CC0 test pattern,127.0.0.1,');
    expect(csv).toContain(
      'MediaGrab Test Studio,CC0 1.0,https://creativecommons.org/publicdomain/zero/1.0/',
    );
    expect(csv).toContain('b-roll; test pattern');
  });

  test('clears all stored data in one step', async ({ mg }) => {
    const page = await mg.openPage('/audio.html');
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(tabId, (items) =>
      items.some((record) => record.url.endsWith('tone.wav')),
    );
    await mg.download(records.filter((record) => record.url.endsWith('tone.wav')));
    await mg.waitForJobs((jobs) => jobs[0]?.state === 'completed');

    const settings = await mg.extensionPage('manager.html#settings');
    await settings.getByRole('button', { name: 'Clear all data' }).click();
    await settings.getByRole('button', { name: 'Clear all data' }).click();
    await expect(settings.getByText('Done')).toBeVisible();

    expect((await mg.send<{ records: unknown[] }>({ type: 'library/list' })).records).toEqual([]);
    const history = await mg.extensionPage('manager.html#history');
    await expect(history.getByRole('heading', { name: 'No download history yet' })).toBeVisible();
    const inventory = await mg.extensionPage('manager.html#inventory');
    await expect(inventory.getByRole('heading', { name: 'Your inventory is empty' })).toBeVisible();
  });
});

test.describe('site access (shipped build)', () => {
  test.use({ build: 'standard' });

  test('explains that no website access has been granted', async ({ mg }) => {
    const settings = await mg.extensionPage('manager.html#settings');
    await expect(
      settings.getByText(/Not allowed\. Detection runs only on the sites below/),
    ).toBeVisible();
    await expect(settings.getByRole('button', { name: 'Allow on all sites' })).toBeVisible();
    await expect(settings.getByText(/No individual sites/)).toBeVisible();
  });
});
