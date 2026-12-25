import { readFileSync } from 'node:fs';
import type { Locator } from '@playwright/test';
import { expect, listFiles, test, until } from './harness';

/** A colour as its red, green and blue channels, from 0 to 255. */
type Rgb = [number, number, number];

/** How a control is painted on screen: its fill, and its edge if it has one. */
interface Look {
  fill: Rgb;
  edge: Rgb | null;
}

function lookOf(control: Locator): Promise<Look> {
  return control.evaluate((element) => {
    const context = document.createElement('canvas').getContext('2d', {
      willReadFrequently: true,
    });
    if (!context) throw new Error('No canvas to paint on');
    // Until the next frame, a change of colour that has just begun still shows the old one.
    for (const animation of element.getAnimations()) animation.finish();
    // The backgrounds from the page down to the control, so see-through colours mix as on screen.
    const layers: string[] = [];
    for (let node: Element | null = element; node; node = node.parentElement) {
      layers.unshift(getComputedStyle(node).backgroundColor);
    }
    const paint = (colors: string[]): Rgb => {
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, 1, 1);
      for (const color of colors) {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      }
      const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data;
      return [red, green, blue];
    };
    const style = getComputedStyle(element);
    return {
      fill: paint(layers),
      edge: parseFloat(style.borderTopWidth) > 0 ? paint([...layers, style.borderTopColor]) : null,
    };
  });
}

