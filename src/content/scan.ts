import { canonicalKey, identifiersIn } from '../core/media/canonical';
import {
  extensionFromUrl,
  lookupExtension,
  lookupMime,
  normalizeMime,
} from '../core/media/formats';
import { providerFromEmbedUrl } from '../core/media/providers';
import type { RawItem } from '../core/messages';
import { MAX_DATA_URL_LENGTH, MAX_PIXEL_SIZE, MAX_URL_LENGTH } from '../core/limits';
import { classifyScheme, toAbsoluteUrl } from '../core/security/url';
import { cleanText } from '../core/util/text';
import { isLeftOver, PlaybackLog, type Content, type Playing } from './playback';

/**
 * DOM media scanning. Reads only publicly exposed media references
 * (media elements, images, tracks, links, embeds, player frames, Open Graph
 * tags) and never modifies the page. Every value is normalised so the
 * resulting report always satisfies the background's message schema.
 */

type Variant = RawItem['variants'][number];

const ELEMENT_SELECTOR = [
  'video',
  'audio',
  'iframe',
  'img',
  'track',
  'a[href]',
  'embed[src]',
  'object[data]',
  '[data-src]',
  '[data-srcset]',
  '[data-lazy-src]',
  '[data-original]',
].join(',');

const OPEN_GRAPH_MEDIA = [
  ['og:video:secure_url', 'og:video:type'],
  ['og:video:url', 'og:video:type'],
  ['og:video', 'og:video:type'],
  ['og:audio:secure_url', 'og:audio:type'],
  ['og:audio:url', 'og:audio:type'],
  ['og:audio', 'og:audio:type'],
] as const;

const MEDIA_TYPE =
  /^(video|audio|image)\/|^application\/(vnd\.apple\.mpegurl|x-mpegurl|dash\+xml)$/i;
