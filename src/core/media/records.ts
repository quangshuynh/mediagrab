import { hashString } from '../util/text';
import { emptyCandidate } from './candidate';
import { freshestUrl } from './canonical';
import { classifyCandidate, unsupported, type ClassifiedMedia } from './classify';
import { extensionOfFilename, lookupExtension } from './formats';
import type { MediaRecord, PlayerDetails, QualityVariant, StreamInfo } from './types';

export interface PageContext {
  tabId: number;
  pageKey: string;
  pageUrl: string;
  pageTitle: string;
  now: number;
}

const RANGE_QUERY = /[?&](range|bytes|byterange)=/i;

export function recordId(tabId: number, key: string): string {
  return `${tabId}-${hashString(key)}`;
}

export function createRecord(classified: ClassifiedMedia, context: PageContext): MediaRecord {
  return {
    id: recordId(context.tabId, classified.key),
    key: classified.key,
    tabId: context.tabId,
    pageKey: context.pageKey,
    pageUrl: context.pageUrl,
    pageTitle: context.pageTitle,
    frameUrl: classified.frameUrl,
    url: classified.url,
    category: classified.category,
    mime: classified.mime,
    container: classified.container,
    codecs: classified.codecs,
    width: classified.width,
    height: classified.height,
    duration: classified.duration,
    size: classified.size,
    sizeIsEstimate: false,
    bitrate: null,
    methods: [classified.method],
    domSources: classified.domSource ? [classified.domSource] : [],
    detectedAt: context.now,
    lastSeenAt: context.now,
    capability: classified.capability,
    unsupported: classified.unsupported,
    thumbnailUrl: classified.thumbnailUrl,
    title: classified.title,
    filename: classified.filename,
    variants: classified.variants,
    likelyAd: classified.likelyAd,
    thumbnailOf: classified.thumbnailOf,
    subtitle: classified.subtitle,
    stream: classified.stream,
    live: classified.live,
    hidden: false,
    confidence: classified.confidence,
    provider: classified.provider,
    player: classified.player,
    scripted: classified.scripted,
    documentId: classified.documentId,
    requestedAt: classified.requestedAt,
    requestedAgainAt: classified.requestedAgainAt,
    playback: classified.playback,
    ...(classified.notFor.length > 0 ? { notFor: classified.notFor } : {}),
    preview: classified.preview ?? false,
    inherited: classified.inherited,
  };
}

/**
 * Merges a new observation into an existing record for the same canonical key.
 *
 * - Known values are never replaced by unknown ones.
 * - Format fields (category, MIME, capability) follow the strongest evidence.
 * - Measurements that change as media loads (dimensions, duration) take the
 *   latest known observation.
 * - A player starts, stops and goes on to the next video: its title, and the
 *   reason why it has no file of its own, follow the latest report.
 * - User state (hidden) and stream analysis results are preserved. Who hides a
 *   player hides the video that it shows, not the ones that follow.
 */
