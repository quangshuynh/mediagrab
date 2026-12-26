import { classifyScheme } from '../security/url';
import { cleanText, hashString } from '../util/text';
import { isAdHost } from './ads';
import type { CandidateVariant, MediaCandidate } from './candidate';
import { canonicalKey, playlistKey } from './canonical';
import {
  extensionForMime,
  extensionFromUrl,
  extensionOfFilename,
  filenameFromContentDisposition,
  isGenericMime,
  isOpaqueExtension,
  lookupExtension,
  lookupMime,
  normalizeMime,
  type FormatCategory,
} from './formats';
import {
  officialPlatform,
  providerFromEmbedUrl,
  providerFromMediaUrl,
  providerFromPageUrl,
  providerThumbnail,
  type ProviderId,
  type ProviderInfo,
} from './providers';
import {
  LOADED_SOURCES,
  type Capability,
  type DetectionMethod,
  type DomSource,
  type MediaCategory,
  type PlayerDetails,
  type QualityVariant,
  type RejectionReason,
  type StreamInfo,
  type StreamProtocol,
  type SubtitleInfo,
  type UnsupportedInfo,
} from './types';

export interface ClassifiedMedia {
  kind: 'media';
  key: string;
  url: string;
  method: DetectionMethod;
  domSource: DomSource | null;
  category: MediaCategory;
  mime: string | null;
  container: string | null;
  codecs: string | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  size: number | null;
  capability: Capability;
  unsupported: UnsupportedInfo | null;
  thumbnailUrl: string | null;
  title: string | null;
  filename: string;
  variants: QualityVariant[];
  likelyAd: boolean;
  thumbnailOf: string | null;
  subtitle: SubtitleInfo | null;
  stream: StreamInfo | null;
  live: boolean | null;
  frameUrl: string | null;
  /** 3 = response header, 2 = type attribute, 1 = file extension, 0 = element kind. */
  confidence: number;
  provider: ProviderId | null;
  player: PlayerDetails | null;
  /** The media element this came from, within its document. */
  elementKey: string | null;
  /** What that element plays (see `MediaRecord.playback`). */
  playback: string | null;
  notFor: string[];
  documentId: string | null;
  requestedAt: number | null;
  requestedAgainAt: number | null;
  preview: boolean | null;
  inherited: boolean | null;
  /** Audio or video that a script of the page fetched, not a media element or a link. */
  scripted: boolean;
}

export type ClassificationResult =
  ClassifiedMedia | { kind: 'segment'; url: string } | { kind: 'ignore'; reason: RejectionReason };

export interface ClassifyOptions {
  /** Longest data: URL (in characters) that is offered for download. */
  maxDataUrlLength?: number;
  /**
   * Address of the document the observation came from (the frame, or the top
   * page), or only its origin when no more is known. A player on a provider's own
   * page (a YouTube watch page) belongs to that provider.
   */
  documentUrl?: string | null;
  /** Title of that document: on a provider's page for one video, the video's title. */
  documentTitle?: string | null;
}

const DEFAULT_MAX_DATA_URL_LENGTH = 2_000_000;
const RANGE_QUERY = /[?&](range|bytes|byterange)=/i;
/**
 * Initialisation segments of fragmented MP4 streams ("init.mp4", "init_0.mp4",
 * "video-init.m4a", "init-stream1.mp4"): a header that players, and browsers
 * that play a stream themselves, fetch before the stream's fragments.
 */
const INIT_SEGMENT_NAME =
  /(?:^|[-_.])init(?:ialization)?(?:[-_.]?(?:stream)?\d+)?\.(?:mp4|m4v|m4a|cmfv|cmfa)$/i;
/**
 * The pieces of a DASH stream as FFmpeg names them, some with the name of the
 * film behind it: "init-stream0.webm", "chunk-0-00001.film.mp4".
 */
const FFMPEG_SEGMENT_NAME =
  /^(?:init-(?:stream)?\d+|chunk-(?:stream)?\d+-\d{5,})\.(?:.+\.)?(?:mp4|webm)$/i;

function isSegmentName(url: string): boolean {
  try {
    const path = new URL(url).pathname;
    const name = path.slice(path.lastIndexOf('/') + 1);
    return INIT_SEGMENT_NAME.test(name) || FFMPEG_SEGMENT_NAME.test(name);
  } catch {
    return false;
  }
}