const HAS_EXTENSION = /\.[a-z0-9]{2,5}(?:[?#;]|$)/i;
const AD_TOKEN =
  /^(ad|ads|adv|advert|adverts|advertisement|advertising|sponsor|sponsored|promoted|dfp|adsbygoogle|adslot|adunit|adbox|adcontainer|gpt-ad|google-ad|banner-ad)$|^(ad|ads)[-_]|[-_](ad|ads|advert)$/i;
/** Words of a page without advertisements, or of a player that may show some: this is none. */
const NOT_AN_AD = /^(?:ads?[-_](?:created|free|disabled|off)|(?:no|hide|without)[-_]ads?)$/i;
const AD_ATTRIBUTES = [
  'data-ad',
  'data-ad-slot',
  'data-ad-unit',
  'data-adunit',
  'data-ad-client',
  'data-google-query-id',
];
const PLACEHOLDER = /(placeholder|blank\.gif|spacer\.gif|pixel\.gif|transparent\.(gif|png)|1x1)/i;
/** Frame permissions that only video players ask for, alone or together. */
const PLAYER_FRAME_FEATURES = /\b(encrypted-media|picture-in-picture)\b/i;
const AUTOPLAY_FEATURE = /\bautoplay\b/i;
const FULLSCREEN_FEATURE = /\bfullscreen\b/i;
/** Smallest rendered size of a media element without controls that is listed as a player. */
const MIN_PLAYER_WIDTH = 160;
const MIN_PLAYER_HEIGHT = 90;

const elementKeys = new WeakMap<Element, string>();
let elementCounter = 0;

/** A stable id for a media element within this document (kept only in the detector's memory). */
export function elementKeyOf(element: Element): string {
  let key = elementKeys.get(element);
  if (!key) {
    key = `m${++elementCounter}`;
    elementKeys.set(element, key);
  }
  return key;
}

function resolve(value: string | null | undefined, base: string, allowBlob = false): string | null {
  if (!value) return null;
  const url = toAbsoluteUrl(value, base);
  if (!url) return null;
  const scheme = classifyScheme(url);
  if (scheme === 'http') return url.length <= MAX_URL_LENGTH ? url : null;
  if (scheme === 'data-media') return url.length <= MAX_DATA_URL_LENGTH ? url : null;
  if (scheme === 'blob' && allowBlob) return url.length <= MAX_URL_LENGTH ? url : null;
  return null;
}

function dimension(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value > 0
    ? Math.min(Math.round(value), 1_000_000)
    : null;
}

function mimeOf(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length <= 255 ? trimmed : null;
}

export function item(
  url: string,
  source: RawItem['source'],
  extra: Partial<RawItem> = {},
): RawItem {
  return {
    url,
    source,
    mime: null,
    width: null,
    height: null,
    duration: null,
    live: false,
    title: null,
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
    ...extra,
  };
}

/** Parses a srcset attribute following the HTML candidate-string rules. */
export function parseSrcset(srcset: string, base: string): Variant[] {
  const candidates: Variant[] = [];
  let index = 0;
  while (index < srcset.length && candidates.length < 32) {
    while (index < srcset.length && /[\s,]/.test(srcset[index] ?? '')) index++;
    if (index >= srcset.length) break;
    const start = index;
    while (index < srcset.length && !/\s/.test(srcset[index] ?? '')) index++;
    let urlPart = srcset.slice(start, index);
    let descriptors = '';
    if (urlPart.endsWith(',')) {
      urlPart = urlPart.replace(/,+$/, '');
    } else {
      const descriptorStart = index;
      let depth = 0;
      while (index < srcset.length) {
        const char = srcset[index];
        if (char === '(') depth++;
        else if (char === ')') depth = Math.max(0, depth - 1);
        else if (char === ',' && depth === 0) break;
        index++;
      }
      descriptors = srcset.slice(descriptorStart, index).trim();
      index++;
    }
    const url = resolve(urlPart, base);
    if (!url) continue;
    let width: number | null = null;
    let density: number | null = null;
    for (const descriptor of descriptors.split(/\s+/).filter(Boolean)) {
      const widthMatch = /^(\d+)w$/i.exec(descriptor);
      const densityMatch = /^(\d+(?:\.\d+)?)x$/i.exec(descriptor);
      if (widthMatch) width = dimension(Number(widthMatch[1]));
      else if (densityMatch) {
        const value = Number(densityMatch[1]);
        density = value > 0 && value <= 16 ? value : null;
      }
    }
    candidates.push({ url, width, density, mime: null });
  }
  return candidates;
}

/** Pages of a wiki; two of them only lead to the file itself. */
const WIKI_PAGE = /^\/wiki\/(?!Special:(?:Redirect|FilePath)\/)[^/:]+:/i;
/** "File:Bird.webm", but not "Interview: Part 1.mp4" or "lesson:intro.mp4": wikis use capitals. */
const WIKI_NAME = /^(?!\p{Ll})[\p{L}\p{M}_ ]+:(?![\s_\p{Ll}])/u;

/** Pages about a file whose address ends like the file's: in a wiki, on GitHub or GitLab. */
function isPageAboutFile(url: string): boolean {
  const { host, pathname, searchParams } = new URL(url);
  let path = pathname;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    // Malformed escapes: keep the path as it is.
  }
  if (WIKI_PAGE.test(path) || WIKI_NAME.test(path.slice(path.lastIndexOf('/') + 1))) return true;
  const shown = host === 'github.com' ? /^\/[^/]+\/[^/]+\/blob\// : /\/-\/blob\//;
  return shown.test(path) && !searchParams.has('raw');
}

function isMediaLink(url: string, type: string | null): boolean {
  if (type && MEDIA_TYPE.test(type.trim())) return true;
  if (isPageAboutFile(url)) return false;
  const extension = extensionFromUrl(url);
  const info = extension ? lookupExtension(extension) : null;
  return info != null && info.category !== 'segment' && !info.needsMimeConfirmation;
}

/** Remembers its answers. Use a new one for each look at a page: what surrounds an element changes. */
export class AdContainerCache {
  private readonly cache = new WeakMap<Element, boolean>();

  isInAdContainer(element: Element): boolean {
    let current: Element | null = element;
    const visited: Element[] = [];
    let result = false;
    for (let depth = 0; current && depth < 8; depth++) {
      const cached = this.cache.get(current);
      if (cached !== undefined) {
        result = cached;
        break;
      }
      visited.push(current);
      if (looksLikeAd(current)) {
        result = true;
        break;
      }
      current = current.parentElement;
    }
    for (const node of visited) this.cache.set(node, result);
    return result;
  }
}

function looksLikeAd(element: Element): boolean {
  const tokens = `${element.getAttribute('class') ?? ''} ${element.id}`
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.some((token) => AD_TOKEN.test(token) && !NOT_AN_AD.test(token))) return true;
  if (AD_ATTRIBUTES.some((name) => element.hasAttribute(name))) return true;
  const label = `${element.getAttribute('aria-label') ?? ''} ${element.getAttribute('aria-roledescription') ?? ''}`;
  return /\badvertisement\b/i.test(label);
}

