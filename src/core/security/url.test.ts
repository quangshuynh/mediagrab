import { describe, expect, it } from 'vitest';
import {
  classifyScheme,
  hostPermissionPattern,
  isRestrictedPageUrl,
  ownerDomain,
  pageAddress,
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

  it.each([
    'hdntl',
    '__gda__',
    'auth_key',
    'oauth_token',
    'oauth_signature',
    'AWSAccessKeyId',
    'playbackToken',
    'x-auth-token',
    'user_session',
    'csrf_token',
    'streamSecret',
    'md5',
    'st',
    'hash',
  ])('redacts the signature in "%s"', (name) => {
    expect(redactUrl(`https://cdn.example.com/v.mp4?${name}=dGhpcy1pcy1hLXRva2Vu&q=hd`)).toBe(
      `https://cdn.example.com/v.mp4?${name}=REDACTED&q=hd`,
    );
  });

  it('redacts short values of names that always hold a secret', () => {
    const names =
      'token access_token accesstoken auth auth_token authorization id_token refresh_token ' +
      'signature sig sign key apikey api_key api-key password passwd pass pwd secret ' +
      'client_secret session sessionid session_id sid jwt code credential credentials policy ' +
      'key-pair-id hdnts hdnea __token__ hmac otp ticket x-amz-signature x-amz-credential ' +
      'x-amz-security-token x-goog-signature x-goog-credential x-goog-security-token';
    for (const name of names.split(' ')) {
      expect(redactUrl(`https://example.com/a?${name}=1`)).toBe(
        `https://example.com/a?${name}=REDACTED`,
      );
    }
  });

  it.each([
    'country_code=us',
    'video_key=42',
    'v=dQw4w9WgXcQ',
    'keyword=music',
    'st=30',
    'hash=intro',
    'design=dark',
    'author=mia',
  ])('keeps "%s", which identifies the page', (query) => {
    expect(redactUrl(`https://example.com/watch?${query}`)).toBe(
      `https://example.com/watch?${query}`,
    );
  });

  it('redacts signatures that are part of the path', () => {
    const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ2aWRlbyJ9.c2lnbmF0dXJl';
    expect(redactUrl(`https://stream.example.com/${jwt}/manifest/video.m3u8`)).toBe(
      'https://stream.example.com/REDACTED/manifest/video.m3u8',
    );
    expect(redactUrl('https://cdn.example.com/exp=1700000000~acl=%2F*~hmac=0a1b2c/a/v.mp4')).toBe(
      'https://cdn.example.com/exp=1700000000~acl=%2F*~hmac=REDACTED/a/v.mp4',
    );
    expect(redactUrl('https://cdn.example.com/bcdn_token=Ab-1&expires=17/a/playlist.m3u8')).toBe(
      'https://cdn.example.com/bcdn_token=REDACTED&expires=17/a/playlist.m3u8',
    );
    expect(redactUrl('https://example.com/a=b/name~1.mp4')).toBe(
      'https://example.com/a=b/name~1.mp4',
    );
  });

  it('redacts the parts of an address inside another one', () => {
    const inner = 'https://cdn.example.com/v.mp4?token=abc&w=1280';
    expect(redactUrl(`https://example.com/get?url=${encodeURIComponent(inner)}&n=1`)).toBe(
      `https://example.com/get?url=${encodeURIComponent(
        'https://cdn.example.com/v.mp4?token=REDACTED&w=1280',
      )}&n=1`,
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

describe('pageAddress', () => {
  it('leaves out a fragment that names a place on the page', () => {
    for (const fragment of ['', '#', '#notes', '#t=30', '#:~:text=lesson', '#/', '#!/', '#!']) {
      expect(pageAddress(`https://a.test/course?id=1${fragment}`)).toBe(
        'https://a.test/course?id=1',
      );
    }
  });

  it('keeps a fragment that names a page, as single-page sites use it', () => {
    for (const route of ['#/lessons/2', '#!/lessons/2', '#/?lesson=2']) {
      expect(pageAddress(`https://a.test/course${route}`)).toBe(`https://a.test/course${route}`);
    }
    expect(pageAddress('https://a.test/course#/lessons/2#notes')).toBe(
      'https://a.test/course#/lessons/2',
    );
  });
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

describe('ownerDomain', () => {
  it('names the part of a host that one owner usually has', () => {
    const owners = [
      'https://stream.video.example.com/a',
      'https://www.example.com/',
      'https://cdn.example.co.uk/a',
      'https://example.io/',
      'http://127.0.0.1:4173/a',
      'http://localhost:4174/a',
      'blob:https://example.com/1',
    ].map(ownerDomain);
    expect(owners).toEqual([
      'example.com',
      'example.com',
      'example.co.uk',
      'example.io',
      '127.0.0.1',
      'localhost',
      null,
    ]);
  });
});