export const UNSUPPORTED_MESSAGES: Record<UnsupportedInfo['code'], string> = {
  'blob-url':
    'The page plays this through Media Source Extensions (a blob: URL), which streams the data in pieces. It cannot be saved directly. If MediaGrab found an HLS or DASH stream on this page, download that instead.',
  'data-url-too-large':
    'This media is embedded in the page as a very large data: URL, which MediaGrab does not save.',
  encrypted:
    'This stream is encrypted or DRM-protected. MediaGrab does not download protected media.',
  'live-stream': 'This is a live stream. Live recording is not supported in this version.',
  'segmented-playback':
    'The player loads this media in fragments without a recognisable HLS or DASH manifest, so it cannot be reassembled.',
  'unsupported-stream-format':
    'This streaming format (Adobe HDS or Microsoft Smooth Streaming) is not supported.',
  'unsupported-manifest': 'The stream manifest uses features MediaGrab does not support.',
  'empty-stream': 'The stream manifest does not list any downloadable media.',
  'official-download':
    "This platform does not make its videos available as files to other apps. If the video is yours, download it with the platform's own tools.",
  'embedded-player':
    'This video plays in a player embedded from another site. MediaGrab can save it only if that player loads an unencrypted file or stream that MediaGrab is allowed to see.',
  'player-not-started': 'The player has not loaded any media yet. Start playback, then scan again.',
};

/** Media hosts whose files are available only through the platform's own tools. */
const OFFICIAL_ONLY_MEDIA_HOSTS = /(^|\.)googlevideo\.com$/i;