const HOST_TITLE_ATTRIBUTES = ['title', 'aria-label', 'metadata-video-title', 'data-title'];

function titleOf(element: Element): string | null {
  const caption = element.closest('figure')?.querySelector('figcaption')?.textContent;
  const own = cleanText(
    element.getAttribute('title') ?? element.getAttribute('aria-label') ?? caption ?? null,
    300,
  );
  return own ?? hostTitle(element);
}

/**
 * Player components often keep their <video> in a shadow root and put the
 * title on the host element (`<course-player title="Lesson 1">`).
 */
function hostTitle(element: Element): string | null {
  let node: Node = element;
  for (let depth = 0; depth < 4; depth++) {
    const root = node.getRootNode() as Node & { host?: Element };
    const host = root.host;
    if (!host) return null;
    for (const name of HOST_TITLE_ATTRIBUTES) {
      const value = cleanText(host.getAttribute(name), 300);
      if (value) return value;
    }
    node = host;
  }
  return null;
}

export function isMediaElement(element: Element): element is HTMLMediaElement {
  return element.localName === 'video' || element.localName === 'audio';
}

/** Camera and call streams (MediaStream) are not media files. */
function showsCall(media: HTMLMediaElement): boolean {
  return typeof MediaStream === 'function' && media.srcObject instanceof MediaStream;
}

/** What a media element was given to play. */
interface Sources {
  /** What it has loaded, or chooses from. */
  used: string[];
  /** What the page names for it besides. */
  offered: string[];
  /** What the page says of a file. */
  factsOf: (url: string) => Partial<RawItem>;
  /** Whether it has loaded this one of them. */
  isLoaded: (url: string) => boolean;
}

/** Blobs and objects are filled by a script: they do not say what is played. */
const isScripted = (url: string) => /^(?:blob|object):/.test(url);

/**
 * What a media element plays, and what its page names for it besides. What it
 * is given comes before its `<source>` elements, which browsers ignore then:
 * these may still name the video before.
 */
function sourcesOf(element: Element, base: string): Sources {
  const media = element as HTMLMediaElement;
  const declared = new Map<string, Partial<RawItem>>();
  const addressesIn = (addressOf: (source: Element) => string | null) =>
    sourceElementsIn(element).flatMap((source) => {
      const url = addressOf(source);
      if (!url || declared.has(url)) return [];
      declared.set(url, {
        mime: mimeOf(source.getAttribute('type')),
        width: dimension(Number(source.getAttribute('data-width'))),
        height: dimension(Number(source.getAttribute('data-height'))),
      });
      return [url];
    });
  /** Pages that load a video only once it is in sight name its files here until then. */
  const laterIn = (one: Element) => {
    const url = resolve(laterAddress(one), base, true);
    // Other attributes than this one also hold names and numbers.
    const isAddress =
      one.hasAttribute('data-src') || (url && isMediaLink(url, one.getAttribute('type')));
    return isAddress ? url : null;
  };
  const own = laterIn(element);
  const named = addressesIn((source) => resolve(source.getAttribute('src'), base, true));
  const later = [...new Set([...(own ? [own] : []), ...addressesIn(laterIn)])];

  const given = media.srcObject
    ? sourceObjectKey(media.srcObject)
    : resolve(media.currentSrc || element.getAttribute('src'), base, true);
  const isLoaded = (url: string) =>
    given != null && (url === given || canonicalKey(url) === canonicalKey(given));
  const used =
    given == null
      ? named.length > 0
        ? named
        : later
      : ([named, later].find((urls) => urls.some(isLoaded)) ?? [given]);
  return {
    used,
    offered: [...named, ...later].filter(
      (url) => !used.includes(url) && !isLoaded(url) && !isScripted(url),
    ),
    factsOf: (url) => declared.get(url) ?? {},
    isLoaded,
  };
}

/** The address that a page keeps in an element for later. */
function laterAddress(element: Element): string | null {
  return (
    element.getAttribute('data-src') ??
    element.getAttribute('data-lazy-src') ??
    element.getAttribute('data-original')
  );
}

