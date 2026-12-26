import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, listFiles, sha256, SITE, test } from './harness';

test('the test build is the shipped build plus access to the fixture servers', () => {
  const shipped = '.output/chrome-mv3';
  const tested = '.output/chrome-mv3-e2e';
  const filesIn = (dir: string) => listFiles(dir).map((path) => relative(dir, path));
  const files = filesIn(shipped);
  expect(files.length).toBeGreaterThan(10);
  expect(filesIn(tested).sort()).toEqual([...files].sort());
  for (const file of files.filter((name) => name !== 'manifest.json')) {
    expect(sha256(readFileSync(join(tested, file))), file).toBe(
      sha256(readFileSync(join(shipped, file))),
    );
  }
  const manifest = (dir: string) =>
    JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as Record<string, unknown>;
  expect(manifest(tested)).toEqual({
    ...manifest(shipped),
    host_permissions: ['http://127.0.0.1/*', 'http://localhost/*'],
  });
});

test.describe('installation (shipped build)', () => {
  test.use({ build: 'standard' });

  test('installs with no website access and only the downloads warning', async ({ mg }) => {
    const permissions = await mg.worker.evaluate(() => chrome.permissions.getAll());
    expect(permissions.origins).toEqual([]);
    expect(permissions.permissions?.sort()).toEqual([
      'activeTab',
      'contextMenus',
      'downloads',
      'offscreen',
      'scripting',
      'storage',
      'webRequest',
    ]);
    const manifest = await mg.worker.evaluate(() => chrome.runtime.getManifest());
    const page = await mg.extensionPage('manager.html#settings');
    const warnings = await page.evaluate(
      (json) => chrome.management.getPermissionWarningsByManifest(json),
      JSON.stringify(manifest),
    );
    expect(warnings).toEqual(['Manage your downloads']);
  });

  test('does not register a content script or scan pages without permission', async ({ mg }) => {
    const scripts = await mg.worker.evaluate(() => chrome.scripting.getRegisteredContentScripts());
    expect(scripts).toEqual([]);
    const page = await mg.openPage('/video.html');
    await page.waitForTimeout(1500);
    // Without access the service worker cannot even read the tab's address.
    const tabs = await mg.worker.evaluate(() => chrome.tabs.query({}));
    expect(tabs.some((tab) => tab.url?.startsWith(SITE))).toBe(false);
    const library = await mg.send<{ records: unknown[] }>({ type: 'library/list' });
    expect(library.records).toEqual([]);
  });

  test('opens the manager and options pages', async ({ mg }) => {
    const manager = await mg.extensionPage('manager.html');
    await expect(manager.getByRole('heading', { name: 'Detected media' })).toBeVisible();
    const options = await mg.extensionPage('options.html');
    await expect(options.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  });
});
