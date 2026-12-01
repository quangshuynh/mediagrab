import { expect, SITE, test, until } from './harness';

test.describe('toolbar button without site access (shipped build)', () => {
  test.use({ build: 'standard' });

  test('clicking the toolbar button grants one-time access and scans the page', async ({ mg }) => {
    const page = await mg.openPage('/video.html');
    await mg.triggerAction(page);

    // The real popup opens for the tab and requests a scan through activeTab.
    await until(
      () => mg.worker.evaluate(() => chrome.runtime.getContexts({ contextTypes: ['POPUP'] })),
      (contexts) => contexts.length > 0,
      { what: 'the popup to open' },
    );
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(tabId, (items) => items.length >= 6);
    const urls = records.map((record) => record.url);
    expect(urls).toContain(`${SITE}/media/video/sample.mp4`);
    expect(urls).toContain(`${SITE}/media/video/sample.webm`);
    expect(urls).toContain(`${SITE}/media/subtitles/captions-en.vtt`);

    const state = await mg.tabState(tabId);
    expect(state.hostAccess).toBe('none');
    expect(state.autoDetect).toBe(false);
    expect(state.scanned).toBe(true);
  });

  test('the popup shows the permission prompt for automatic detection', async ({ mg }) => {
    const page = await mg.openPage('/audio.html');
    await mg.triggerAction(page);
    const popup = await mg.popupFor(page);
    await expect(popup.getByText('Scanned when you open MediaGrab')).toBeVisible();
    await expect(popup.getByRole('button', { name: 'Detect automatically here' })).toBeVisible();
    await expect(
      popup.getByRole('list', { name: 'Detected media' }).getByRole('listitem'),
    ).not.toHaveCount(0);
  });

  test('pages navigated to after the click are not scanned', async ({ mg }) => {
    const page = await mg.openPage('/video.html');
    await mg.triggerAction(page);
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(tabId, (items) => items.length > 0);
    await page.goto(`${SITE}/audio.html`);
    await page.waitForTimeout(1500);
    // activeTab ends with the navigation: nothing from the new page is collected.
    const state = await mg.tabState(tabId);
    expect(state.records.some((record) => record.url.includes('tone'))).toBe(false);
  });
});