/** The `<source>` elements that belong to a media element or a picture. */
function sourceElementsIn(parent: Element): Element[] {
  return Array.from(parent.children).filter((child) => child.localName === 'source');
}

const sourceObjects = new WeakMap<object, string>();
let sourceObjectCounter = 0;

/** Stands for a source that has no address: a Media Source given to the element as an object. */
function sourceObjectKey(source: object): string {
  let key = sourceObjects.get(source);
  if (!key) {
    key = `object:${++sourceObjectCounter}`;
    sourceObjects.set(source, key);
  }
  return key;
}

/** How far around a media element its page may name the video. */
const NAMED_WITHIN = 8;
const MAX_ATTRIBUTE_LENGTH = 2000;

/** The element, what holds it, and the components around it, from the inside out. */
function surroundings(element: Element): Element[] {
  const found: Element[] = [];
  let current: Element | null = element;
  while (current && found.length < NAMED_WITHIN) {
    found.push(current);
    const root = current.getRootNode() as Node & { host?: Element };
    current = current.parentElement ?? root.host ?? null;
  }
  return found;
}

/** What a media element plays, and which identifiers its page puts around it. */
export function playingOf(element: HTMLMediaElement, base: string): Omit<Playing, 'at'> {
  if (showsCall(element)) {
    return { addresses: [], offered: [], mediaSource: false, identifiers: [], chosen: false };
  }
  const { used, offered, factsOf } = sourcesOf(element, base);
  const identifiers = surroundings(element).flatMap((around) =>
    Array.from(around.attributes).flatMap(({ value }) =>
      identifiersIn(value.slice(0, MAX_ATTRIBUTE_LENGTH)),
    ),
  );
  return {
    addresses: used,
    offered: offered.map((url) => ({ url, playlist: isPlaylist(url, factsOf(url).mime) })),
    mediaSource: used.length > 0 && used.every(isScripted),
    identifiers: [...new Set(identifiers)],
    chosen: element.hasAttribute('src') || (!element.paused && !element.autoplay),
  };
}

function isPlaylist(url: string, type: string | null | undefined): boolean {
  const { mime } = normalizeMime(type ?? null);
  const info = mime ? lookupMime(mime) : lookupExtension(extensionFromUrl(url) ?? '');
  return info?.category === 'stream';
}

/** Whether it has all of its video or sound. Streams rarely begin at zero to the millisecond. */
export function isLoaded({ buffered, duration }: HTMLMediaElement): boolean {
  if (!Number.isFinite(duration) || buffered.length !== 1) return false;
  return buffered.start(0) <= 1 && buffered.end(0) >= duration - 0.5;
}

/** Whether it plays as previews do: without sound and controls, over and over or on a link. */
function playsAsPreview(media: HTMLMediaElement): boolean {
  if (media.localName !== 'video' || !media.muted || media.controls) return false;
  return media.loop || media.closest('a[href]') != null;
}