export function mergeRecord(
  record: MediaRecord,
  incoming: ClassifiedMedia,
  now: number,
): MediaRecord {
  // A player is known by its element: its address changes with what it plays.
  const isPlayer = incoming.player?.kind === 'element';
  const goesOn = isPlayer && incoming.playback != null && incoming.playback !== record.playback;
  const existing = goesOn ? withoutVideo(record, incoming, now) : record;
  const stronger = incoming.confidence > existing.confidence;
  const analysisLocked = existing.stream != null && existing.stream.state !== 'pending';
  const takeFormat = stronger && !analysisLocked;
  const preferIncomingUrl =
    isPlayer || (RANGE_QUERY.test(existing.url) && !RANGE_QUERY.test(incoming.url));
  const url = preferIncomingUrl ? incoming.url : freshestUrl(existing.url, incoming.url);
  const isNamed = takesTitle(existing, incoming.player);
  const title = isNamed ? (incoming.title ?? existing.title) : (existing.title ?? incoming.title);
  const { titleFromPage = false, titleFromFrame = false } = existing.player ?? {};
  const isRenamed = titleFromPage && !titleFromFrame && title !== existing.title;

  return {
    ...existing,
    url,
    category: takeFormat ? incoming.category : existing.category,
    mime: takeFormat ? (incoming.mime ?? existing.mime) : (existing.mime ?? incoming.mime),
    container: takeFormat
      ? (incoming.container ?? existing.container)
      : (existing.container ?? incoming.container),
    codecs: incoming.codecs ?? existing.codecs,
    capability: takeFormat ? incoming.capability : existing.capability,
    unsupported: takeFormat || isPlayer ? incoming.unsupported : existing.unsupported,
    stream: existing.stream ? withAddress(existing.stream, url !== existing.url) : incoming.stream,
    filename: stronger ? incoming.filename : existing.filename,
    width: incoming.width ?? existing.width,
    height: incoming.height ?? existing.height,
    duration: incoming.duration ?? existing.duration,
    size: incoming.size ?? existing.size,
    sizeIsEstimate: incoming.size != null ? false : existing.sizeIsEstimate,
    methods: union(existing.methods, [incoming.method]),
    domSources: incoming.domSource
      ? union(existing.domSources, [incoming.domSource])
      : existing.domSources,
    lastSeenAt: Math.max(existing.lastSeenAt, now),
    thumbnailUrl: isPlayer
      ? (incoming.thumbnailUrl ?? existing.thumbnailUrl)
      : (existing.thumbnailUrl ?? incoming.thumbnailUrl),
    title,
    variants: mergeVariants(existing.variants, incoming.variants),
    likelyAd: mergeAdMark(existing, incoming),
    thumbnailOf: existing.thumbnailOf ?? incoming.thumbnailOf,
    subtitle: existing.subtitle ?? incoming.subtitle,
    live: incoming.live ?? existing.live,
    frameUrl: existing.frameUrl ?? incoming.frameUrl,
    confidence: Math.max(existing.confidence, incoming.confidence),
    provider: existing.provider ?? incoming.provider,
    player: mergePlayer(existing.player, incoming.player, isNamed, isRenamed ? now : null),
    scripted: existing.scripted === true && incoming.scripted,
    documentId: existing.documentId ?? incoming.documentId,
    requestedAt: earlierOf(existing.requestedAt, incoming.requestedAt),
    ...mergeTies(existing, incoming),
    preview: incoming.preview ?? existing.preview,
    // Once it is seen as part of the current route, it stays that.
    inherited:
      existing.inherited == null
        ? incoming.inherited
        : existing.inherited && incoming.inherited !== false,
  };
}

/** The entry of a player that goes on to `next`: nothing of the video before is true of that. */
function withoutVideo(record: MediaRecord, next: ClassifiedMedia, now: number): MediaRecord {
  const { title, thumbnailUrl, width, height, duration, player } = next;
  return {
    ...record,
    title,
    thumbnailUrl,
    width,
    height,
    duration,
    player: player && { ...player, wentOnAt: now },
    hidden: false,
  };
}

/**
 * Players put a mark around their element while an advertisement plays, and take
 * it away afterwards: the latest look at an element counts.
 */
function mergeAdMark(existing: MediaRecord, incoming: ClassifiedMedia): boolean {
  if (incoming.method === 'dom' && incoming.elementKey) return incoming.likelyAd;
  return existing.likelyAd || incoming.likelyAd;
}

function earlierOf(a: number | null | undefined, b: number | null): number | null {
  return a == null || b == null ? (a ?? b) : Math.min(a, b);
}

/** When the page asked for it, or else when MediaGrab learned of it. */
export function askedAt(record: MediaRecord): number {
  return record.requestedAt ?? record.detectedAt;
}

/** Pages rarely show one file in more places than this. The first and the latest are kept. */
const MAX_PLACES = 8;

/** The media element that plays it. */
export function elementOf(playback: string): string {
  return playback.replace(/-\d+$/, '');
}

/** What a player shows now. */
export function contentOf(player: MediaRecord): string {
  return player.playback ?? player.url;
}

/** Names a page: its document, and which of the addresses that this document has had. */
export function pageKeyOf(document: string, route: number): string {
  return route > 0 ? `${document}#${route}` : document;
}

