import type { Page } from '@playwright/test';
import { expect, test, until, type ExtensionSession } from './harness';

/**
 * What makes MediaGrab usable beyond the plain case: small windows, long names,
 * long lists, the keyboard, legible text, and an answer to everything a user does.
 */

const LONG_NAME = /^A very long lesson title/;
const VIEWS = ['library', 'downloads', 'history', 'inventory', 'settings'] as const;

/** Opens the page with hundreds of files and saves one, so that every view lists something. */
async function crowdedSession(mg: ExtensionSession): Promise<Page> {
  const page = await mg.openPage('/crowded.html');
  const records = await mg.waitForRecords(await mg.tabId(page), (items) => items.length > 260);
  await mg.updateSettings({ downloads: { maxRetries: 0 } });
  await mg.download(records.filter((record) => LONG_NAME.test(record.title ?? '')));
  await mg.waitForJobs((jobs) => jobs[0]?.state === 'completed');
  return page;
}

/** Everything that can be scrolled sideways, which hides a part of it. */
function sidewaysScrolling(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('*')]
      .filter(
        (element) =>
          element.scrollWidth > element.clientWidth + 1 &&
          (element === document.scrollingElement ||
            /auto|scroll/.test(getComputedStyle(element).overflowX)),
      )
      .map((element) => `${element.tagName} ${element.className}: ${element.scrollWidth}`),
  );
}

/**
 * Waits for the next scroll that the browser reports, and gives what shows it ten pictures' time to
 * answer. Then tells whether a menu was open when it was reported, and whether one still is.
 */
async function menuAfterScroll(view: Page, scroll: () => Promise<unknown>) {
  await view.evaluate(() => {
    const isOpen = () => document.querySelector('[role=menu]') != null;
    const picture = () => new Promise((done) => requestAnimationFrame(done));
    const reported = new Promise<boolean>((done) => {
      const report = () => done(isOpen());
      document.addEventListener('scroll', report, { capture: true, once: true });
    });
    Object.assign(window, {
      menuAfterScroll: reported.then(async (openWhenReported) => {
        for (let pictures = 0; pictures < 10; pictures++) await picture();
        return { openWhenReported, openAfterwards: isOpen() };
      }),
    });
  });
  await scroll();
  return view.evaluate(
    () => (window as unknown as { menuAfterScroll: Promise<object> }).menuAfterScroll,
  );
}

/** Answers requests to download from a page itself, and keeps what was asked. */
async function answerDownloads(page: Page, answer: object): Promise<() => Promise<unknown[]>> {
  await page.evaluate((reply) => {
    const original = chrome.runtime.sendMessage.bind(chrome.runtime);
    const send = (message: unknown): Promise<unknown> => original(message);
    const asked: unknown[] = [];
    Object.assign(window, { asked });
    chrome.runtime.sendMessage = ((message: { type: string }) => {
      if (message.type !== 'download/start') return send(message);
      asked.push(message);
      return Promise.resolve(reply);
    }) as typeof chrome.runtime.sendMessage;
  }, answer);
  return () => page.evaluate(() => (window as unknown as { asked: unknown[] }).asked);
}

/** Texts that stand out too little from what is behind them (WCAG 2.2 level AA). */
function faintTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    type Rgba = [number, number, number, number];
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('No canvas to paint on');
    const known = new Map<string, Rgba>();
    const parse = (color: string): Rgba => {
      const cached = known.get(color);
      if (cached) return cached;
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
      const parsed: Rgba = [r, g, b, a / 255];
      known.set(color, parsed);
      return parsed;
    };
    const mix = (top: Rgba, below: Rgba, opacity: number): Rgba => {
      const share = top[3] * opacity;
      const channel = (index: 0 | 1 | 2) => top[index] * share + below[index] * (1 - share);
      return [channel(0), channel(1), channel(2), 1];
    };
    /** What is painted at the end of a path of elements, with or without the text there. */
    const paint = (path: Element[], backdrop: Rgba, text: Rgba | null): Rgba => {
      const [node, ...inner] = path;
      if (!node) return text ? mix(text, backdrop, 1) : backdrop;
      const style = getComputedStyle(node);
      const filled = mix(parse(style.backgroundColor), backdrop, 1);
      return mix(paint(inner, filled, text), backdrop, Number(style.opacity));
    };
    const luminance = (color: Rgba) => {
      const [r = 0, g = 0, b = 0] = color.slice(0, 3).map((channel) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const found = new Map<string, string>();
    const check = (element: Element, text: string, style: CSSStyleDeclaration) => {
      const box = element.getBoundingClientRect();
      // Disabled controls are exempt, and texts for screen readers are not seen.
      if (box.width <= 1 || box.height <= 1 || element.closest(':disabled, [aria-hidden=true]'))
        return;
      const path: Element[] = [];
      for (let node: Element | null = element; node; node = node.parentElement) path.unshift(node);
      const white: Rgba = [255, 255, 255, 1];
      const [front, back] = [
        luminance(paint(path, white, parse(style.color))),
        luminance(paint(path, white, null)),
      ];
      const ratio = (Math.max(front, back) + 0.05) / (Math.min(front, back) + 0.05);
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) {
        const key = `${style.color} ${ratio.toFixed(2)}`;
        if (!found.has(key)) found.set(key, `${ratio.toFixed(2)}: ${text.trim().slice(0, 50)}`);
      }
    };
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const { parentElement, textContent } = texts.currentNode;
      if (!parentElement || !textContent?.trim() || parentElement.closest('script, style, option'))
        continue;
      check(parentElement, textContent, getComputedStyle(parentElement));
    }
    for (const field of document.querySelectorAll<HTMLInputElement>('[placeholder]')) {
      if (!field.value) check(field, field.placeholder, getComputedStyle(field, '::placeholder'));
    }
    return [...found.values()];
  });
}

