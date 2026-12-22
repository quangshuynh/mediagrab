import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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
 * updates it in place. Run with `npm run test:package` after `npm run package`.
 */

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
const PACKAGE = join('.output', `mediagrab-${version}-chrome.zip`);

const folders: string[] = [];

function temporaryFolder(prefix: string): string {
  const folder = mkdtempSync(join(tmpdir(), prefix));
  folders.push(folder);
  return folder;
}

/** Extracts the release package, as a user does before "Load unpacked". */
function extractPackage(): string {
  if (!existsSync(PACKAGE)) throw new Error(`${PACKAGE} is missing. Run "npm run package" first.`);
  const folder = temporaryFolder('mediagrab-package-');
  for (const [path, content] of readZip(readFileSync(PACKAGE))) {
    const target = join(folder, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return folder;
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
  await expect(settings.getByText('Reload pages that were already open.')).toBeVisible();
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
    const mg = await ExtensionSession.launch({ path: extractPackage() });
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

      // The toolbar click grants access to this tab only, for this visit.
      await saveFixtureVideo(mg);
      expect((await mg.worker.evaluate(() => chrome.permissions.getAll())).origins).toEqual([]);
    } finally {
      await mg.close();
    }
  });

  test('keeps settings and download history when it is updated', async () => {
    const extension = extractPackage();
    const profileDir = temporaryFolder('mediagrab-profile-');

    let mg = await ExtensionSession.launch({ path: extension, profileDir });
    const extensionId = mg.extensionId;
    try {
      await mg.updateSettings({
        downloads: { subdirectory: 'Course videos' },
        detection: { blocklist: ['bank.example'] },
      });
      await saveFixtureVideo(mg);
    } finally {
      await mg.close({ graceful: true });
    }

    // A newer version replaces the files in the same folder, as an update does.
    const manifestPath = join(extension, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version: string };
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, version: `${version}.1` }));

    mg = await ExtensionSession.launch({ path: extension, profileDir });
    try {
      expect(mg.extensionId).toBe(extensionId);
      expect(await mg.worker.evaluate(() => chrome.runtime.getManifest().version)).toBe(
        `${version}.1`,
      );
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
    const extension = extractPackage();
    const profileDir = temporaryFolder('mediagrab-profile-');
    const manifestPath = join(extension, 'manifest.json');
    const packaged = readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(packaged) as {
      version: string;
      optional_host_permissions: string[];
    };

    // The browser asks the user before granting optional access, and a test cannot answer
    // its prompt. A first version that requires the access stands in for that answer: the
    // browser keeps access it granted when the next version, the package, makes it optional.
    writeFileSync(
      manifestPath,
      JSON.stringify({ ...manifest, host_permissions: manifest.optional_host_permissions }),
    );
    let mg = await ExtensionSession.launch({ path: extension, profileDir });
    await mg.close({ graceful: true });
    writeFileSync(manifestPath, packaged);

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

    // MediaGrab is updated.
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, version: `${version}.1` }));
    mg = await ExtensionSession.launch({ path: extension, profileDir });
    try {
      expect(await mg.worker.evaluate(() => chrome.runtime.getManifest().version)).toBe(
        `${version}.1`,
      );
      await expectAccessToAllWebsites(mg);
      const open = await mg.openPage('http://videos.test:4173/dynamic.html');
      const openTab = await mg.tabId(open);
      await mg.waitForRecords(openTab, (items) => items.length >= 2);

      // Turned off in Settings: nothing is detected by itself any more...
      const settings = await mg.extensionPage('manager.html#settings');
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
    } finally {
      await mg.close();
    }
  });
});
