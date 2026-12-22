import { isSensitiveParam } from '../security/url';
import { hashString } from '../util/text';

/**
 * Query parameters that never identify different media: analytics tags,
 * cache busters and byte-range selectors used for partial fetching.
 */
const IGNORED_PARAMS = new Set([
  '_',
  'cb',
  'cachebust',
  'cache_bust',
  'cachebuster',
  'nocache',
  'rnd',
  'random',
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'igshid',
  'ref_src',
  'range',
  'bytes',
  'byterange',
]);

/**
 * Deduplication key for a media URL. Equivalent URLs (different fragment,
 * parameter order, tracking parameters or byte ranges) share one key. The key
 * is only used for identity; downloads always use the original URL.
 */
export function canonicalKey(url: string): string {
  const value = url.trim();
  const lower = value.slice(0, 5).toLowerCase();
  if (lower === 'data:') {
    const mime = /^data:([^;,]*)/i.exec(value)?.[1]?.toLowerCase() || 'unknown';
    return `data:${mime}#${hashString(value)}`;
  }
  if (lower === 'blob:') return value;
  try {
    const parsed = new URL(value);
    const params = [...parsed.searchParams.entries()]
      .filter(([name]) => {
        const lowerName = name.toLowerCase();
        return !IGNORED_PARAMS.has(lowerName) && !lowerName.startsWith('utm_');
      })
      .sort(([nameA, valueA], [nameB, valueB]) =>
        nameA === nameB ? compare(valueA, valueB) : compare(nameA, nameB),
      );
    const search = new URLSearchParams(params).toString();
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}${search ? `?${search}` : ''}`;
  } catch {
    return value;
  }
}

/** In a path: a UUID, or a hash or another long mix of letters and digits. No two videos share it. */
const IDENTIFIER = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|(?=[a-z]*\d)(?=\d*[a-z])[a-z\d]{16,}/i;

/** Parameters that say from where, until when and signed by which key a file is sent. */
const DELIVERY_PARAM = /^(?:cdn|skid|exp|expires?|expiry|expiration|x-(?:amz|goog)-.*)$/i;

/**
 * Key of a streaming playlist. Some services answer every request with other
 * addresses for the same playlists: another host, a new signature. Where the
 * path holds an identifier, only it and the remaining parameters count;
 * otherwise the whole address does.
 */
export function playlistKey(url: string): string {
  const key = canonicalKey(url);
  if (!/^https?:/.test(key)) return key;
  const { pathname, searchParams } = new URL(key);
  if (!IDENTIFIER.test(pathname)) return key;
  const params = [...searchParams].filter(
    ([name, value]) => !DELIVERY_PARAM.test(name) && !isSensitiveParam(name, value),
  );
  return `${pathname}?${new URLSearchParams(params).toString()}`;
}

/** The path of a playlist's address, when an identifier in it says which playlist it is. */
export function playlistPath(url: string): string | null {
  const key = canonicalKey(url);
  if (!/^https?:/.test(key)) return null;
  const { pathname } = new URL(key);
  return IDENTIFIER.test(pathname) ? pathname : null;
}

/**
 * Keys of the playlists that one stream names. Where these have different
 * paths, the path alone counts: the parameters of the next answer may differ
 * in ways that are not known here, such as the route or a key of the network it
 * comes from. A parameter may still name the video of a playlist that stands
 * alone, or the quality of playlists that share a path.
 */
export function playlistKeys(urls: string[]): string[] {
  const named = urls.map((url) => ({ key: playlistKey(url), path: playlistPath(url) }));
  const telling = new Set(named.map(({ path }) => path)).size > 1;
  return named.map(({ key, path }) =>
    telling && path != null && named.every((other) => other.path !== path || other.key === key)
      ? path
      : key,
  );
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
