import { afterEach, describe, expect, it, vi } from 'vitest';
import { ext } from './browser';
import { ALL_SITES_ORIGINS, hostAccessFor, siteAccessPatterns } from './permissions';

describe('siteAccessPatterns', () => {
  it('covers a site and its subdomains, ignoring www and the port', () => {
    expect(siteAccessPatterns('https://www.example.com:8443/watch')).toEqual([
      '*://example.com/*',
      '*://*.example.com/*',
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

  it('returns nothing for non-web pages', () => {
    expect(siteAccessPatterns('chrome://settings')).toEqual([]);
    expect(siteAccessPatterns('file:///C:/a.html')).toEqual([]);
  });
});

describe('hostAccessFor', () => {
  afterEach(() => vi.restoreAllMocks());

  function grant(origins: string[]) {
    const contains = (query: { origins?: string[] }): Promise<boolean> =>
      Promise.resolve((query.origins ?? []).every((origin) => origins.includes(origin)));
    // permissions.contains is overloaded (callback and promise forms); MediaGrab uses the promise form.
    // eslint-disable-next-line @typescript-eslint/no-misused-promises
    vi.spyOn(ext.permissions, 'contains').mockImplementation(contains);
  }

  it('reports all-sites access', async () => {
    grant(ALL_SITES_ORIGINS);
    await expect(hostAccessFor('https://example.com/')).resolves.toBe('all');
  });

  it('reports access granted for the page site only', async () => {
    grant(['*://example.com/*', '*://*.example.com/*']);
    await expect(hostAccessFor('https://www.example.com/a')).resolves.toBe('site');
    await expect(hostAccessFor('https://other.test/a')).resolves.toBe('none');
  });

  it('reports no access for pages without a web URL', async () => {
    grant([]);
    await expect(hostAccessFor(null)).resolves.toBe('none');
  });
});
