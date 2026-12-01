import { expect, listFiles, test } from './harness';

test.describe('protected and unsupported media', () => {
  test('refuses encrypted, DRM-protected, live and Media Source media', async ({ mg }) => {
    const page = await mg.openPage('/protected.html');
    const tabId = await mg.tabId(page);
    const records = await mg.waitForRecords(tabId, (items) => items.length >= 4);
    for (const record of records.filter((item) => item.stream)) {
      await mg.send({ type: 'stream/analyze', tabId, mediaId: record.id });
    }
    const analysed = await mg.waitForRecords(tabId, (items) =>
      items.filter((item) => item.stream).every((item) => item.stream?.state === 'unsupported'),
    );
    const find = (suffix: string) => analysed.find((record) => record.url.endsWith(suffix));

    expect(find('/hls/encrypted/index.m3u8')).toMatchObject({
      capability: 'none',
      unsupported: { code: 'encrypted' },
    });
    expect(find('/hls/encrypted/index.m3u8')?.unsupported?.message).toContain('AES-128');
    expect(find('/dash/protected.mpd')?.unsupported?.message).toContain('Widevine');
    expect(find('/hls/live/index.m3u8')?.unsupported?.code).toBe('live-stream');
    const blob = analysed.find((record) => record.url.startsWith('blob:'));
    expect(blob).toMatchObject({
      category: 'video',
      capability: 'none',
      unsupported: { code: 'blob-url' },
    });

    // Asking to download them anyway is refused with the reason and nothing is saved.
    const response = await mg.send<{ jobs: unknown[]; errors: Array<{ message: string }> }>({
      type: 'download/start',
      saveAs: false,
      items: analysed.map((record) => ({
        tabId,
        mediaId: record.id,
        variantUrl: null,
        stream: null,
      })),
    });
    expect(response.jobs).toEqual([]);
    expect(response.errors).toHaveLength(analysed.length);
    expect(listFiles(mg.downloadsDir)).toEqual([]);
  });

  test('explains why unsupported items cannot be downloaded in the popup', async ({ mg }) => {
    const page = await mg.openPage('/protected.html');
    const popup = await mg.popupFor(page);
    const list = popup.getByRole('list', { name: 'Detected media' });
    await expect(list.getByText(/encrypted or DRM-protected/).first()).toBeVisible();
    await expect(list.getByText(/Media Source Extensions/)).toBeVisible();
    await expect(
      list.getByRole('button', { name: /^Download HLS with AES-128 encryption$/ }),
    ).toHaveCount(0);
  });
});