function scanMediaElement(
  element: Element,
  base: string,
  ads: AdContainerCache,
  content: Content | null,
): RawItem[] {
  const kind = element.localName === 'audio' ? 'audio' : 'video';
  const media = element as HTMLMediaElement;
  if (showsCall(media)) return [];
  const { used, offered, factsOf, isLoaded } = sourcesOf(element, base);

  const rawDuration = typeof media.duration === 'number' ? media.duration : Number.NaN;
  const video = kind === 'video' ? (element as HTMLVideoElement) : null;
  const picture = { width: dimension(video?.videoWidth), height: dimension(video?.videoHeight) };
  const shared: Partial<RawItem> = {
    duration: Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : null,
    live: rawDuration === Infinity,
    title: titleOf(element),
    thumbnailUrl: video ? resolve(element.getAttribute('poster'), base) : null,
    ad: ads.isInAdContainer(element),
    element: elementKeyOf(element),
    preview: playsAsPreview(media),
  };
  const known =
    content ?? new PlaybackLog().noteElement('', { ...playingOf(media, base), at: null });
  if (isLeftOver(known)) return [];
  const { play, addresses, leftover } = known;
  shared.play = play;
  const others = offered.flatMap((url): RawItem[] => {
    const facts = factsOf(url);
    if (leftover.includes(url)) return [];
    if (!addresses.includes(url)) {
      // The page says nothing about it, not even whether it is the same video.
      if (!isMediaLink(url, facts.mime ?? null)) return [];
      return [item(url, 'lazy', { ...facts, ad: shared.ad ?? false })];
    }
    // The player says more about a stream for as long as it is known to show it. A file for other
    // browsers is tied to no player, so it has the title from here.
    const { element: player = null, ad = false } = shared;
    const title = isPlaylist(url, facts.mime) ? null : (shared.title ?? null);
    return [item(url, 'source', { ...facts, element: player, play, ad, title })];
  });

  const files = used.filter((url) => !isScripted(url));
  if (files.length > 0) {
    const formatOf = (url: string) =>
      factsOf(url).mime?.split(';')[0] ?? extensionFromUrl(url) ?? url;
    // Sources in different formats show the same picture. Several in one format are
    // qualities, and each has a size of its own.
    const isSamePicture =
      files.some(isLoaded) && new Set(files.map(formatOf)).size === files.length;
    const played = files.map((url) => {
      const facts = factsOf(url);
      const isKnown = picture.width != null && (isLoaded(url) || (isSamePicture && !facts.width));
      return item(url, kind, { ...shared, ...facts, ...(isKnown ? picture : {}) });
    });
    return [...played, ...others];
  }
  // No file address: a Media Source player, or one that has not loaded anything yet.
  const blobUrl = used.find((url) => url.startsWith('blob:')) ?? null;
  const mediaSource = used.length > 0;
  if (!mediaSource && !isVisiblePlayer(element, media)) return [];
  const documentUrl = resolve(element.ownerDocument.URL, base);
  const url = blobUrl ?? documentUrl;
  if (!url) return [];
  return [
    item(url, kind, {
      ...shared,
      ...picture,
      player: {
        started: !media.paused || media.currentTime > 0,
        encrypted: media.mediaKeys != null,
        mediaSource,
        audio: kind === 'audio',
      },
    }),
    ...others,
  ];
}

function isVisiblePlayer(element: Element, media: HTMLMediaElement): boolean {
  if (media.controls || element.hasAttribute('controls')) return true;
  if (element.localName === 'audio') return false;
  const rect = element.getBoundingClientRect();
  return rect.width >= MIN_PLAYER_WIDTH && rect.height >= MIN_PLAYER_HEIGHT;
}

/**
 * Embedded player frames: recognised providers (YouTube, Vimeo, Loom, Wistia...)
 * and other frames that ask for player-only features. The frame's content is
 * not read here: a detector runs inside it only where the user allowed access.
 */
function scanFrame(element: Element, base: string, ads: AdContainerCache): RawItem[] {
  const url = resolve(element.getAttribute('src') || element.getAttribute('data-src'), base);
  if (!url || classifyScheme(url) !== 'http') return [];
  const provider = providerFromEmbedUrl(url);
  if (!provider && !asksForPlayerFeatures(element)) return [];
  return [
    item(url, 'iframe', {
      title: provider?.videoId ? titleOf(element) : frameTitle(element),
      ad: ads.isInAdContainer(element),
      player: { started: null, encrypted: false, mediaSource: false, audio: false },
    }),
  ];
}

/**
 * What the page calls a player's frame. Where several frames have one address,
 * the page tells each what to play: whose title is whose is not known here.
 */
