import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { readZip } from '../../scripts/lib/package-check.mjs';
import {
  expect,
  ExtensionSession,
  fixtureFile,
  FORGETS_EXTENSIONS,
  removeFolder,
  sha256,
  test,
  until,
} from '../e2e/harness';

/**
 * Installs the release package built by `npm run package` (not the build
 * folder the end-to-end tests use) into a clean browser profile, uses it, and
 * updates to it in place. Run with `npm run test:package` after `npm run package`.
 *
 * PREVIOUS_PACKAGE names the package of the last release, to update from. Without
 * it, the updates start from the new package itself.
 */

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
/** Microsoft Edge has a package of its own; the other browsers use the Chrome package. */
const BROWSER = /edge/i.test(basename(process.env.BROWSER_PATH ?? '')) ? 'edge' : 'chrome';
const PACKAGE = join('.output', `mediagrab-${version}-${BROWSER}.zip`);
const PREVIOUS_PACKAGE = process.env.PREVIOUS_PACKAGE || PACKAGE;

const folders: string[] = [];

function temporaryFolder(prefix: string): string {
  const folder = mkdtempSync(join(tmpdir(), prefix));
  folders.push(folder);
  return folder;
}

/** Extracts a release package, as a user does before "Load unpacked". */
function extractPackage(file: string, folder = temporaryFolder('mediagrab-package-')): string {
  if (!existsSync(file)) throw new Error(`${file} is missing. Run "npm run package" first.`);
  for (const [path, content] of readZip(readFileSync(file))) {
    const target = join(folder, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return folder;
}

interface Manifest {
  version: string;
  optional_host_permissions: string[];
}

function readManifest(folder: string): Manifest {
  return JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')) as Manifest;
}

function writeManifest(folder: string, manifest: object): void {
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifest));
}

/** Puts the files of the new package in place of the old ones, as users do. Returns its version. */
function updatePackage(folder: string): string {
  const previous = readManifest(folder).version;
  extractPackage(PACKAGE, folder);
  console.info(`Updating MediaGrab ${previous} to ${version}`);
  if (previous !== version) return version;
  const next = `${version}.1`;
  writeManifest(folder, { ...readManifest(folder), version: next });
  return next;
}

/** Checks that MediaGrab's items in the browser's menu exist, and that its shortcuts are set. */
async function expectQuickGrab(mg: ExtensionSession): Promise<void> {
  await expect.poll(() => mg.menuItems()).toEqual(['save-media', 'save-link']);
  const commands = await mg.worker.evaluate(() => chrome.commands.getAll());
  expect(commands.map(({ name, shortcut }) => [name, shortcut !== ''])).toEqual([
    ['_execute_action', true],
    ['open-downloads', true],
  ]);
}

/** Checks that the browser runs the new version, not the background script it has in its cache. */
async function expectToRun(mg: ExtensionSession, updated: string): Promise<void> {
  expect(await mg.worker.evaluate(() => chrome.runtime.getManifest().version)).toBe(updated);
  expect(mg.worker.url()).toBe(mg.extensionUrl(`background-${version}.js`));
  await expectQuickGrab(mg);
}

/** Opens an extension page and collects its script errors from the start. */
async function openWithErrors(mg: ExtensionSession, path: string, errors: string[]): Promise<Page> {
  const page = await mg.context.newPage();
  page.on('pageerror', (error) => errors.push(`${path}: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${path}: ${message.text()}`);
  });
  await page.goto(mg.extensionUrl(path));
  return page;
}

/** Detects the fixture video after a toolbar click and saves it. */
async function saveFixtureVideo(mg: ExtensionSession): Promise<void> {
  const page = await mg.openPage('/video.html');
  await mg.triggerAction(page);
  const tabId = await mg.tabId(page);
  const records = await mg.waitForRecords(tabId, (items) =>
    items.some((record) => record.url.endsWith('sample.mp4') && record.title != null),
  );
  const video = records.find((record) => record.url.endsWith('sample.mp4'));
  if (!video) throw new Error('missing sample.mp4');
  await mg.download([video]);
  const [job] = await mg.waitForJobs((jobs) => jobs[0]?.state === 'completed');
  const saved = await until(
    () => Promise.resolve(job?.finalPath && existsSync(job.finalPath) ? job.finalPath : null),
    (path) => path != null,
    { what: 'the saved video' },
  );
  expect(sha256(readFileSync(saved ?? ''))).toBe(sha256(fixtureFile('media/video/sample.mp4')));
}

