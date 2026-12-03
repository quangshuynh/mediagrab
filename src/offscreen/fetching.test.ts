import { afterEach, describe, expect, it, vi } from 'vitest';
import { request } from './fetching';

/** A CDN that, like the browser's CORS check, refuses requests sent with cookies. */
function cdnAllowingAnySiteWithoutCookies() {
  return vi.fn((_url: string, init?: RequestInit) =>
    init?.credentials === 'include'
      ? Promise.reject(new TypeError('Failed to fetch'))
      : Promise.resolve(new Response('#EXTM3U')),
  );
}

describe('request', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('repeats a request that failed with cookies without them, then remembers the origin', async () => {
    const fetch = cdnAllowingAnySiteWithoutCookies();
    vi.stubGlobal('fetch', fetch);
    const response = await request('https://cdn-a.test/v/master.m3u8');
    expect(await response.text()).toBe('#EXTM3U');
    await request('https://cdn-a.test/v/segment-1.ts');
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.credentials])).toEqual([
      ['https://cdn-a.test/v/master.m3u8', 'include'],
      ['https://cdn-a.test/v/master.m3u8', 'omit'],
      ['https://cdn-a.test/v/segment-1.ts', 'omit'],
    ]);
  });

  it('sends cookies to origins that accept them', async () => {
    const fetch = vi.fn(() => Promise.resolve(new Response('ok')));
    vi.stubGlobal('fetch', fetch);
    await request('https://site-b.test/stream.m3u8');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]).toEqual([
      'https://site-b.test/stream.m3u8',
      expect.objectContaining({ credentials: 'include' }),
    ]);
  });

  it('does not repeat timeouts or cancellations', async () => {
    const timeout = new DOMException('The operation timed out.', 'TimeoutError');
    const fetch = vi.fn(() => Promise.reject(timeout));
    vi.stubGlobal('fetch', fetch);
    await expect(request('https://cdn-c.test/slow.m3u8')).rejects.toBe(timeout);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