/** The document a record was found in. Its elements stay when only the address changes. */
export function documentOf({ tabId, pageKey }: MediaRecord): string {
  return `${tabId} ${pageKey.replace(/#\d+$/, '')}`;
}

/**
 * What it was loaded for. Several media elements may play the same file, and
 * one element may try the formats that the page names for its video one after
 * the other: files keep all of this, players and subtitles only what is latest
 * for each element. Who asked for a playlist is decided anew by its page
 * whenever another player begins: the latest word counts, also when the page
 * can no longer tell.
 */
function mergeTies(
  existing: MediaRecord,
  { playback, notFor, method, documentId, requestedAgainAt }: ClassifiedMedia,
): Pick<MediaRecord, 'playback' | 'playedAlso' | 'notFor' | 'requestedAgainAt'> {
  const isOwnPage = existing.documentId == null || existing.documentId === documentId;
  if (method === 'resource-timing' && isOwnPage && existing.domSources.length === 0) {
    return { playback, playedAlso: [], notFor, requestedAgainAt };
  }
  const ruledOut = notFor.length > 0 ? { notFor } : {};
  if (playback == null) return ruledOut;
  const isFile = !existing.player && existing.category !== 'subtitle';
  const isOther = (known: string) =>
    isFile ? known !== playback : elementOf(known) !== elementOf(playback);
  const others = [existing.playback, ...(existing.playedAlso ?? [])].filter(
    (known): known is string => known != null && isOther(known),
  );
  if (others.length > MAX_PLACES) others.splice(MAX_PLACES - 1, others.length - MAX_PLACES);
  return { playback, ...(others.length > 0 ? { playedAlso: others } : {}), ...ruledOut };
}

/** With a new address, a stream whose address had expired can be read again. */
function withAddress(stream: StreamInfo, renewed: boolean): StreamInfo {
  return renewed && stream.failure?.reason === 'expired'
    ? { ...stream, state: 'pending', error: null, failure: null }
    : stream;
}

/**
 * Whether a player is to be renamed: titles of the page replace general ones
 * and older ones, but not what a known video site calls the video in its frame.
 */
function takesTitle({ player, provider }: MediaRecord, incoming: PlayerDetails | null): boolean {
  if (!incoming?.titleFromPage) return false;
  return incoming.kind === 'element' || provider == null || player?.titleFromFrame !== true;
}

/**
 * A player's state (started, Media Source, protection) follows the latest
 * report, which may have named it, or given it another name at `renamedAt`.
 */
function mergePlayer(
  existing: PlayerDetails | null,
  incoming: PlayerDetails | null,
  isNamed: boolean,
  renamedAt: number | null,
): PlayerDetails | null {
  if (!existing || !incoming) return incoming ?? existing;
  const latest = renamedAt ?? existing.renamedAt;
  const known = {
    ...incoming,
    titleFromPage: existing.titleFromPage || incoming.titleFromPage,
    ...(existing.wentOnAt != null ? { wentOnAt: existing.wentOnAt } : {}),
    ...(latest != null ? { renamedAt: latest } : {}),
  };
  if (incoming.kind === 'element') return known;
  // The page around an embedded player does not know what the player's frame reported.
  return {
    ...known,
    started: incoming.started ?? existing.started,
    encrypted: incoming.encrypted || existing.encrypted,
    mediaSource: incoming.mediaSource || existing.mediaSource,
    ...(existing.titleFromFrame && !isNamed ? { titleFromFrame: true } : {}),
  };
}

/**
 * Joins the two records of an embedded player: the page around it knows its
 * address, the player's own frame what it plays. The title of a known video
 * site names the video; otherwise the page says best what the player is for.
 */