test.describe('small windows, long names and long lists', () => {
  test('menus are in full view, whichever row they belong to', async ({ mg }) => {
    const popup = await mg.popupFor(await mg.openPage('/audio.html'));
    const size = { width: 1000, height: 520 };
    for (const view of [popup, await mg.extensionPage('manager.html#library', size)]) {
      const buttons = view.getByRole('button', { name: 'More actions' });
      await expect(buttons.nth(5)).toBeVisible();
      for (const button of await buttons.all()) {
        await button.click();
        for (const item of await view.getByRole('menuitem').all()) {
          await expect(item).toBeInViewport({ ratio: 1 });
        }
        await view.keyboard.press('Escape');
      }
    }
  });

  test('a menu stays open when the list was scrolled just before the click', async ({ mg }) => {
    const popup = await mg.popupFor(await mg.openPage('/crowded.html'));
    const button = popup.getByRole('button', { name: 'More actions' }).nth(12);
    await expect(button).toBeAttached();
    // Browsers report a scroll with the next picture they draw. By then the menu is open.
    const menu = await menuAfterScroll(popup, () =>
      button.evaluate((element: HTMLElement) => {
        element.scrollIntoView({ block: 'center' });
        element.click();
      }),
    );
    expect(menu).toEqual({ openWhenReported: true, openAfterwards: true });
  });

  for (const place of ['popup', 'library']) {
    test(`a menu in the ${place} stays open when an entry is added above it`, async ({ mg }) => {
      const page = await mg.openPage('/crowded.html');
      await mg.waitForRecords(await mg.tabId(page), (items) => items.length > 260);
      const view =
        place === 'popup'
          ? await mg.popupFor(page)
          : await mg.extensionPage('manager.html#library', { width: 1000, height: 600 });
      await view.getByRole('button', { name: 'More actions' }).nth(20).click();
      await expect(view.getByRole('menu')).toBeVisible();
      // Browsers then scroll the list, so that what is in view stays where it is.
      const menu = await menuAfterScroll(view, () =>
        page.evaluate(() => {
          const video = document.createElement('video');
          Object.assign(video, { title: 'Added later', src: '/media/video/sample.mp4?later' });
          document.body.prepend(video);
        }),
      );
      expect(menu).toEqual({ openWhenReported: true, openAfterwards: true });
      await expect(view.getByText('Added later').first()).toBeAttached();
    });
  }

  test('a menu closes when its row moves away under it', async ({ mg }) => {
    const popup = await mg.popupFor(await mg.openPage('/crowded.html'));
    await popup.getByRole('button', { name: 'More actions' }).first().click();
    await expect(popup.getByRole('menu')).toBeVisible();
    await popup.mouse.move(60, 500);
    await popup.mouse.wheel(0, 200);
    await expect(popup.getByRole('menu')).toBeHidden();
  });

  test('the popup shows everything without sideways scrolling', async ({ mg }) => {
    const page = await crowdedSession(mg);
    const popup = await mg.popupFor(page);
    const list = popup.getByRole('list', { name: 'Detected media' });
    const row = list.getByRole('listitem').filter({ hasText: LONG_NAME });
    await expect(row).toBeVisible();
    expect(await sidewaysScrolling(popup)).toEqual([]);
    await expect(popup.getByRole('button', { name: /^Streams/ })).toBeInViewport({ ratio: 1 });

    await row.getByRole('button', { name: 'More actions' }).click();
    await popup.getByRole('menuitem', { name: 'Details' }).click();
    await expect(popup.getByRole('dialog').getByText('MIME type')).toBeVisible();
    expect(await sidewaysScrolling(popup)).toEqual([]);
  });

  test('the manager fits narrow windows', async ({ mg }) => {
    await crowdedSession(mg);
    const manager = await mg.extensionPage('manager.html');
    for (const width of [1280, 1000, 640]) {
      await manager.setViewportSize({ width, height: 800 });
      for (const view of VIEWS) {
        await manager.evaluate((hash) => (location.hash = hash), view);
        await expect(manager.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
        const page = await manager.evaluate(() => document.documentElement.scrollWidth);
        expect(page, `${view} at ${width} pixels`).toBeLessThanOrEqual(width);
        await expect(manager.getByRole('link', { name: 'Settings', exact: true })).toBeInViewport({
          ratio: 1,
        });
      }
      await manager.evaluate(() => (location.hash = 'library'));
      const row = manager.getByRole('listitem').filter({ hasText: LONG_NAME });
      await expect(row.getByRole('button', { name: /^Download/ })).toBeInViewport({ ratio: 1 });
    }
  });

  test('details are in reach at every window size', async ({ mg }) => {
    await crowdedSession(mg);
    const manager = await mg.extensionPage('manager.html', { width: 1000, height: 700 });
    const row = manager.getByRole('listitem').filter({ hasText: LONG_NAME });
    await row.getByRole('button', { name: 'More actions' }).click();
    await manager.getByRole('menuitem', { name: 'Details' }).click();
    const dialog = manager.getByRole('dialog', { name: LONG_NAME });
    await expect(dialog.getByText('MIME type')).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();

    // In a wide window they stand beside the list, down to the last button.
    await manager.setViewportSize({ width: 1400, height: 700 });
    await row.getByRole('button', { name: LONG_NAME, exact: false }).last().click();
    const details = manager.getByRole('complementary', { name: 'Selected item' });
    await expect(details.locator('video')).toHaveJSProperty('videoWidth', 480);
    await details.hover({ position: { x: 100, y: 400 } });
    await manager.mouse.wheel(0, 5000);
    await expect(details.getByRole('button', { name: 'Download as…' })).toBeInViewport({
      ratio: 1,
    });
    await expect(row).toBeInViewport();
    await expect(dialog).toBeHidden();
  });
});

test.describe('keyboard', () => {
  test('typing is not interrupted when downloads report their progress', async ({ mg }) => {
    await crowdedSession(mg);
    const page = await mg.openPage('/empty.html');
    const tabId = await mg.tabId(page);
    await page.evaluate(() => {
      const link = document.createElement('a');
      link.href = '/generated/slow.mp4?bytes=8000000&rate=800000';
      link.textContent = 'Slow file';
      document.body.append(link);
    });
    await mg.download(await mg.waitForRecords(tabId, (items) => items.length === 1));
    await mg.waitForJobs((jobs) => jobs.some((job) => job.state === 'downloading'));

    const inventory = await mg.extensionPage('manager.html#inventory');
    await inventory.getByRole('button', { name: /^Edit attribution/ }).click();
    const notes = inventory.getByRole('textbox', { name: 'Notes' });
    await notes.click();
    const text = 'Filmed in the garden, may be reused with credit.';
    await notes.pressSequentially(text, { delay: 60 });
    await expect(notes).toHaveValue(text);
    await expect(notes).toBeFocused();
    expect((await mg.jobs()).some((job) => job.state === 'downloading')).toBe(true);
  });

  test('stays inside an open dialog and returns to where it was', async ({ mg }) => {
    const page = await mg.openPage('/video.html');
    const popup = await mg.popupFor(page);
    const row = popup.getByRole('listitem').filter({ hasText: 'Matroska (MKV)' });
    const more = row.getByRole('button', { name: 'More actions' });
    await more.press('Enter');
    await expect(popup.getByRole('menuitem', { name: 'Download', exact: true })).toBeFocused();
    await popup.getByRole('menuitem', { name: 'Details' }).press('Enter');
    const dialog = popup.getByRole('dialog');
    await expect(dialog).toBeFocused();
    for (const key of ['Shift+Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
      await popup.keyboard.press(key);
      const inside = await dialog.evaluate(
        (element) => element !== document.activeElement && element.contains(document.activeElement),
      );
      expect(inside, `inside the dialog after ${key}`).toBe(true);
    }
    await popup.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(more).toBeFocused();

    // A choice that opens nothing leaves the keyboard at the menu's button too.
    await more.press('Enter');
    await popup.getByRole('menuitem', { name: 'Copy page link' }).press('Enter');
    await expect(more).toBeFocused();
    await more.press('Enter');
    await popup.keyboard.press('Tab');
    await expect(popup.getByRole('menu')).toBeHidden();
  });
});

for (const theme of ['light', 'dark'] as const) {
  test(`all texts are legible in the ${theme} theme`, async ({ mg }) => {
    const page = await crowdedSession(mg);
    await mg.updateSettings({ appearance: { theme } });
    const problems: Record<string, string[]> = {};
    const popup = await mg.popupFor(page);
    await expect(popup.getByRole('list', { name: 'Detected media' })).toBeVisible();
    problems.popup = await faintTexts(popup);
    const row = popup.getByRole('listitem').filter({ hasText: LONG_NAME });
    await row.getByRole('button', { name: 'More actions' }).click();
    await popup.getByRole('menuitem', { name: 'Hide' }).click();
    await popup.getByRole('button', { name: '1 hidden item' }).click();
    await expect(row).toBeVisible();
    problems.hidden = await faintTexts(popup);

    const manager = await mg.extensionPage('manager.html');
    for (const view of VIEWS) {
      await manager.evaluate((hash) => (location.hash = hash), view);
      await expect(manager.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
      await manager.waitForTimeout(300); // Lists are read from storage.
      problems[view] = await faintTexts(manager);
    }
    const none = Object.fromEntries(Object.keys(problems).map((key) => [key, []]));
    expect(problems).toEqual(none);
  });
}

test.describe('answers and settings', () => {
  test('the manager asks where to save if the user chose that', async ({ mg }) => {
    await crowdedSession(mg);
    await mg.updateSettings({ downloads: { saveAs: true } });
    const manager = await mg.extensionPage('manager.html');
    const asked = await answerDownloads(manager, { jobs: [], errors: [] });
    const row = manager.getByRole('listitem').filter({ hasText: LONG_NAME });
    await row.getByRole('button', { name: /^Download/ }).click();
    await row.getByRole('checkbox').check();
    await manager.getByRole('button', { name: 'Download selected' }).click();
    await expect.poll(asked).toMatchObject([{ saveAs: true }, { saveAs: true }]);
  });

  test('the manager says why a stream could not be downloaded', async ({ mg }) => {
    const page = await mg.openPage('/streams.html');
    await mg.waitForRecords(await mg.tabId(page), (items) =>
      items.some((record) => record.capability === 'stream'),
    );
    const manager = await mg.extensionPage('manager.html');
    await answerDownloads(manager, { error: 'This page was closed.' });
    const download = manager.getByRole('button', { name: 'Download', exact: true }).first();
    await download.click();
    await expect(manager.getByRole('alert')).toContainText('This page was closed.');
  });

  test('settings open in the same tab, and are reset only after a second click', async ({ mg }) => {
    await mg.updateSettings({ detection: { blocklist: ['private.example'] } });
    const manager = await mg.extensionPage('manager.html#downloads');
    const tabs = mg.context.pages().length;
    await manager.getByRole('link', { name: 'Download settings' }).click();
    const excluded = manager.getByRole('textbox', { name: 'Never scan these sites' });
    await expect(excluded).toHaveValue('private.example');
    expect(mg.context.pages()).toHaveLength(tabs);

    await manager.getByRole('button', { name: 'Reset to defaults' }).click();
    await expect(manager.getByText('sites you excluded')).toBeVisible();
    await expect(excluded).toHaveValue('private.example');
    await manager.getByRole('button', { name: 'Reset all settings' }).click();
    await expect(excluded).toHaveValue('');
  });

  test('the figures of stored data follow what is cleared', async ({ mg }) => {
    await crowdedSession(mg);
    const settings = await mg.extensionPage('manager.html#settings');
    await expect(settings.getByText(/^1 history entry, 1 inventory item, /)).toBeVisible();
    const history = settings.getByRole('button', { name: 'Clear download history' });
    await history.click();
    await settings.getByRole('button', { name: 'Delete all history' }).click();
    await expect(settings.getByText(/^0 history entries, 1 inventory item, /)).toBeVisible();
    // Something may be stored again while the page is open.
    await until(
      () => history.count(),
      (count) => count === 1,
      { what: 'the button to come back' },
    );
  });
});
