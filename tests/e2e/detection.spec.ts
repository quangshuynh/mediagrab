import { expect, SITE, test, until } from './harness';

/** Automatic detection on sites the extension may access (e2e build: fixture origins only). */
test.describe('automatic detection', () => {
  test('registers the detector for granted origins only', async ({ mg }) => {
    const scripts = await mg.worker.evaluate(() => chrome.scripting.getRegisteredContentScripts());
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.matches?.sort()).toEqual(['http://127.0.0.1/*', 'http://localhost/*']);
    expect(scripts[0]?.allFrames).toBe(true);
  });

  test('detects direct video with metadata, sources and subtitle tracks', async ({ mg }) => {
    const page = await mg.openPage('/video.html');
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(tabId, (items) => items.length >= 8);
    const byUrl = new Map(records.map((record) => [record.url.replace(SITE, ''), record]));

    expect(byUrl.get('/media/video/sample.mp4')).toMatchObject({
      category: 'video',
      container: 'mp4',
      capability: 'direct',
      width: 480,
      height: 270,
      title: 'Test pattern (MP4)',
      thumbnailUrl: `${SITE}/media/video/poster.jpg`,
    });
    expect(byUrl.get('/media/video/sample.mp4')?.duration).toBeCloseTo(3, 0);
    expect(byUrl.get('/media/video/sample.webm')).toMatchObject({
      category: 'video',
      container: 'webm',
    });
    expect(byUrl.get('/media/video/sample.mov')).toMatchObject({
      category: 'video',
      container: 'mov',
    });
    expect(byUrl.get('/media/video/sample.mkv')).toMatchObject({
      category: 'video',
      container: 'mkv',
    });
    expect(byUrl.get('/media/subtitles/captions-en.vtt')).toMatchObject({
      category: 'subtitle',
      subtitle: { kind: 'subtitles', language: 'en', label: 'English' },
    });
    expect(byUrl.get('/media/subtitles/captions.srt')?.category).toBe('subtitle');
    expect(byUrl.get('/media/subtitles/captions.ttml')?.category).toBe('subtitle');
  });

  test('detects audio in elements, sources, links and frames', async ({ mg }) => {
    const page = await mg.openPage('/audio.html');
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(tabId, (items) => items.length >= 7);
    const formats = records
      .filter((record) => record.category === 'audio')
      .map((record) => record.container);
    expect(formats.sort()).toEqual(['aac', 'flac', 'm4a', 'mp3', 'ogg', 'opus', 'wav']);
    const mp3 = records.find((record) => record.container === 'mp3');
    expect(mp3?.duration).toBeCloseTo(3, 0);
  });

  test('detects images, picks the largest srcset candidate and filters icons', async ({ mg }) => {
    const page = await mg.openPage('/images.html');
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(tabId, (items) => items.length >= 10);
    const urls = records.map((record) => record.url.replace(SITE, ''));
    for (const format of ['png', 'webp', 'avif', 'bmp']) {
      expect(urls).toContain(`/media/images/pattern.${format}`);
    }
    expect(urls).toContain('/media/images/animated.gif');
    expect(urls).toContain('/media/images/vector.svg');
    // srcset: the 1280w candidate becomes the downloadable image, with the others as variants.
    const responsive = records.find((record) => record.variants.length === 3);
    expect(responsive?.url).toBe(`${SITE}/media/images/photo-1280.jpg`);
    // Lazy loading: the real image, not the placeholder.
    expect(urls).toContain('/media/images/photo-640.jpg');
    // Linked thumbnail: the full-size photo carries the thumbnail as its preview.
    const thumb = records.find((record) => record.url.endsWith('/thumb-160.jpg'));
    expect(thumb?.thumbnailOf).toBe(`${SITE}/media/images/photo-1280.jpg`);
    // An image declared as 1x1 is not reported, not even while it is loading.
    expect(urls).not.toContain('/media/images/pixel.gif');

    // The popup applies the minimum image size: the 64x64 icon is not listed.
    const popup = await mg.popupFor(page);
    const list = popup.getByRole('list', { name: 'Detected media' });
    await expect(list.getByText('Pattern (PNG)')).toBeVisible();
    await expect(list.getByText('Icon', { exact: true })).toHaveCount(0);
    await expect(list.getByText('Thumbnail linking to the full photo')).toHaveCount(0);
    // The size of its 1x1 placeholder does not count as the size of a photo.
    await expect(list.getByText('Lazy loaded photo')).toBeVisible();
  });

  test('takes a tracking pixel off the list once it has loaded', async ({ mg }) => {
    const page = await mg.openPage('/images.html');
    const tabId = await mg.tabId(page);
    const isPixel = (record: { url: string }) => record.url.endsWith('/pixel.gif?visit=7');
    // Held back, as by a slow server: until it arrives, nothing tells that it is a pixel.
    let deliver = () => {};
    const held = new Promise<void>((resolve) => {
      deliver = resolve;
    });
    await page.route('**/pixel.gif?visit=7', async (route) => {
      await held;
      await route.continue();
    });
    await page.evaluate(() => {
      const image = document.createElement('img');
      image.src = '/media/images/pixel.gif?visit=7';
      document.body.append(image);
    });
    await mg.waitForRecords(tabId, (items) => items.some(isPixel));
    deliver();
    const records = await mg.waitForRecords(tabId, (items) => !items.some(isPixel));
    expect(records.length).toBeGreaterThanOrEqual(10);
  });

  test('detects media inserted after the page loaded', async ({ mg }) => {
    const page = await mg.openPage('/dynamic.html');
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(
      tabId,
      (items) =>
        items.some((record) => record.url.endsWith('/photo-640.jpg')) &&
        items.some((record) => record.url.endsWith('/sample.webm')),
    );
    await page.getByRole('button', { name: 'Insert another video' }).click();
    await page.getByRole('button', { name: 'Insert audio' }).click();
    const records = await mg.waitForRecords(
      tabId,
      (items) =>
        items.some((record) => record.url.endsWith('/sample.mov')) &&
        items.some((record) => record.url.endsWith('/tone.flac')),
    );
    expect(records.find((record) => record.url.endsWith('/tone.flac'))?.category).toBe('audio');
  });

  test('does not keep components in memory that the page has dropped', async ({ mg }) => {
    const page = await mg.openPage('/empty.html');
    await expect.poll(async () => (await mg.tabState(await mg.tabId(page))).scanned).toBe(true);
    const cdp = await mg.context.newCDPSession(page);
    const shadowRoots = async (): Promise<number> => {
      await cdp.send('HeapProfiler.collectGarbage');
      const { result } = await cdp.send('Runtime.evaluate', { expression: 'ShadowRoot.prototype' });
      const { objects } = await cdp.send('Runtime.queryObjects', {
        prototypeObjectId: result.objectId ?? '',
      });
      const found = { objectId: objects.objectId ?? '' };
      const { result: count } = await cdp.send('Runtime.callFunctionOn', {
        ...found,
        functionDeclaration: 'function () { return this.length; }',
        returnByValue: true,
      });
      // Until then the answer keeps them in memory itself.
      await cdp.send('Runtime.releaseObject', found);
      return Number(count.value);
    };
    await page.evaluate(() => {
      for (let index = 0; index < 50; index += 1) {
        const card = document.createElement('div');
        const root = card.attachShadow({ mode: 'open' });
        if (index === 0) root.innerHTML = '<video src="/media/video/sample.mp4"></video>';
        document.body.append(card);
      }
    });
    // MediaGrab has looked into them.
    await mg.waitForRecords(await mg.tabId(page), ([record]) => record?.domSources[0] === 'video');
    expect(await shadowRoots()).toBe(50);
    await page.evaluate(() => document.body.replaceChildren());
    await expect.poll(shadowRoots).toBe(0);
  });

  test('lists media that a page loads only in sight, each once, before and after', async ({
    mg,
  }) => {
    const page = await mg.openPage('/lazy.html');
    const popup = await mg.popupFor(page);
    const entry = (name: string) =>
      popup
        .getByRole('list', { name: 'Detected media' })
        .locator(':scope > li')
        .filter({ hasText: name });
    const named = ['A file for later', 'Two formats for later', 'Two pictures for later'];

    // What the page names beforehand is known before it loads.
    for (const name of named) await expect(entry(name)).toHaveCount(1);
    await expect(entry('Two formats for later')).toContainText('Also as MOV');
    await expect(entry('A stream for later')).toContainText('Playback has not started');
    await expect(entry('for later')).toHaveCount(4);

    await page.bringToFront();
    for (const element of await page.locator('.lazy').all()) await element.scrollIntoViewIfNeeded();
    for (const name of ['A file for later', 'Two formats for later']) {
      await expect(entry(name)).toContainText('480×270');
    }
    await expect(entry('A stream for later')).toContainText('3 qualities');
    await expect(entry('A frame for later')).toContainText('HLS');
    for (const name of named) await expect(entry(name)).toHaveCount(1);
    await expect(entry('for later')).toHaveCount(5);
  });

  test('flags media inside advertisement containers and hides it by default', async ({ mg }) => {
    const page = await mg.openPage('/ads.html');
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(tabId, (items) => items.length >= 3);
    expect(records.find((record) => record.url.endsWith('/sample.mp4'))?.likelyAd).toBe(false);
    expect(records.find((record) => record.url.endsWith('/sample.webm'))?.likelyAd).toBe(true);
    const popup = await mg.popupFor(page);
    const list = popup.getByRole('list', { name: 'Detected media' });
    await expect(list.getByText('Article video')).toBeVisible();
    await expect(list.getByText('Sponsored clip')).toHaveCount(0);
  });

  test('records explicit attribution metadata of the page', async ({ mg }) => {
    const page = await mg.openPage('/creator.html');
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(tabId, (items) => items.length >= 1);
    // Media can be found before the page's metadata has been parsed.
    const state = await until(
      () => mg.tabState(tabId),
      (value) => value.meta?.siteName != null,
      { what: 'page metadata' },
    );
    expect(state.meta).toEqual({
      siteName: 'MediaGrab Fixtures',
      author: 'MediaGrab Test Studio',
      publisher: null,
      license: null,
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    });
  });

  test('reports a page without media as scanned and empty', async ({ mg }) => {
    const page = await mg.openPage('/empty.html');
    const tabId = await mg.tabId(page);
    const popup = await mg.popupFor(page);
    await expect(popup.getByRole('heading', { name: 'No media found on this page' })).toBeVisible();
    const state = await mg.tabState(tabId);
    expect(state.records).toEqual([]);
  });

  test('says so too when the settings leave out all that a page has', async ({ mg }) => {
    await mg.updateSettings({ detection: { minImageWidth: 200 } });
    const page = await mg.openPage('/empty.html');
    await page.evaluate(() => {
      const picture = new Image();
      picture.src = '/media/images/thumb-160.jpg';
      document.body.append(picture);
    });
    await mg.waitForRecords(await mg.tabId(page), (records) =>
      records.some((record) => record.width === 160),
    );
    const popup = await mg.popupFor(page);
    await expect(popup.getByRole('heading', { name: 'No media found on this page' })).toBeVisible();
    await expect(popup.locator('span[data-page-status]')).toHaveText('No media detected');
  });

  test('shows the number of downloadable entries on the toolbar badge', async ({ mg }) => {
    const page = await mg.openPage('/audio.html');
    const tabId = await mg.tabId(page);
    await mg.waitForRecords(tabId, (items) => items.length >= 7);
    await expect
      .poll(() => mg.worker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId))
      // Two of the seven files are the same sound in two formats.
      .toBe('6');
  });
});