/** The id of a page's tab, which MediaGrab may not be able to read the address of. */
async function activeTabId(mg: ExtensionSession, page: Page): Promise<number> {
  await page.bringToFront();
  const [tab] = await mg.worker.evaluate(() =>
    chrome.tabs.query({ active: true, lastFocusedWindow: true }),
  );
  if (tab?.id == null) throw new Error('No active tab');
  return tab.id;
}

const ALL_WEBSITES = { name: 'Allow access to all websites' };
/** A site MediaGrab was never allowed on by itself (the fixture site under another name). */
const SITE_PAGE = 'http://videos.test:4173/video.html';
const EXCLUDED_PAGE = 'http://excluded.test:4173/video.html';

/** Checks that MediaGrab has access to all websites and detects media on them by itself. */
async function expectAccessToAllWebsites(mg: ExtensionSession): Promise<void> {
  expect((await mg.worker.evaluate(() => chrome.permissions.getAll())).origins).toEqual([
    'http://*/*',
    'https://*/*',
  ]);
  const settings = await mg.extensionPage('manager.html#settings');
  await expect(settings.getByRole('switch', ALL_WEBSITES)).toBeChecked();
  await settings.close();

  const page = await mg.openPage(SITE_PAGE);
  await mg.waitForRecords(await mg.tabId(page), (items) =>
    items.some((record) => record.url.endsWith('sample.mp4')),
  );
  // Excluded sites stay excluded.
  const excluded = await mg.openPage(EXCLUDED_PAGE);
  await excluded.waitForTimeout(1500);
  expect((await mg.tabState(await mg.tabId(excluded))).records).toEqual([]);
  await page.close();
  await excluded.close();
}

test.afterAll(async () => {
  for (const folder of folders) await removeFolder(folder);
});

