import { existsSync, readFileSync } from 'node:fs';
import { expect, ExtensionSession, fixtureFile, SITE, test, until } from './harness';

/**
 * MediaGrab works in private windows only if the user allows it twice: on the
 * browser's extensions page and in MediaGrab's settings. What is downloaded
 * there must not be recorded in ordinary windows.
 */
test('stays out of private windows until it is allowed there, and records nothing', async () => {
  let mg = await ExtensionSession.launch('e2e');
  try {
    // The browser loads the extension again with this.
    await mg.setInBrowser({ incognitoAccess: true });
    mg = await mg.afterReload();
    expect(await mg.worker.evaluate(() => chrome.extension.isAllowedIncognitoAccess())).toBe(true);
    const tabId = await mg.worker.evaluate(async (url) => {
      const window = await chrome.windows.create({ incognito: true, url });
      return window?.tabs?.[0]?.id ?? -1;
    }, `${SITE}/video.html`);
    await new Promise((done) => setTimeout(done, 2500));
    expect(await mg.tabState(tabId)).toMatchObject({ records: [], incognitoBlocked: true });

    await mg.updateSettings({ privacy: { allowIncognito: true } });
    await mg.worker.evaluate((id) => chrome.tabs.reload(id), tabId);
    const records = await mg.waitForRecords(tabId, (items) =>
      items.some((record) => record.url.endsWith('sample.mp4') && record.title != null),
    );
    await mg.download(records.filter((record) => record.url.endsWith('sample.mp4')));
    const [job] = await mg.waitForJobs((jobs) => jobs[0]?.state === 'completed');
    const saved = job?.finalPath ?? '';
    await until(() => Promise.resolve(existsSync(saved)), Boolean, { what: 'the saved video' });
    expect(readFileSync(saved)).toEqual(fixtureFile('media/video/sample.mp4'));

    const listed = () => mg.worker.evaluate(() => chrome.downloads.search({}));
    await until(listed, (items) => items.length === 0, { what: 'the browser list to be empty' });
    const history = await mg.extensionPage('manager.html#history');
    await expect(history.getByRole('heading', { name: 'No download history yet' })).toBeVisible();
    const inventory = await mg.extensionPage('manager.html#inventory');
    await expect(inventory.getByRole('heading', { name: 'Your inventory is empty' })).toBeVisible();

    await mg.worker.evaluate(async () => {
      for (const window of await chrome.windows.getAll()) {
        if (window.incognito && window.id != null) await chrome.windows.remove(window.id);
      }
    });
    await mg.waitForJobs((jobs) => jobs.length === 0);
    expect((await mg.send<{ records: unknown[] }>({ type: 'library/list' })).records).toEqual([]);
    expect(existsSync(saved)).toBe(true);
  } finally {
    await mg.close();
  }
});
