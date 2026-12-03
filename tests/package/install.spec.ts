import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { readZip } from '../../scripts/lib/package-check.mjs';
import {
  expect,
  ExtensionSession,
  fixtureFile,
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
});
