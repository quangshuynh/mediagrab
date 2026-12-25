import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXPECTED_MANIFEST } from '../../scripts/lib/package-check.mjs';
import { ext } from './browser';
import {
  ALL_SITES_ORIGINS,
  deliveryAccessPatterns,
  GrantedAccess,
  hostAccessFor,
  siteAccess,
  siteAccessPatterns,
  sitesOfPatterns,
} from './permissions';

/**
 * Whether one match pattern contains another, as Chrome decides it for a
 * permission request: `*` stands for http and https, but `http://*` does not
 * contain `*://`, which also means https.
 */
function covers(outer: string, inner: string): boolean {
  const parse = (pattern: string) => /^(\*|https?):\/\/(\*|(?:\*\.)?[^/*]+)\//.exec(pattern);
  const [, outerScheme, outerHost] = parse(outer) ?? [];
  const [, innerScheme, innerHost] = parse(inner) ?? [];
  if (!outerScheme || !outerHost || !innerScheme || !innerHost) return false;
  if (outerScheme !== innerScheme && !(outerScheme === '*' && innerScheme !== '*')) return false;
  if (outerHost === '*') return true;
  if (!outerHost.startsWith('*.')) return outerHost === innerHost;
  const domain = outerHost.slice(2);
  const host = innerHost.replace(/^\*\./, '');
  return host === domain || host.endsWith(`.${domain}`);
}

function grant(origins: string[]) {
  vi.spyOn(ext.permissions, 'getAll').mockImplementation(() =>
    Promise.resolve({ origins, permissions: [] }),
  );
  vi.spyOn(ext.permissions, 'contains').mockImplementation((query: { origins?: string[] }) =>
    Promise.resolve(
      (query.origins ?? []).every((wanted) => origins.some((granted) => covers(granted, wanted))),
    ),
  );
}

afterEach(() => vi.restoreAllMocks());

describe('siteAccessPatterns', () => {
  it('covers a site and its subdomains over http and https, ignoring www and the port', () => {
    expect(siteAccessPatterns('https://www.example.com:8443/watch')).toEqual([
      'http://example.com/*',
      'https://example.com/*',
      'http://*.example.com/*',
      'https://*.example.com/*',
    ]);
  });

  it('uses exact host patterns for IP addresses and localhost', () => {
    expect(siteAccessPatterns('http://127.0.0.1:4173/video.html')).toEqual([
      'http://127.0.0.1/*',
      'https://127.0.0.1/*',
    ]);
    expect(siteAccessPatterns('http://localhost:3000/')).toEqual([
      'http://localhost/*',
      'https://localhost/*',
    ]);
  });

  it('only asks for what the manifest lets MediaGrab request', () => {
    // The browser refuses the whole request if any pattern is not contained
    // by one of the optional host permissions on its own.
    const optional = EXPECTED_MANIFEST.optional_host_permissions;
    for (const url of ['https://www.skool.com/a', 'http://cdn.example.co.uk/b', 'http://[::1]/']) {
      for (const pattern of siteAccessPatterns(url)) {
        expect(optional.some((allowed) => covers(allowed, pattern))).toBe(true);
      }
    }
    for (const pattern of ALL_SITES_ORIGINS) {
      expect(optional.some((allowed) => covers(allowed, pattern))).toBe(true);
    }
  });

  it('returns nothing for non-web pages', () => {
    expect(siteAccessPatterns('chrome://settings')).toEqual([]);
    expect(siteAccessPatterns('file:///C:/a.html')).toEqual([]);
  });
});

describe('deliveryAccessPatterns', () => {
  const pageUrl = 'https://www.course.test/lesson/2';
  const servers = (...urls: string[]) => urls.map((url) => ({ url, pageUrl }));

  it("covers the servers of the page's own site with one question", () => {
    const patterns = deliveryAccessPatterns(
      servers('https://stream.video.course.test/a.m3u8', 'https://east.video.course.test/b.m3u8'),
    );
    expect(patterns).toEqual(siteAccessPatterns(pageUrl));
    expect(sitesOfPatterns(patterns)).toEqual(['course.test']);
  });

  it('covers all servers of a known video service', () => {
    const patterns = deliveryAccessPatterns(
      servers('https://stream.mux.com/a.m3u8', 'https://manifest-east.fastly.mux.com/b.m3u8'),
    );
    expect(patterns).toEqual(['https://mux.com/*', 'https://*.mux.com/*']);
    expect(sitesOfPatterns(patterns)).toEqual(['mux.com']);
  });

  it('asks for other servers one by one, never for a whole hosting company', () => {
    const urls = ['https://d111.cloudfront.net/a.m3u8', 'https://bucket.s3.amazonaws.com/b.m3u8'];
    const patterns = deliveryAccessPatterns(servers(...urls, 'blob:https://x.test/1', 'broken'));
    expect(patterns).toEqual([
      'https://d111.cloudfront.net/*',
      'https://bucket.s3.amazonaws.com/*',
    ]);
    const optional = EXPECTED_MANIFEST.optional_host_permissions;
    for (const pattern of patterns) {
      expect(optional.some((allowed) => covers(allowed, pattern))).toBe(true);
    }
  });
});

describe('hostAccessFor', () => {
  it('reports all-sites access', async () => {
    grant(ALL_SITES_ORIGINS);
    await expect(hostAccessFor('https://example.com/')).resolves.toBe('all');
  });

  it('reports access granted for the page site only', async () => {
    grant(siteAccessPatterns('https://example.com/'));
    await expect(hostAccessFor('https://www.example.com/a')).resolves.toBe('site');
    await expect(hostAccessFor('https://other.test/a')).resolves.toBe('none');
  });

  it('reports access granted for the page address alone', async () => {
    // As the diagnostics panel's Allow button grants it for an embedded player.
    grant(['https://player.vimeo.com/*']);
    await expect(hostAccessFor('https://player.vimeo.com/video/1')).resolves.toBe('site');
    await expect(hostAccessFor('https://vimeo.com/1')).resolves.toBe('none');
  });

  it('reports no access for pages without a web URL', async () => {
    grant(ALL_SITES_ORIGINS);
    await expect(hostAccessFor(null)).resolves.toBe('none');
    grant([]);
    await expect(hostAccessFor('chrome://extensions/')).resolves.toBe('none');
  });
});

describe('siteAccess', () => {
  it('reports access to all websites apart from the sites allowed one by one', async () => {
    grant([
      'http://*/*',
      'https://*/*',
      ...siteAccessPatterns('https://www.skool.com/'),
      ...siteAccessPatterns('http://127.0.0.1:4173/'),
    ]);
    await expect(siteAccess()).resolves.toEqual({
      allSites: true,
      sites: [
        { site: '127.0.0.1', origins: ['http://127.0.0.1/*', 'https://127.0.0.1/*'] },
        { site: 'skool.com', origins: siteAccessPatterns('https://www.skool.com/') },
      ],
    });
  });

  it('reports nothing allowed on a new installation', async () => {
    grant([]);
    await expect(siteAccess()).resolves.toEqual({ allSites: false, sites: [] });
  });
});

