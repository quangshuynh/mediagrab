import { describe, expect, it } from 'vitest';
import {
  classifyScheme,
  hasSensitiveParams,
  hostPermissionPattern,
  isRestrictedPageUrl,
  redactUrl,
  safeExternalUrl,
  siteDomain,
  toAbsoluteUrl,
} from './url';

describe('classifyScheme', () => {
  it.each([
    ['https://cdn.example.com/a.mp4', 'http'],
    ['http://example.com/a.mp3', 'http'],
    ['data:image/png;base64,iVBORw0KGgo=', 'data-media'],
    ['data:audio/wav;base64,UklGRg==', 'data-media'],
    ['data:text/html,<script>alert(1)</script>', 'rejected'],
    ['data:application/javascript,alert(1)', 'rejected'],
    ['blob:https://example.com/550e8400-e29b-41d4-a716-446655440000', 'blob'],
    ['javascript:alert(1)', 'rejected'],
    ['JaVaScRiPt:alert(1)', 'rejected'],
    ['file:///C:/Users/me/video.mp4', 'rejected'],
    ['chrome://settings', 'rejected'],
    ['chrome-extension://abc/page.html', 'rejected'],
    ['ftp://example.com/a.mp4', 'rejected'],
    ['not a url', 'rejected'],
    ['', 'rejected'],
  ])('%s -> %s', (url, expected) => {
    expect(classifyScheme(url)).toBe(expected);
  });
});

describe('toAbsoluteUrl', () => {
  it('resolves relative references against the page URL', () => {
    expect(toAbsoluteUrl('../media/clip.mp4', 'https://example.com/a/b/page.html')).toBe(
      'https://example.com/a/media/clip.mp4',
    );
  });

  it('returns null for unparseable input', () => {
    expect(toAbsoluteUrl('http://', 'https://example.com/')).toBeNull();
  });

  it('trims surrounding whitespace that commonly appears in HTML attributes', () => {
    expect(toAbsoluteUrl('  /x.png \n', 'https://example.com/a/')).toBe(
      'https://example.com/x.png',
    );
  });
});

describe('isRestrictedPageUrl', () => {
  it.each([
    ['chrome://extensions/', true],
    ['edge://settings', true],
    ['brave://rewards', true],
    ['about:blank', true],
    ['chrome-extension://abcdef/popup.html', true],
    ['view-source:https://example.com', true],
    ['devtools://devtools/bundled/inspector.html', true],
    ['https://chromewebstore.google.com/detail/x', true],
    ['https://chrome.google.com/webstore/category/extensions', true],
    ['https://microsoftedge.microsoft.com/addons/detail/x', true],
    ['file:///C:/index.html', true],
    [undefined, true],
    ['https://example.com/watch', false],
    ['http://127.0.0.1:4173/video.html', false],
    ['https://chrome.google.com/search', false],
  ])('%s -> %s', (url, expected) => {
    expect(isRestrictedPageUrl(url)).toBe(expected);
  });
});

describe('redactUrl', () => {
  it('redacts known credential query parameters but keeps harmless ones', () => {
    expect(redactUrl('https://cdn.example.com/v.mp4?token=abc123&quality=hd')).toBe(
      'https://cdn.example.com/v.mp4?token=REDACTED&quality=hd',
    );
  });

  it('matches parameter names case-insensitively', () => {
    expect(
      redactUrl('https://s3.example.com/v.mp4?X-Amz-Signature=deadbeef&X-Amz-Credential=AKIA'),
    ).toBe('https://s3.example.com/v.mp4?X-Amz-Signature=REDACTED&X-Amz-Credential=REDACTED');
  });

  it('removes embedded username and password', () => {
    expect(redactUrl('https://user:secret@example.com/a.mp3')).toBe('https://example.com/a.mp3');
  });

  it('redacts long opaque parameter values that look like signatures', () => {
    const opaque = 'A'.repeat(80);
    expect(redactUrl(`https://example.com/a.mp4?x=${opaque}&page=2`)).toBe(
      'https://example.com/a.mp4?x=REDACTED&page=2',
    );
  });

  it('drops the fragment, which can carry OAuth tokens', () => {
    expect(redactUrl('https://example.com/a.png#access_token=xyz')).toBe(
      'https://example.com/a.png',
    );
  });

  it('summarizes data URLs instead of returning their payload', () => {
    expect(redactUrl('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg')).toBe('data:image/png;…');
  });

  it('returns an empty string for invalid input', () => {
    expect(redactUrl('::::')).toBe('');
  });
});

describe('hasSensitiveParams', () => {
  it('detects signed URLs', () => {
    expect(hasSensitiveParams('https://cdn.example.com/v.mp4?Signature=abc&Expires=1')).toBe(true);
  });

  it('is false for plain media URLs', () => {
    expect(hasSensitiveParams('https://cdn.example.com/v.mp4?w=1280')).toBe(false);
  });

  it('is true when the URL embeds credentials', () => {
    expect(hasSensitiveParams('https://a:b@example.com/v.mp4')).toBe(true);
  });
});

describe('safeExternalUrl', () => {
  it('allows http and https links', () => {
    expect(safeExternalUrl('https://example.com/page')).toBe('https://example.com/page');
  });

  it.each(['javascript:alert(1)', 'data:text/html,hi', 'chrome://settings', 'file:///etc/passwd'])(
    'rejects %s',
    (url) => {
      expect(safeExternalUrl(url)).toBeNull();
    },
  );
});

describe('siteDomain', () => {
  it.each([
    ['https://www.example.com/a', 'example.com'],
    ['https://media.example.co.uk/a', 'media.example.co.uk'],
    ['http://127.0.0.1:4173/x', '127.0.0.1'],
    ['data:image/png;base64,xx', null],
    ['garbage', null],
  ])('%s -> %s', (url, expected) => {
    expect(siteDomain(url)).toBe(expected);
  });
});

describe('hostPermissionPattern', () => {
  it('builds an origin pattern without port, path or query', () => {
    expect(hostPermissionPattern('https://www.example.com:8443/watch?v=1')).toBe(
      'https://www.example.com/*',
    );
  });

  it('returns null for non-web URLs', () => {
    expect(hostPermissionPattern('chrome://settings')).toBeNull();
  });
});