function luminance([red, green, blue]: Rgb): number {
  const linear = (channel: number) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

/** The WCAG contrast ratio of two colours: 1 when they are the same. */
function contrast(first: Rgb, second: Rgb): number {
  const [a, b] = [luminance(first), luminance(second)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** How clearly the pointer changes a control: the larger change of its fill or its edge. */
function hoverChange(resting: Look, hovered: Look): number {
  const edge = resting.edge && hovered.edge ? contrast(resting.edge, hovered.edge) : 1;
  return Math.max(contrast(resting.fill, hovered.fill), edge);
}

test.describe('popup', () => {
  test('filters by category, searches and sorts', async ({ mg }) => {
    const page = await mg.openPage('/video.html');
    const popup = await mg.popupFor(page);
    const list = popup.getByRole('list', { name: 'Detected media' });
    // One entry for the video that the page offers in two formats, with two subtitle files.
    await expect(list.getByRole('listitem')).toHaveCount(5);
    await list
      .getByRole('button', { name: /Also as WEBM.*Subtitles: English and Deutsch/ })
      .click();
    await expect(list.getByRole('button', { name: 'Download sample.webm' })).toBeVisible();
    await expect(list.getByRole('button', { name: 'Download English' })).toBeVisible();

    await popup.getByRole('button', { name: /^Subtitles/ }).click();
    await expect(list.getByRole('listitem')).toHaveCount(4);
    await expect(list.getByText('English')).toBeVisible();

    await popup.getByRole('button', { name: /^All/ }).click();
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

  test('marks the control under the pointer, in the light and the dark theme', async ({ mg }) => {
    const settings = await mg.extensionPage('manager.html#settings');
    // Colours change with the next frame instead of fading in.
    await settings.emulateMedia({ reducedMotion: 'reduce' });
    // Shows a button that deletes and a quiet one beside it.
    await settings.getByRole('button', { name: 'Clear detected media' }).click();
    const switchThatIsOff = settings.getByRole('switch', { name: 'Show likely advertisements' });
    const controls: Array<{
      name: string;
      control: Locator;
      pointAt?: Locator;
      clickable: boolean;
    }> = [
      {
        name: 'a switch that is on',
        control: settings.getByRole('switch', { name: 'Watch network requests' }),
        clickable: true,
      },
      { name: 'a switch that is off', control: switchThatIsOff, clickable: true },
      {
        name: 'the label of a switch',
        control: switchThatIsOff,
        pointAt: settings.getByText('Show likely advertisements', { exact: true }),
        clickable: true,
      },
      {
        name: 'a drop-down list',
        control: settings.getByRole('combobox', { name: 'Theme' }),
        clickable: true,
      },
      {
        name: 'a text box',
        control: settings.getByRole('textbox', { name: 'Current project' }),
        clickable: false,
      },
      {
        name: 'a number box',
        control: settings.getByRole('spinbutton', { name: 'Minimum file size in kilobytes' }),
        clickable: false,
      },
      {
        name: 'a list of sites',
        control: settings.getByRole('textbox', { name: 'Never scan these sites' }),
        clickable: false,
      },
      {
        name: 'the file name template',
        control: settings.getByRole('textbox', { name: 'File name template' }),
        clickable: false,
      },
      {
        name: 'a checkbox with its label',
        control: settings
          .locator('label')
          .filter({ has: settings.getByRole('checkbox', { name: 'Video' }) }),
        clickable: true,
      },
      {
        name: 'a button',
        control: settings.getByRole('button', { name: 'Export settings' }),
        clickable: true,
      },
      {
        name: 'the button that picks a file',
        control: settings.locator('label').filter({ hasText: 'Import settings' }),
        clickable: true,
      },
      {
        name: 'a button that deletes',
        control: settings.getByRole('button', { name: 'Forget detected media' }),
        clickable: true,
      },
      {
        name: 'a quiet button',
        control: settings.getByRole('button', { name: 'Cancel' }),
        clickable: true,
      },
    ];

    for (const theme of ['light', 'dark'] as const) {
      await settings.getByRole('combobox', { name: 'Theme' }).selectOption(theme);
      await expect(settings.locator('html')).toHaveAttribute('data-theme', theme);
      for (const { name, control, pointAt = control, clickable } of controls) {
        // The top left corner of the page holds no control.
        await settings.mouse.move(0, 0);
        const resting = await lookOf(control);
        await pointAt.hover();
        await expect
          .poll(async () => hoverChange(resting, await lookOf(control)), {
            message: `${name} changes clearly under the pointer in the ${theme} theme`,
            timeout: 5000,
          })
          .toBeGreaterThanOrEqual(1.1);
        if (clickable) {
          expect(
            await pointAt.evaluate((element) => getComputedStyle(element).cursor),
            `the pointer over ${name}`,
          ).toBe('pointer');
        }
      }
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

  test('excludes sites with international names, and says which entries are no sites', async ({
    mg,
  }) => {
    const settings = await mg.extensionPage('manager.html#settings');
    const excluded = settings.getByRole('textbox', { name: 'Never scan these sites' });
    await excluded.fill('Bücher.test\nbad!entry');
    await excluded.blur();
    await expect(settings.getByRole('alert')).toContainText('bad!entry');
    await expect(excluded).toHaveValue('xn--bcher-kva.test');
    await expect
      .poll(() => mg.worker.evaluate(() => chrome.scripting.getRegisteredContentScripts()))
      .toEqual([
        expect.objectContaining({
          excludeMatches: ['*://*.xn--bcher-kva.test/*', '*://xn--bcher-kva.test/*'],
        }),
      ]);
    const page = await mg.openPage('http://bücher.test:4173/video.html');
    await mg.triggerAction(page);
    const popup = await mg.popupFor(page);
    await expect(popup.getByRole('heading', { name: 'This site is excluded' })).toBeVisible();

    await excluded.fill('other.test');
    await excluded.blur();
    await expect(settings.getByRole('alert')).toHaveCount(0);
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
    // An open page goes on being watched: what it learns later would be listed again.
    const records = await mg.waitForRecords(tabId, (items) => {
      const played = items.filter((record) => record.domSources.includes('audio'));
      return played.length > 0 && played.every((record) => record.duration != null);
    });
    await mg.download(records.filter((record) => record.url.endsWith('tone.wav')));
    await mg.waitForJobs((jobs) => jobs[0]?.state === 'completed');

    const settings = await mg.extensionPage('manager.html#settings');
    await settings.getByRole('button', { name: 'Clear all data' }).click();
    await settings.getByRole('button', { name: 'Delete all data' }).click();
    await expect(settings.getByText('Done')).toBeVisible();

    expect((await mg.send<{ records: unknown[] }>({ type: 'library/list' })).records).toEqual([]);
    const history = await mg.extensionPage('manager.html#history');
    await expect(history.getByRole('heading', { name: 'No download history yet' })).toBeVisible();
    const inventory = await mg.extensionPage('manager.html#inventory');
    await expect(inventory.getByRole('heading', { name: 'Your inventory is empty' })).toBeVisible();
  });
});