describe('GrantedAccess', () => {
  it('knows which pages may be read without a click', async () => {
    grant(['https://*.example.com/*', 'http://127.0.0.1/*', 'https://exact.test/*']);
    const access = new GrantedAccess();
    expect(access.allows('https://www.example.com/')).toBe(false); // Nothing until it is loaded.
    await access.refresh();
    expect(access.allows('https://www.example.com/watch?v=1')).toBe(true);
    expect(access.allows('https://example.com/')).toBe(true);
    expect(access.allows('http://127.0.0.1:4173/video.html')).toBe(true);
    expect(access.allows('https://exact.test/')).toBe(true);

    expect(access.allows('http://www.example.com/')).toBe(false);
    expect(access.allows('https://notexample.com/')).toBe(false);
    expect(access.allows('https://example.com.evil.test/')).toBe(false);
    expect(access.allows('https://sub.exact.test/')).toBe(false);
    expect(access.allows('https://127.0.0.1/')).toBe(false);
  });

  it('follows access to all websites, and only to websites', async () => {
    grant(ALL_SITES_ORIGINS);
    const access = new GrantedAccess();
    await access.refresh();
    expect(access.allows('http://anything.test/')).toBe(true);
    expect(access.allows('https://anything.test:8443/')).toBe(true);
    expect(access.allows('file:///C:/video.mp4')).toBe(false);
    expect(access.allows('chrome://settings/')).toBe(false);
    expect(access.allows('not an address')).toBe(false);

    grant([]);
    await access.refresh();
    expect(access.allows('https://anything.test/')).toBe(false);
  });

  it('understands every form in which browsers report access', async () => {
    const allows = async (pattern: string, url: string) => {
      grant([pattern]);
      const access = new GrantedAccess();
      await access.refresh();
      return access.allows(url);
    };
    expect(await allows('<all_urls>', 'https://a.test/')).toBe(true);
    expect(await allows('*://*/*', 'http://a.test/')).toBe(true);
    expect(await allows('*://*.a.test/*', 'https://b.a.test/')).toBe(true);
    expect(await allows('http://localhost:3000/*', 'http://localhost:3000/x')).toBe(true);
    expect(await allows('http://localhost:3000/*', 'http://localhost:4000/x')).toBe(false);
    expect(await allows('http://[::1]/*', 'http://[::1]:8080/')).toBe(true);
    expect(await allows('file:///*', 'https://a.test/')).toBe(false);
  });
});
