import { describe, expect, it } from 'vitest';
import {
  isExtensionPageSender,
  MAX_REPORT_ITEMS,
  parseDetectorMessage,
  parseUiRequest,
  rawItemToCandidate,
  type RawItem,
} from './messages';

const report = (items: unknown[]) => ({
  type: 'detector/report',
  pageUrl: 'https://site.test/page',
  pageTitle: 'Page',
  frameUrl: 'https://site.test/page',
  isTop: true,
  items,
});

const item: RawItem = {
  url: 'https://cdn.site.test/clip.mp4',
  source: 'video',
  mime: null,
  width: 1280,
  height: 720,
  duration: 12,
  live: false,
  title: 'Clip',
  thumbnailUrl: null,
  track: null,
  variants: [],
  ad: false,
  thumbnailOf: null,
  element: null,
  play: null,
  notFor: [],
  preview: null,
  inherited: false,
  player: null,
  initiator: null,
  partial: false,
  at: null,
  againAt: null,
};

describe('parseDetectorMessage', () => {
  it('accepts a well-formed report', () => {
    const parsed = parseDetectorMessage(report([item]));
    expect(parsed?.type).toBe('detector/report');
  });

  it('rejects unknown message types and malformed payloads', () => {
    expect(parseDetectorMessage({ type: 'download/start' })).toBeNull();
    expect(parseDetectorMessage(report([{ ...item, width: 'wide' }]))).toBeNull();
    expect(parseDetectorMessage(null)).toBeNull();
  });

  it('drops items beyond the per-report limit', () => {
    const items = Array.from({ length: MAX_REPORT_ITEMS + 25 }, (_, index) => ({
      ...item,
      url: `https://cdn.site.test/${index}.mp4`,
    }));
    const parsed = parseDetectorMessage(report(items));
    expect(parsed?.type === 'detector/report' && parsed.items.length).toBe(MAX_REPORT_ITEMS);
  });

  it('rejects absurdly long URLs', () => {
    expect(
      parseDetectorMessage(report([{ ...item, url: `https://x.test/${'a'.repeat(10000)}` }])),
    ).toBeNull();
  });

  it('strips unexpected fields', () => {
    const parsed = parseDetectorMessage({ ...report([item]), cookie: 'secret=1' });
    expect(parsed).not.toHaveProperty('cookie');
  });

  it('accepts a hello message with page metadata', () => {
    const parsed = parseDetectorMessage({
      type: 'detector/hello',
      pageUrl: 'https://site.test/page',
      pageTitle: 'Page',
      frameUrl: 'https://site.test/page',
      isTop: true,
      navigation: false,
      meta: { siteName: 'Site', author: null, publisher: null, license: null, licenseUrl: null },
    });
    expect(parsed?.type).toBe('detector/hello');
  });
});

describe('rawItemToCandidate', () => {
  it('converts a DOM item into a classification candidate', () => {
    const candidate = rawItemToCandidate(item, 'https://site.test/frame');
    expect(candidate).toMatchObject({
      url: 'https://cdn.site.test/clip.mp4',
      method: 'dom',
      domSource: 'video',
      width: 1280,
      frameUrl: 'https://site.test/frame',
    });
  });

  it('maps resource timing entries to their own detection method', () => {
    expect(rawItemToCandidate({ ...item, source: 'resource' }, null)).toMatchObject({
      method: 'resource-timing',
      domSource: null,
    });
  });

  it('keeps how a resource was loaded and whether the response was partial', () => {
    expect(
      rawItemToCandidate({ ...item, source: 'resource', initiator: 'script', partial: true }, null),
    ).toMatchObject({ requestType: 'xmlhttprequest', partialResponse: true });
    expect(rawItemToCandidate({ ...item, source: 'resource' }, null)).toMatchObject({
      requestType: null,
      partialResponse: false,
    });
  });

  it('restores live streams as an infinite duration', () => {
    expect(rawItemToCandidate({ ...item, duration: null, live: true }, null).duration).toBe(
      Infinity,
    );
  });
});

describe('parseUiRequest', () => {
  it('accepts a download request', () => {
    expect(
      parseUiRequest({
        type: 'download/start',
        items: [{ tabId: 3, mediaId: '3-abc', variantUrl: null, stream: null }],
        saveAs: false,
      })?.type,
    ).toBe('download/start');
  });

  it('rejects download requests with negative tab ids', () => {
    expect(
      parseUiRequest({
        type: 'download/start',
        items: [{ tabId: -1, mediaId: 'x', variantUrl: null, stream: null }],
        saveAs: false,
      }),
    ).toBeNull();
  });

  it('rejects unknown actions', () => {
    expect(parseUiRequest({ type: 'download/action', jobId: 'a', action: 'explode' })).toBeNull();
  });
});

describe('isExtensionPageSender', () => {
  const extensionOrigin = 'chrome-extension://abcdefghijklmnop/';

  it('accepts extension pages of this extension', () => {
    expect(
      isExtensionPageSender(
        { id: 'abcdefghijklmnop', url: 'chrome-extension://abcdefghijklmnop/popup.html' },
        'abcdefghijklmnop',
        extensionOrigin,
      ),
    ).toBe(true);
  });

  it('rejects content scripts, which report the web page URL', () => {
    expect(
      isExtensionPageSender(
        { id: 'abcdefghijklmnop', url: 'https://evil.test/', tab: { id: 4 } },
        'abcdefghijklmnop',
        extensionOrigin,
      ),
    ).toBe(false);
  });

  it('rejects other extensions', () => {
    expect(
      isExtensionPageSender(
        { id: 'zzzz', url: 'chrome-extension://zzzz/popup.html' },
        'abcdefghijklmnop',
        extensionOrigin,
      ),
    ).toBe(false);
  });
});
