import { isSensitiveParam, ownerDomain } from '../security/url';
import { hashString } from '../util/text';
import { expiryOf } from './expiry';

/**
 * Query parameters that never identify different media: analytics tags,
 * cache busters and byte-range selectors used for partial fetching. The same
 * goes for all names that begin as `IGNORED_PREFIX` says.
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

/** Analytics tags, and what an HLS player adds when it loads a live playlist again. */
const IGNORED_PREFIX = /^(?:utm_|_hls_)/i;

/**
 * In a path: a UUID, or a hash or another long mix of letters and digits. No
 * two videos share it. It is looked for at the beginning of a word only: within
 * thousands of letters each of them would be a beginning otherwise.
 */
const IDENTIFIER =
  /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|(?<![a-z\d])(?=[a-z]*\d)(?=\d*[a-z])[a-z\d]{16,}/i;

const IDENTIFIERS = new RegExp(IDENTIFIER, 'gi');

/**
 * Parameters that sign an address or limit its life. They change with every
 * answer of a server and never say which file is meant.
 */
const SIGNING_PARAM =
  /^(?:signature|sig|hmac|policy|key-pair-id|exp|expires?|expiry|expiration|x-(?:amz|goog)-.*|hdn(?:ts|ea|tl)|__gda__)$/i;

/** Folders that sign an address: "exp=1700000000~acl=%2F*~hmac=0a1b". */
const SIGNED_FOLDER = /(?:^|~)(?:hmac|signature)=/i;

/** Parameters that say from where, and signed by which key, a file is sent. */
const DELIVERY_PARAM = /^(?:cdn|skid)$/i;

/** The path says which file is meant: it ends with an extension or holds an identifier. */
function namesFile(pathname: string): boolean {
  return /\.[a-z\d]{2,5}$/i.test(pathname) || IDENTIFIER.test(pathname);
}

/** An address without its fragment and what never tells files apart, its parameters in order. */
function normalize(url: string, keep: (name: string) => boolean = () => true): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const params = [...parsed.searchParams]
    .filter(
      ([name]) =>
        !IGNORED_PARAMS.has(name.toLowerCase()) && !IGNORED_PREFIX.test(name) && keep(name),
    )
    .sort(([nameA, valueA], [nameB, valueB]) =>
      nameA === nameB ? compare(valueA, valueB) : compare(nameA, nameB),
    );
  parsed.search = new URLSearchParams(params).toString();
  parsed.hash = '';
  return parsed;
}

/**
 * Deduplication key for a media URL. Equivalent URLs (different fragment,
 * parameter order, tracking parameters, byte ranges or signatures) share one
 * key. The key is only used for identity; downloads always use the original URL.
 */
export function canonicalKey(url: string): string {
  const value = url.trim();
  const lower = value.slice(0, 5).toLowerCase();
  if (lower === 'data:') {
    const mime = /^data:([^;,]*)/i.exec(value)?.[1]?.toLowerCase() || 'unknown';
    return `data:${mime}#${hashString(value)}`;
  }
  if (lower === 'blob:') return value;
  let parsed = normalize(value);
  if (parsed && namesFile(parsed.pathname)) {
    parsed = normalize(value, (name) => !SIGNING_PARAM.test(name));
  }
  return parsed ? `${parsed.protocol}//${parsed.host}${parsed.pathname}${parsed.search}` : value;
}

/** Playlists that say themselves that they are one quality or track of a stream. */
const RENDITION_NAME = /\/(?:rendition|chunk-?list|variant|level)s?(?:[-_][\w-]+)?\.m3u8$/i;

/** What the address of a playlist says. */
export interface PlaylistNames {
  /**
   * Key of the playlist. Some services answer every request with other
   * addresses for the same playlists: another host, a new signature. Where the
   * path holds an identifier, only it and the remaining parameters count;
   * otherwise the whole address does.
   */
  key: string;
  /** Its path without signed folders, when that holds an identifier. */
  path: string | null;
  /** What names the video in its path: the last identifier. */
  identifier: string | null;
  /**
   * The kind of address a service gives its playlists: its site and the path
   * with a star for each identifier. Null when nothing in the path tells
   * videos apart.
   */
  shape: string | null;
  /** Its name says that it is one quality or track of a stream. */
  rendition: boolean;
}

export function playlistNames(url: string): PlaylistNames {
  const key = canonicalKey(url);
  const rendition = RENDITION_NAME.test(url.replace(/[?#].*$/, ''));
  const unnamed = { key, path: null, identifier: null, shape: null, rendition };
  if (!/^https?:/.test(key)) return unnamed;
  const { pathname, searchParams } = new URL(key);
  const folders = pathname.split('/').filter((folder) => !SIGNED_FOLDER.test(folder));
  const path = folders.join('/');
  const identifier = identifiersIn(path).at(-1);
  if (!identifier) return unnamed;
  const params = [...searchParams].filter(
    ([name, value]) => !DELIVERY_PARAM.test(name) && !isSensitiveParam(name, value),
  );
  const pattern = folders.map((folder, index) => {
    if (!IDENTIFIER.test(folder)) return folder;
    return index === folders.length - 1 ? `*${/\.\w+$/.exec(folder)?.[0] ?? ''}` : '*';
  });
  return {
    key: `${path}?${new URLSearchParams(params).toString()}`,
    path,
    identifier,
    shape: `${ownerDomain(url)}${pattern.join('/')}`,
    rendition,
  };
}

export function playlistKey(url: string): string {
  return playlistNames(url).key;
}

/** The identifiers in a text, such as an attribute that names the video of a player. */
export function identifiersIn(text: string): string[] {
  return text.match(IDENTIFIERS) ?? [];
}

/**
 * Of two addresses with the same key, the one to use. An address that was
 * signed anew replaces the one before, unless it says that it ends sooner;
 * otherwise the address seen first stays.
 */
export function freshestUrl(known: string, seen: string): string {
  const [before, after] = [normalize(known), normalize(seen)];
  if (known === seen || !before || !after || before.href === after.href) return known;
  const [knownEnd, seenEnd] = [expiryOf(known), expiryOf(seen)];
  return knownEnd != null && seenEnd != null && seenEnd < knownEnd ? known : seen;
}

/**
 * Keys of the playlists that one stream names. Where these have different
 * paths, the path alone counts: the parameters of the next answer may differ
 * in ways that are not known here, such as the route or a key of the network it
 * comes from. A parameter may still name the video of a playlist that stands
 * alone, or the quality of playlists that share a path.
 */
export function playlistKeys(urls: string[]): string[] {
  const named = urls.map(playlistNames);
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
