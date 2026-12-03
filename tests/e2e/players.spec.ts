import { expect, SITE, test } from './harness';

/** Modern players: web components, embedded frames, Media Source playback. */
test.describe('players built from web components', () => {
  test('finds media inside open, closed and nested shadow roots', async ({ mg }) => {
    const page = await mg.openPage('/players/shadow.html');
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(
      tabId,
      (items) => items.filter((item) => item.methods.includes('dom')).length >= 3,
    );
    const byUrl = new Map(records.map((record) => [record.url.replace(SITE, ''), record]));
    expect(byUrl.get('/media/video/sample.mp4')).toMatchObject({
      title: 'Shadow lesson (open)',
      domSources: ['video'],
    });
    expect(byUrl.get('/media/video/sample.webm')).toMatchObject({
      title: 'Shadow lesson (closed)',
      domSources: ['video'],
    });
    // Inserted into a shadow root after the page loaded.
    expect(byUrl.get('/media/audio/tone.mp3')).toMatchObject({
      category: 'audio',
      title: 'Nested shadow audio',
      domSources: ['audio'],
    });
  });
});

test.describe('players built from web components (toolbar button only)', () => {
  test.use({ build: 'standard' });

  test('finds shadow DOM media when the popup is opened', async ({ mg }) => {
    const page = await mg.openPage('/players/shadow.html');
    await page.waitForTimeout(1000);
    await mg.triggerAction(page);
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(
      tabId,
      (items) => items.filter((item) => item.domSources.length > 0).length >= 3,
    );
    expect(records.map((record) => record.title).sort()).toEqual([
      'Nested shadow audio',
      'Shadow lesson (closed)',
      'Shadow lesson (open)',
    ]);
  });
});
