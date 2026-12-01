import { expect, SITE, test } from './harness';

test.describe('installation (shipped build)', () => {
  test.use({ build: 'standard' });

  test('installs with no website access and only the downloads warning', async ({ mg }) => {
    const permissions = await mg.worker.evaluate(() => chrome.permissions.getAll());
    expect(permissions.origins).toEqual([]);
    expect(permissions.permissions?.sort()).toEqual(
      ['activeTab', 'downloads', 'offscreen', 'scripting', 'storage', 'webRequest'].sort(),
    );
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