function isOfficialOnlyMedia(url: string): boolean {
  try {
    return OFFICIAL_ONLY_MEDIA_HOSTS.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** The document an element is in. */
type Place = Pick<MediaCandidate, 'frameUrl' | 'documentId'>;

/**
 * Identity of a player record. Element players are keyed by their element, so
 * a player that replaces its Media Source address (on seeking or quality
 * changes) stays one record; embedded players by their address. Several frames
 * may have one address and play different videos: their documents tell them apart.
 */
export function playerKey({ frameUrl, documentId }: Place, elementKey: string): string {
  const frame = frameUrl ? (documentId ?? canonicalKey(frameUrl)) : 'top';
  return `player:${frame}#${elementKey}`;
}

/** Identity of one thing that a media element plays. */
export function playbackKey(place: Place, elementKey: string, play: number): string {
  return `${playerKey(place, elementKey)}-${play}`;
}

/** Identity of the player that a page embeds from this address. */
export function embedKey(url: string): string {
  return `player:embed:${canonicalKey(url)}`;
}

export function unsupported(code: UnsupportedInfo['code']): UnsupportedInfo {
  return { code, message: UNSUPPORTED_MESSAGES[code] };
}

const ELEMENT_CATEGORY: Partial<Record<DomSource, MediaCategory>> = {
  video: 'video',
  audio: 'audio',
  source: 'video',
  img: 'image',
  picture: 'image',
  lazy: 'image',
  track: 'subtitle',
};

/**
 * Deterministically classifies an untrusted media observation. The pipeline
 * is: scheme check -> evidence collection (Content-Type, type attribute,
 * extension, element kind) -> category -> segment detection -> capability.
 */
export function classifyCandidate(
  candidate: MediaCandidate,
  options: ClassifyOptions = {},
): ClassificationResult {
  const scheme = classifyScheme(candidate.url);
  if (scheme === 'rejected') return { kind: 'ignore', reason: 'scheme' };
  if (candidate.player) {
    return classifyPlayer(candidate, options.documentUrl ?? null, options.documentTitle ?? null);
  }
  if (scheme === 'blob') return classifyBlob(candidate);
  if (scheme === 'data-media') {
    return classifyDataUrl(candidate, options.maxDataUrlLength ?? DEFAULT_MAX_DATA_URL_LENGTH);
  }
  const { documentUrl, documentTitle } = options;
  return documentUrl && officialPlatform(documentUrl)
    ? classifyOfficial(candidate, documentUrl, documentTitle ?? null)
    : classifyHttp(candidate);
}

/**
 * What a page or player of a platform loads that offers downloads only through
 * its own tools. No video, sound or stream of it is offered: the player is
 * listed instead, and says so. Pictures, subtitles and links are as elsewhere.
 */
function classifyOfficial(
  candidate: MediaCandidate,
  documentUrl: string,
  documentTitle: string | null,
): ClassificationResult {
  const { domSource, elementKey } = candidate;
  if (elementKey && domSource && LOADED_SOURCES.has(domSource)) {
    const audio = domSource === 'audio';
    const player = { started: true, encrypted: false, mediaSource: false, audio };
    const shown = { ...candidate, url: documentUrl, variants: [], player };
    return classifyPlayer(shown, documentUrl, documentTitle);
  }
  const found = classifyHttp(candidate);
  const listed =
    found.kind !== 'media' ||
    domSource === 'link' ||
    found.category === 'image' ||
    found.category === 'subtitle';
  return listed ? found : { kind: 'ignore', reason: 'official-platform' };
}

function classifyBlob(candidate: MediaCandidate): ClassificationResult {
  const elementCategory = candidate.domSource ? ELEMENT_CATEGORY[candidate.domSource] : undefined;
  if (elementCategory !== 'video' && elementCategory !== 'audio') {
    return { kind: 'ignore', reason: 'blob' };
  }
  return {
    ...baseResult(candidate, candidate.url),
    category: elementCategory,
    capability: 'none',
    unsupported: unsupported('blob-url'),
    filename: elementCategory,
    title:
      cleanText(candidate.title, 200) ??
      (elementCategory === 'audio' ? 'Streaming audio' : 'Streaming video'),
    confidence: 0,
  };
}

/**
 * The title of a provider's page for one video (a YouTube watch or Shorts
 * page, a Vimeo video page) is the video's title, followed by the provider's
 * name ("Me at the zoo - YouTube") and sometimes preceded by a count of
 * unread notifications ("(3) ").
 */
function providerPageTitle(documentTitle: string | null, provider: ProviderInfo): string | null {
  if (!documentTitle || !provider.videoId) return null;
  const name = provider.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // "Title - YouTube", "Title | Loom", "Title on Vimeo" (hyphen, en or em dash, bar, dot, colon).
  const suffix = new RegExp(`\\s*(?:[-\\u2013\\u2014|\\u00b7:]|\\bon)\\s*${name}\\s*$`, 'i');
  const title = cleanText(documentTitle.replace(/^\(\d+\+?\)\s*/, '').replace(suffix, ''), 200);
  return title && title.toLowerCase() !== provider.name.toLowerCase() ? title : null;
}

function classifyPlayer(
  candidate: MediaCandidate,
  documentUrl: string | null,
  documentTitle: string | null,
): ClassificationResult {
  const player = candidate.player;
  if (!player) return { kind: 'ignore', reason: 'not-a-player' };
  const embed = candidate.domSource === 'iframe';
  if (embed && classifyScheme(candidate.url) !== 'http')
    return { kind: 'ignore', reason: 'scheme' };
  if (!embed && !candidate.elementKey) return { kind: 'ignore', reason: 'player-without-element' };
  const provider: ProviderInfo | null = embed
    ? providerFromEmbedUrl(candidate.url)
    : documentUrl
      ? providerFromPageUrl(documentUrl)
      : null;
  const category: MediaCategory = player.audio ? 'audio' : 'video';
  let reason: UnsupportedInfo['code'];
  if (player.encrypted) reason = 'encrypted';
  else if (provider?.policy === 'official') reason = 'official-download';
  else if (embed) reason = 'embedded-player';
  else if (player.mediaSource) reason = 'blob-url';
  else reason = 'player-not-started';
  // A page about one video stays that while an advertisement runs in its player, whose size and
  // length say nothing about the video.
  const isCovered = !embed && provider?.videoId != null && candidate.adHint;
  const base = baseResult(
    isCovered
      ? { ...candidate, adHint: false, width: null, height: null, duration: null }
      : candidate,
    candidate.url,
  );
  const pageTitle = !embed && provider ? providerPageTitle(documentTitle, provider) : null;
  const fallbackTitle = provider
    ? `${provider.name} ${category}`
    : player.mediaSource
      ? category === 'audio'
        ? 'Streaming audio'
        : 'Streaming video'
      : category === 'audio'
        ? 'Audio player'
        : 'Video player';
  return {
    ...base,
    key: embed ? embedKey(candidate.url) : playerKey(candidate, candidate.elementKey ?? ''),
    category,
    capability: 'none',
    unsupported: unsupported(reason),
    title: base.title ?? pageTitle ?? fallbackTitle,
    filename: category,
    thumbnailUrl: base.thumbnailUrl ?? (provider ? providerThumbnail(provider) : null),
    provider: provider?.id ?? null,
    player: {
      kind: embed ? 'embed' : 'element',
      watchUrl: provider?.watchUrl ?? null,
      videoId: provider?.videoId ?? null,
      started: embed ? null : player.started,
      encrypted: player.encrypted,
      mediaSource: player.mediaSource,
      titleFromPage: base.title != null || pageTitle != null,
    },
    confidence: 0,
  };
}

function classifyDataUrl(candidate: MediaCandidate, maxLength: number): ClassificationResult {
  const { mime } = normalizeMime(/^data:([^;,]*)/i.exec(candidate.url)?.[1] ?? null);
  const info = mime ? lookupMime(mime) : null;
  if (!mime || !info || info.category === 'segment' || info.category === 'stream') {
    return { kind: 'ignore', reason: 'data-mime' };
  }
  const extension = info.extension;
  const tooLarge = candidate.url.length > maxLength;
  return {
    ...baseResult(candidate, candidate.url),
    // What cannot be saved need not be kept: all of the file is in its address.
    ...(tooLarge ? { url: `data:${mime},` } : {}),
    category: info.category,
    mime,
    container: extension,
    capability: tooLarge ? 'none' : 'direct',
    unsupported: tooLarge ? unsupported('data-url-too-large') : null,
    filename: extension ? `${info.category}.${extension}` : info.category,
    confidence: 2,
  };
}

function classifyHttp(candidate: MediaCandidate): ClassificationResult {
  if (isOfficialOnlyMedia(candidate.url)) {
    // YouTube's media servers: never offered. The page's player explains the
    // official download options instead.
    return { kind: 'ignore', reason: 'official-platform' };
  }
  const best = pickPrimaryVariant(candidate);
  const url = best?.url ?? candidate.url;
  const dispositionName = filenameFromContentDisposition(candidate.contentDisposition);
  const extension =
    (dispositionName ? extensionOfFilename(dispositionName) : null) ?? extensionFromUrl(url);
  const extensionInfo = extension ? lookupExtension(extension) : null;
  const { mime: hintedMime, codecs } = normalizeMime(candidate.mimeHint);
  const specificMime = hintedMime && !isGenericMime(hintedMime) ? hintedMime : null;
  const mimeInfo = specificMime ? lookupMime(specificMime) : null;

  if (specificMime && !mimeInfo) {
    // A specific non-media type (HTML error page, JSON, script...) is not media.
    return { kind: 'ignore', reason: 'not-media' };
  }

  let category: FormatCategory;
  let protocol: StreamProtocol | null;
  let mime: string | null;
  let container: string | null;
  let confidence: number;
  let supportedFormat = true;

  if (mimeInfo && specificMime) {
    category = mimeInfo.category;
    protocol = mimeInfo.protocol;
    mime = specificMime;
    container = mimeInfo.extension ?? extension;
    confidence = candidate.mimeFromHeader ? 3 : 2;
    if (category === 'segment' && extensionInfo?.category === 'video') {
      // .m2ts / .mts recordings share the MPEG-TS MIME type with HLS segments.
      category = 'video';
      container = extension;
    }
    // Fragments are often served with the type of a whole file.
    if (extensionInfo?.category === 'segment' && !extensionInfo.needsMimeConfirmation) {
      category = 'segment';
    }
    if (category === 'stream' && !protocol) supportedFormat = false;
  } else if (extensionInfo && extension) {
    if (extensionInfo.needsMimeConfirmation)
      return { kind: 'ignore', reason: 'ambiguous-extension' };
    category = extensionInfo.category;
    protocol = extensionInfo.protocol;
    mime = extensionInfo.mime;
    container = extension;
    confidence = 1;
    supportedFormat = extensionInfo.supported;
  } else {
    const elementCategory = candidate.domSource ? ELEMENT_CATEGORY[candidate.domSource] : undefined;
    if (!elementCategory) return { kind: 'ignore', reason: 'unknown-format' };
    category = elementCategory;
    protocol = null;
    mime = null;
    container = null;
    confidence = 0;
  }

  if (category === 'segment') return { kind: 'segment', url };

  if (candidate.domSource === 'audio' && category === 'video' && confidence < 3) {
    category = 'audio';
    mime = mime?.replace(/^video\//, 'audio/') ?? null;
  }
  if (candidate.domSource === 'track' && category !== 'subtitle' && confidence < 3) {
    category = 'subtitle';
  }

  // Streaming players fetch fragments from script; media elements load whole files.
  const isRequest = candidate.method === 'network' || candidate.method === 'resource-timing';
  const scriptFetched =
    isRequest &&
    candidate.requestType != null &&
    candidate.requestType !== 'media' &&
    candidate.requestType !== 'object';
  if (
    (category === 'video' || category === 'audio') &&
    ((scriptFetched && (candidate.partialResponse || RANGE_QUERY.test(url))) ||
      (isRequest && isSegmentName(url)))
  ) {
    return { kind: 'segment', url };
  }
  // Pages show whole pictures. A script that asks for a piece of one measures the
  // connection, as Wistia's player does. TIFF files, which browsers do not show, are
  // the exception: scripts read them in pieces for what they hold.
  if (
    category === 'image' &&
    mime !== 'image/tiff' &&
    candidate.partialResponse &&
    candidate.requestType === 'xmlhttprequest'
  ) {
    return { kind: 'ignore', reason: 'piece-of-image' };
  }

  const live = candidate.duration === Infinity ? true : null;
  const base = baseResult(candidate, url);
  const filename = deriveFilename(dispositionName, url, category, mime);
  const variants = buildVariants(candidate.variants);

  let capability: Capability = 'direct';
  let unsupportedInfo: UnsupportedInfo | null = null;
  let stream: StreamInfo | null = null;
  if (category === 'stream') {
    if (supportedFormat && protocol) {
      capability = 'stream';
      stream = { protocol, state: 'pending', error: null, analysis: null, observedSegments: 0 };
    } else {
      capability = 'none';
      unsupportedInfo = unsupported('unsupported-stream-format');
    }
  }

  return {
    ...base,
    key: category === 'stream' ? playlistKey(url) : base.key,
    category,
    mime,
    container,
    codecs,
    width: category === 'audio' ? null : (best?.width ?? base.width),
    height: category === 'audio' || best ? null : base.height,
    // The size of a playlist says nothing about the media that it lists.
    size: category === 'stream' ? null : base.size,
    capability,
    unsupported: unsupportedInfo,
    filename,
    variants,
    stream,
    live,
    confidence,
    scripted: scriptFetched && (category === 'video' || category === 'audio'),
  };
}

function baseResult(candidate: MediaCandidate, url: string): ClassifiedMedia {
  const duration =
    candidate.duration != null && Number.isFinite(candidate.duration) && candidate.duration > 0
      ? candidate.duration
      : null;
  return {
    kind: 'media',
    key: canonicalKey(url),
    url,
    method: candidate.method,
    domSource: candidate.domSource,
    category: 'video',
    mime: null,
    container: null,
    codecs: null,
    width: positiveOrNull(candidate.width),
    height: positiveOrNull(candidate.height),
    duration,
    size: positiveOrNull(candidate.size),
    capability: 'direct',
    unsupported: null,
    thumbnailUrl: safeMediaUrl(candidate.thumbnailUrl),
    title: cleanText(candidate.title, 200),
    filename: 'media',
    variants: [],
    likelyAd: candidate.adHint || isAdHost(url) || isAdHost(candidate.frameUrl),
    // Pages also link a picture to itself, with other tracking parameters in the address.
    thumbnailOf:
      candidate.thumbnailOf &&
      classifyScheme(candidate.thumbnailOf) === 'http' &&
      canonicalKey(candidate.thumbnailOf) !== canonicalKey(url)
        ? candidate.thumbnailOf
        : null,
    subtitle: candidate.track
      ? {
          kind: cleanText(candidate.track.kind, 40),
          language: cleanText(candidate.track.language, 40),
          label: cleanText(candidate.track.label, 120),
        }
      : null,
    stream: null,
    live: null,
    frameUrl: candidate.frameUrl,
    confidence: 0,
    provider: providerFromMediaUrl(url),
    player: null,
    elementKey: candidate.elementKey,
    playback:
      candidate.elementKey && candidate.play != null
        ? playbackKey(candidate, candidate.elementKey, candidate.play)
        : null,
    notFor: candidate.notFor.map(({ element, play }) => playbackKey(candidate, element, play)),
    documentId: candidate.documentId,
    requestedAt: candidate.requestedAt,
    requestedAgainAt: candidate.requestedAgainAt,
    preview: candidate.preview,
    inherited: candidate.inherited,
    scripted: false,
  };
}

function positiveOrNull(value: number | null): number | null {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

function safeMediaUrl(url: string | null): string | null {
  if (!url) return null;
  const scheme = classifyScheme(url);
  return scheme === 'http' || scheme === 'data-media' ? url : null;
}

/** A part of an address in plain characters. Malformed escapes leave it as it is. */
function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function deriveFilename(
  dispositionName: string | null,
  url: string,
  category: MediaCategory,
  mime: string | null,
): string {
  let name = cleanText(dispositionName, 180);
  if (!name) {
    try {
      const segments = (new URL(url).pathname.split(';')[0] ?? '').split('/').map(decodeSegment);
      // An encoded path ("videos%2Flesson.mp4") names folders before the file.
      const file = segments.at(-1)?.split(/[\\/]/).findLast(Boolean) ?? '';
      // "lesson.ism/.m3u8" names only the folder.
      const nameless = /^\.[^.]+$/.test(file);
      name = cleanText(nameless ? `${segments.at(-2) || category}${file}` : file, 180);
    } catch {
      name = null;
    }
  }
  if (!name) name = category;
  const ownExtension = extensionOfFilename(name);
  const ownInfo = ownExtension ? lookupExtension(ownExtension) : null;
  const mimeExtension = mime ? extensionForMime(mime) : null;
  if (
    (!ownInfo || ownInfo.needsMimeConfirmation) &&
    mimeExtension &&
    mimeExtension !== ownExtension
  ) {
    // "4f2a9c.bin" or "stream.php" become "4f2a9c.mp4" / "stream.mp3"; other dots
    // ("Lesson 1.2") are part of the name and are kept.
    const stem = isOpaqueExtension(ownExtension) ? name.slice(0, name.lastIndexOf('.')) : name;
    return `${stem || category}.${mimeExtension}`;
  }
  return name;
}

function pickPrimaryVariant(candidate: MediaCandidate): CandidateVariant | null {
  const usable = candidate.variants.filter((variant) => classifyScheme(variant.url) === 'http');
  if (usable.length === 0) return null;
  const withWidth = usable.filter((variant) => variant.width != null);
  if (withWidth.length > 0) {
    return withWidth.reduce((best, variant) =>
      (variant.width ?? 0) > (best.width ?? 0) ? variant : best,
    );
  }
  const withDensity = usable.filter((variant) => variant.density != null);
  if (withDensity.length > 0) {
    const densest = withDensity.reduce((best, variant) =>
      (variant.density ?? 0) > (best.density ?? 0) ? variant : best,
    );
    return { ...densest, width: null };
  }
  return null;
}

function buildVariants(variants: CandidateVariant[]): QualityVariant[] {
  const seen = new Set<string>();
  const result: QualityVariant[] = [];
  for (const variant of variants) {
    const scheme = classifyScheme(variant.url);
    if ((scheme !== 'http' && scheme !== 'data-media') || seen.has(variant.url)) continue;
    seen.add(variant.url);
    const { mime } = normalizeMime(variant.mime);
    result.push({
      id: hashString(variant.url),
      url: variant.url,
      label:
        variant.width != null
          ? `${variant.width}w`
          : variant.density != null
            ? `${variant.density}x`
            : (mime?.split('/')[1]?.toUpperCase() ?? 'Original'),
      width: variant.width,
      height: null,
      bitrate: null,
      mime,
      codecs: null,
    });
  }
  return result.sort(
    (a, b) => (b.width ?? 0) - (a.width ?? 0) || densityOf(b.label) - densityOf(a.label),
  );
}

function densityOf(label: string): number {
  return label.endsWith('x') ? Number.parseFloat(label) || 0 : 0;
}