function frameTitle(frame: Element): string | null {
  const addressOf = (element: Element) =>
    (element.getAttribute('src') || element.getAttribute('data-src') || '').replace(/#.*$/, '');
  const title = titleOf(frame);
  const frames = [...(frame.getRootNode() as ParentNode).querySelectorAll('iframe')];
  const alike = frames.filter((other) => addressOf(other) === addressOf(frame));
  return alike.every((other) => titleOf(other) === title) ? title : null;
}

function asksForPlayerFeatures(element: Element): boolean {
  const allow = element.getAttribute('allow') ?? '';
  return (
    PLAYER_FRAME_FEATURES.test(allow) ||
    (AUTOPLAY_FEATURE.test(allow) && FULLSCREEN_FEATURE.test(allow))
  );
}

/** Origins of the frames among `elements` (diagnostics only: no paths or queries). */
export function frameOriginsOf(elements: Iterable<Element>, base: string): string[] {
  const origins = new Set<string>();
  for (const element of elements) {
    if (element.localName !== 'iframe') continue;
    const url = resolve(element.getAttribute('src'), base);
    if (!url || classifyScheme(url) !== 'http') continue;
    try {
      origins.add(new URL(url).origin);
    } catch {
      // Unparseable addresses are skipped.
    }
  }
  return [...origins];
}

function scanImage(element: Element, base: string, ads: AdContainerCache): RawItem[] {
  const image = element as HTMLImageElement;
  let url = resolve(image.currentSrc || element.getAttribute('src'), base);
  let source: RawItem['source'] = 'img';
  const picture = element.parentElement?.localName === 'picture' ? element.parentElement : null;
  const offers = [element, ...(picture ? sourceElementsIn(picture) : [])];
  const lazy =
    laterAddress(element) ??
    offers.flatMap((offer) => parseSrcset(offer.getAttribute('data-srcset') ?? '', base))[0]?.url;
  if (lazy && (!url || isPlaceholder(url))) {
    url = resolve(lazy, base);
    source = 'lazy';
  }
  if (!url) return [];
  // The size of a placeholder says nothing about the image that replaces it.
  const loaded = source === 'img' && image.complete;
  const width = loaded ? dimension(image.naturalWidth) : null;
  const height = loaded ? dimension(image.naturalHeight) : null;
  // Most tracking pixels say what they are. The others are known by their size once
  // they have loaded, which may be after they were reported: it is always sent.
  if (source === 'img' && width == null && isDeclaredPixel(element)) return [];

  // Until a lazy image is loaded, a srcset can only name the placeholder as well.
  const attributes = ['srcset', 'data-srcset'];
  if (source === 'lazy') attributes.reverse();
  const variants = offers.flatMap((offer) => {
    const named = attributes.map((name) => offer.getAttribute(name)).find((value) => value != null);
    const mime = mimeOf(offer.getAttribute('type'));
    return parseSrcset(named ?? '', base).map((candidate) => ({ ...candidate, mime }));
  });

  const link = element.closest('a[href]');
  const linkUrl = link ? resolve(link.getAttribute('href'), base) : null;
  const thumbnailOf =
    linkUrl && linkUrl !== url && isMediaLink(linkUrl, link?.getAttribute('type') ?? null)
      ? linkUrl
      : null;

  return [
    item(url, source, {
      width,
      height,
      title: cleanText(element.getAttribute('alt') || element.getAttribute('title'), 300),
      variants: variants.slice(0, 32),
      ad: ads.isInAdContainer(element),
      thumbnailOf,
    }),
  ];
}

/** Whether the page itself gives an image the size of a tracking pixel. */
function isDeclaredPixel(element: Element): boolean {
  return ['width', 'height'].every(
    (side) => Number.parseInt(element.getAttribute(side) ?? '', 10) <= MAX_PIXEL_SIZE,
  );
}

function isPlaceholder(url: string): boolean {
  return (
    ((url.startsWith('data:image/gif') || url.startsWith('data:image/svg+xml')) &&
      url.length < 2000) ||
    PLACEHOLDER.test(url)
  );
}

function scanTrack(element: Element, base: string, ads: AdContainerCache): RawItem[] {
  const url = resolve(element.getAttribute('src'), base);
  if (!url) return [];
  const label = cleanText(element.getAttribute('label'), 200);
  const parent = element.parentElement;
  return [
    item(url, 'track', {
      title: label,
      element: parent && isMediaElement(parent) ? elementKeyOf(parent) : null,
      track: {
        kind: cleanText(element.getAttribute('kind') ?? 'subtitles', 40),
        language: cleanText(element.getAttribute('srclang'), 40),
        label,
      },
      ad: ads.isInAdContainer(element),
    }),
  ];
}

/** Words of link texts that say what the link does or its format, not what the file is. */
const LINK_WORDS = new Set(
  (
    'a an as at the this to for here click tap press link download downloads save open view play ' +
    'watch listen show get direct free now file files original full large size version quality hd sd ' +
    'uhd fhd video videos audio sound image picture photo subtitles format in or and ' +
    'avc hevc av1 vp8 vp9 theora vorbis divx xvid cinepak cinepack mpeg mpeg1 mpeg2 mpeg4 vbr cbr'
  ).split(' '),
);
/** Sizes, bitrates, resolutions and codecs: "1 file", "12.5 MB", "64Kbps", "720p", "H.264". */
const LINK_FIGURES =
  /\d+ files?\b|\d+(?:[.,]\d+)?\s?[kmg](?:i?b(?:ps)?|bit\/s)?\b|\b\d{3,4}p\d*\b|\bh\.?26[456]\b/g;

/** What a link says, unless it could stand on any link ("Download MP4 (12 MB)", "here"). */
function linkTitle(value: string | null): string | null {
  const text = cleanText(value, 300);
  const words = (text ?? '')
    .toLowerCase()
    .replace(LINK_FIGURES, ' ')
    .match(/[\p{L}\p{M}\p{N}]+/gu);
  const says = words?.some((word) => !LINK_WORDS.has(word) && lookupExtension(word) == null);
  return says && text ? text.replace(/ download$/i, '') : null;
}

function scanLink(element: Element, base: string, ads: AdContainerCache): RawItem[] {
  const raw = element.getAttribute('href')?.trim();
  if (!raw || raw.startsWith('#')) return [];
  const type = element.getAttribute('type');
  if (!(type && MEDIA_TYPE.test(type.trim())) && !HAS_EXTENSION.test(raw)) return [];
  const url = resolve(raw, base);
  if (!url || !isMediaLink(url, type)) return [];
  const image = element.querySelector('img');
  const thumbnail = image ? resolve(image.currentSrc || image.getAttribute('src'), base) : null;
  return [
    item(url, 'link', {
      mime: mimeOf(type),
      title:
        cleanText(element.getAttribute('download'), 300) ??
        linkTitle(element.textContent) ??
        linkTitle(element.getAttribute('title')),
      thumbnailUrl: thumbnail,
      ad: ads.isInAdContainer(element),
    }),
  ];
}

function scanEmbed(element: Element, base: string, ads: AdContainerCache): RawItem[] {
  const url = resolve(element.getAttribute('src') ?? element.getAttribute('data'), base);
  const type = element.getAttribute('type');
  if (!url || !isMediaLink(url, type)) return [];
  return [item(url, 'embed', { mime: mimeOf(type), ad: ads.isInAdContainer(element) })];
}

function scanLazy(element: Element, base: string, ads: AdContainerCache): RawItem[] {
  // What the sources of a player or a picture offer is reported with it.
  const parent = element.localName === 'source' ? element.parentElement : null;
  if (parent && isMediaElement(parent)) return [];
  if (parent?.localName === 'picture' && parent.querySelector('img')) return [];
  const variants = parseSrcset(element.getAttribute('data-srcset') ?? '', base);
  const url = resolve(laterAddress(element), base) ?? variants[0]?.url ?? null;
  if (!url || !isMediaLink(url, null)) return [];
  return [item(url, 'lazy', { variants, ad: ads.isInAdContainer(element) })];
}

/**
 * Scans one element (not its descendants). `content` is what a media element
 * plays, as noted before; without it the element counts as new to the page.
 */
export function scanElement(
  element: Element,
  base: string,
  ads = new AdContainerCache(),
  content: Content | null = null,
): RawItem[] {
  switch (element.localName) {
    case 'video':
    case 'audio':
      return scanMediaElement(element, base, ads, content);
    case 'iframe':
      return scanFrame(element, base, ads);
    case 'img':
      return scanImage(element, base, ads);
    case 'track':
      return scanTrack(element, base, ads);
    case 'a':
      return scanLink(element, base, ads);
    case 'embed':
    case 'object':
      return scanEmbed(element, base, ads);
    default:
      return scanLazy(element, base, ads);
  }
}

// Node-type checks instead of instanceof: content scripts and tests can see
// nodes from another realm (frames, test DOM implementations).
function isElement(node: ParentNode): node is Element {
  return (node as Node).nodeType === 1;
}

function isDocument(node: ParentNode): node is Document {
  return (node as Node).nodeType === 9;
}

/** Elements under `root` (including `root` itself) that may reference media. */
export function mediaElementsIn(root: ParentNode): Element[] {
  const elements = Array.from(root.querySelectorAll(ELEMENT_SELECTOR));
  if (isElement(root) && root.matches(ELEMENT_SELECTOR)) elements.unshift(root);
  return elements;
}

/** Returns an element's shadow root, if MediaGrab may read it. */
export type ShadowRootGetter = (element: Element) => ShadowRoot | null;

export const openShadowRoot: ShadowRootGetter = (element) => element.shadowRoot;

interface ClosedShadowRootApi {
  openOrClosedShadowRoot?: (element: HTMLElement) => ShadowRoot | null | undefined;
}

/**
 * Shadow root access for content scripts: open roots, and closed roots through
 * the browser's content-script API (`chrome.dom.openOrClosedShadowRoot`).
 * Closed roots are looked up on custom elements only, where players use them,
 * to keep scans of very large pages cheap.
 */
export function contentShadowRootGetter(): ShadowRootGetter {
  const dom = (globalThis as { chrome?: { dom?: ClosedShadowRootApi } }).chrome?.dom;
  return (element) => {
    if (element.shadowRoot) return element.shadowRoot;
    if (!element.localName.includes('-')) return null;
    try {
      const firefoxRoot = (element as Element & { openOrClosedShadowRoot?: ShadowRoot | null })
        .openOrClosedShadowRoot;
      return firefoxRoot ?? dom?.openOrClosedShadowRoot?.(element as HTMLElement) ?? null;
    } catch {
      return null;
    }
  };
}

const MAX_SHADOW_ROOTS = 2000;

/** Shadow roots in and below `root` (nested ones included), up to a fixed bound. */
export function shadowRootsIn(
  root: ParentNode,
  getRoot: ShadowRootGetter,
  limit = MAX_SHADOW_ROOTS,
): ShadowRoot[] {
  const found = new Set<ShadowRoot>();
  const visit = (node: ParentNode) => {
    const elements = Array.from(node.querySelectorAll('*'));
    if (isElement(node)) elements.unshift(node);
    for (const element of elements) {
      if (found.size >= limit) return;
      const shadow = getRoot(element);
      if (shadow && !found.has(shadow)) {
        found.add(shadow);
        visit(shadow);
      }
    }
  };
  visit(root);
  return [...found];
}

/** Media elements under `root`, including those inside shadow roots, and the shadow roots searched. */
export function collectMediaElements(
  root: ParentNode,
  getRoot: ShadowRootGetter,
): { elements: Element[]; shadowRoots: ShadowRoot[] } {
  const shadowRoots = shadowRootsIn(root, getRoot);
  const elements = mediaElementsIn(root);
  for (const shadow of shadowRoots) elements.push(...mediaElementsIn(shadow));
  return { elements, shadowRoots };
}

/** The media that the head of a page names, each with the tag that does. */
export function scanOpenGraph(
  document: Document,
  base: string,
): Array<{ tag: Element; found: RawItem }> {
  const tagOf = (property: string) => document.querySelector(`meta[property="${property}"]`);
  const content = (property: string) => tagOf(property)?.getAttribute('content') ?? null;
  return OPEN_GRAPH_MEDIA.flatMap(([property, typeProperty]) => {
    const tag = tagOf(property);
    const url = resolve(content(property), base);
    if (!tag || !url) return [];
    const isVideo = property.startsWith('og:video');
    const found = item(url, 'meta', {
      mime: mimeOf(content(typeProperty)),
      width: isVideo ? dimension(Number(content('og:video:width'))) : null,
      height: isVideo ? dimension(Number(content('og:video:height'))) : null,
      title: cleanText(content('og:title'), 300),
      thumbnailUrl: isVideo ? resolve(content('og:image'), base) : null,
    });
    return [{ tag, found }];
  });
}

/** Whether media in the head of a page may be named by this node, or in it. */
export function mayNameMedia({ nodeName }: Node): boolean {
  return nodeName === 'META' || nodeName === 'HEAD';
}

/** Identity of a reported item: players by element (several may share the page address), media by URL. */
export function reportKey(entry: RawItem): string {
  return entry.player && entry.element ? `player:${entry.element}` : entry.url;
}

/** Full scan of a document or subtree, shadow roots included. Each URL is reported once. */
export function scanRoot(
  root: ParentNode,
  base: string,
  ads = new AdContainerCache(),
  getRoot: ShadowRootGetter = openShadowRoot,
): RawItem[] {
  const seen = new Set<string>();
  const items: RawItem[] = [];
  const add = (found: RawItem[]) => {
    for (const entry of found) {
      const id = reportKey(entry);
      if (seen.has(id)) continue;
      seen.add(id);
      items.push(entry);
    }
  };
  for (const element of collectMediaElements(root, getRoot).elements) {
    add(scanElement(element, base, ads));
  }
  if (isDocument(root)) add(scanOpenGraph(root, base).map(({ found }) => found));
  return items;
}