test.describe('release package', () => {
  test('installs cleanly without website access and saves media after a toolbar click', async () => {
    const mg = await ExtensionSession.launch({ path: extractPackage(PACKAGE) });
    try {
      expect(await mg.worker.evaluate(() => chrome.runtime.getManifest().version)).toBe(version);
      // Nothing is granted at install: website access is asked for at run time only.
      const granted = await mg.worker.evaluate(() => chrome.permissions.getAll());
      expect(granted.origins).toEqual([]);

      const errors: string[] = [];
      for (const path of ['popup.html', 'manager.html#library', 'manager.html#settings']) {
        const page = await openWithErrors(mg, path, errors);
        await expect(page.locator('#root')).not.toBeEmpty();
        await page.close();
      }
      expect(errors).toEqual([]);
      await expectQuickGrab(mg);

      // The toolbar click grants access to this tab only, for this visit.
      await saveFixtureVideo(mg);
      expect((await mg.worker.evaluate(() => chrome.permissions.getAll())).origins).toEqual([]);
    } finally {
      await mg.close();
    }
  });

  test('keeps settings and download history when it is updated', async () => {
    const extension = extractPackage(PREVIOUS_PACKAGE);
    let mg = await ExtensionSession.launch({ path: extension });
    const { extensionId } = mg;
    try {
      await mg.updateSettings({
        downloads: { subdirectory: 'Course videos' },
        detection: { blocklist: ['bank.example'] },
      });
      await saveFixtureVideo(mg);

      // As docs/installation.md describes it: replace the files, then click the reload arrow.
      const updated = updatePackage(extension);
      mg = await mg.reload();
      expect(mg.extensionId).toBe(extensionId);
      await expectToRun(mg, updated);
      const settings = await mg.extensionPage('manager.html#settings');
      await expect(
        settings.getByRole('textbox', { name: 'Folder inside your downloads folder' }),
      ).toHaveValue('Course videos');
      await expect(settings.getByRole('textbox', { name: 'Never scan these sites' })).toHaveValue(
        /bank\.example/,
      );
      const history = await mg.extensionPage('manager.html#history');
      await expect(history.getByText('Test pattern (MP4)').first()).toBeVisible();
    } finally {
      await mg.close();
    }
  });

  test('keeps access to all websites through restarts and updates until it is turned off', async () => {
    test.skip(
      FORGETS_EXTENSIONS,
      'This browser forgets an extension installed for testing, and its access, when it closes.',
    );
    test.setTimeout(240_000);
    const extension = extractPackage(PREVIOUS_PACKAGE);
    const profileDir = temporaryFolder('mediagrab-profile-');
    const manifest = readManifest(extension);

    // The browser asks the user before granting optional access, and a test cannot answer
    // its prompt. A first version that requires the access stands in for that answer: the
    // browser keeps access it granted when the next version, the package, makes it optional.
    writeManifest(extension, { ...manifest, host_permissions: manifest.optional_host_permissions });
    let mg = await ExtensionSession.launch({ path: extension, profileDir });
    await mg.close({ graceful: true });
    writeManifest(extension, manifest);

    mg = await ExtensionSession.launch({ path: extension, profileDir });
    try {
      await mg.updateSettings({ detection: { blocklist: ['excluded.test'] } });
      await expectAccessToAllWebsites(mg);
    } finally {
      await mg.close({ graceful: true });
    }

    // The browser starts again.
    mg = await ExtensionSession.launch({ path: extension, profileDir });
    try {
      await expectAccessToAllWebsites(mg);
    } finally {
      await mg.close({ graceful: true });
    }

    // Replacing the files and starting the browser again is enough for an update, too. So it
    // is when the browser opens a MediaGrab page of the last session again.
    const updated = updatePackage(extension);
    mg = await ExtensionSession.launch({ path: extension, profileDir, restoreTabs: true });
    try {
      await expectToRun(mg, updated);
      await expectAccessToAllWebsites(mg);
      const open = await mg.openPage('http://videos.test:4173/dynamic.html');
      const openTab = await mg.tabId(open);
      await mg.waitForRecords(openTab, (items) => items.length >= 2);

      // Turned off in Settings: nothing is detected by itself any more...
      const settings = await mg.extensionPage('manager.html#settings');
      await expect(settings.getByText('Reload pages that were already open.')).toBeVisible();
      await settings.getByRole('switch', ALL_WEBSITES).click();
      await expect(settings.getByRole('switch', ALL_WEBSITES)).not.toBeChecked();
      expect((await mg.worker.evaluate(() => chrome.permissions.getAll())).origins).toEqual([]);
      // ...neither in pages that were already open...
      await open.getByRole('button', { name: 'Insert audio' }).click();
      await open.waitForTimeout(2500);
      const library = await mg.send<{ records: Array<{ tabId: number; url: string }> }>({
        type: 'library/list',
      });
      const found = library.records.filter((record) => record.tabId === openTab);
      expect(found.some((record) => record.url.endsWith('sample.webm'))).toBe(true);
      expect(found.some((record) => record.url.endsWith('tone.flac'))).toBe(false);
      // ...nor in new ones.
      const page = await mg.openPage(SITE_PAGE);
      const tabId = await activeTabId(mg, page);
      await page.waitForTimeout(1500);
      expect((await mg.tabState(tabId)).records).toEqual([]);
      // ...but clicking MediaGrab's button still scans the page.
      await mg.triggerAction(page);
      await mg.waitForRecords(tabId, (items) =>
        items.some((record) => record.url.endsWith('sample.mp4')),
      );
    } finally {
      await mg.close({ graceful: true });
    }

    mg = await ExtensionSession.launch({ path: extension, profileDir });
    try {
      expect((await mg.worker.evaluate(() => chrome.permissions.getAll())).origins).toEqual([]);
      const settings = await mg.extensionPage('manager.html#settings');
      await expect(settings.getByRole('switch', ALL_WEBSITES)).not.toBeChecked();
      // The browser has kept the menu's items: they are made only when MediaGrab is updated.
      await expectQuickGrab(mg);
    } finally {
      await mg.close();
    }
  });
});
