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

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