export function joinEmbed(embed: MediaRecord, inner: MediaRecord): MediaRecord {
  if (!embed.player || !inner.player) return embed;
  const outer = embed.player;
  const own = inner.player;
  const isOpen = !outer.titleFromPage || outer.titleFromFrame === true;
  const named = own.titleFromPage && (embed.provider != null || isOpen);
  const title = named ? inner.title : embed.title;
  const isRenamed = outer.titleFromFrame === true && title !== embed.title;
  const encrypted = outer.encrypted || own.encrypted;
  return {
    ...embed,
    title,
    width: inner.width ?? embed.width,
    height: inner.height ?? embed.height,
    duration: inner.duration ?? embed.duration,
    live: inner.live ?? embed.live,
    thumbnailUrl: embed.thumbnailUrl ?? inner.thumbnailUrl,
    methods: union(embed.methods, inner.methods),
    domSources: union(embed.domSources, inner.domSources),
    lastSeenAt: Math.max(embed.lastSeenAt, inner.lastSeenAt),
    // Its streams are requested by the frame.
    documentId: inner.documentId ?? embed.documentId,
    playback: inner.playback ?? embed.playback,
    preview: inner.preview,
    unsupported: encrypted ? unsupported('encrypted') : embed.unsupported,
    player: {
      ...outer,
      started: outer.started === true || own.started === true,
      encrypted,
      mediaSource: outer.mediaSource || own.mediaSource,
      titleFromPage: outer.titleFromPage || own.titleFromPage,
      ...(named ? { titleFromFrame: true } : {}),
      ...(isRenamed ? { renamedAt: inner.lastSeenAt } : {}),
    },
  };
}

/**
 * What the page around an embedded player still knows of it when the player's
 * frame has gone. The address of a known video site names the video, so that
 * its title stays. Any other frame may show something else the next time.
 */
export function withoutFrame(embed: MediaRecord, documentId: string | null): MediaRecord {
  const { player, provider, title, category, url } = embed;
  if (player?.kind !== 'embed') return embed;
  const isNamed = player.titleFromPage && (provider != null || !player.titleFromFrame);
  const known = classifyCandidate({
    ...emptyCandidate(url, 'dom'),
    domSource: 'iframe',
    title: isNamed ? title : null,
    player: { started: null, encrypted: false, mediaSource: false, audio: category === 'audio' },
  });
  if (known.kind !== 'media' || !known.player) return embed;
  const titleFromFrame = isNamed && player.titleFromFrame === true;
  return {
    ...embed,
    title: known.title,
    thumbnailUrl: known.thumbnailUrl,
    unsupported: known.unsupported,
    width: null,
    height: null,
    duration: null,
    live: null,
    playback: null,
    documentId,
    preview: false,
    player: { ...known.player, ...(titleFromFrame ? { titleFromFrame } : {}) },
  };
}

/**
 * Joins two records of one file: the address a page names, and the one a
 * server sent the request on to. The page's address stays, as the other one
 * is often valid only for a while; what the response said about the file is added.
 */
export function absorbRecord(requested: MediaRecord, final: MediaRecord): MediaRecord {
  let joined = requested;
  for (const method of final.methods) {
    joined = mergeRecord(
      joined,
      {
        ...final,
        kind: 'media',
        method,
        domSource: null,
        elementKey: null,
        playback: final.playback ?? joined.playback ?? null,
        notFor: final.notFor ?? joined.notFor ?? [],
        documentId: final.documentId ?? null,
        requestedAt: final.requestedAt ?? null,
        requestedAgainAt: final.requestedAgainAt ?? null,
        preview: final.preview ?? null,
        inherited: final.inherited ?? null,
        scripted: final.scripted ?? false,
      },
      final.lastSeenAt,
    );
  }
  const named = lookupExtension(extensionOfFilename(requested.filename) ?? '') != null;
  return {
    ...joined,
    url: requested.url,
    filename: named ? requested.filename : joined.filename,
  };
}

function union<T>(a: T[], b: T[]): T[] {
  const result = [...a];
  for (const item of b) if (!result.includes(item)) result.push(item);
  return result;
}

function mergeVariants(a: QualityVariant[], b: QualityVariant[]): QualityVariant[] {
  if (b.length === 0) return a;
  const byUrl = new Map(a.map((variant) => [variant.url, variant]));
  for (const variant of b) if (!byUrl.has(variant.url)) byUrl.set(variant.url, variant);
  return [...byUrl.values()].sort((x, y) => (y.width ?? 0) - (x.width ?? 0));
}
