import { hashString } from '../util/text';
import type { ClassifiedMedia } from './classify';
import { extensionOfFilename, lookupExtension } from './formats';
import type { MediaRecord, QualityVariant } from './types';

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
  };
}

/**
 * Merges a new observation into an existing record for the same canonical key.
 *
 * - Known values are never replaced by unknown ones.
 * - Format fields (category, MIME, capability) follow the strongest evidence.
 * - Measurements that change as media loads (dimensions, duration) take the
 *   latest known observation.
 * - User state (hidden) and stream analysis results are preserved.
 */
export function mergeRecord(
  existing: MediaRecord,
  incoming: ClassifiedMedia,
  now: number,
): MediaRecord {
  const stronger = incoming.confidence > existing.confidence;
  const analysisLocked = existing.stream != null && existing.stream.state !== 'pending';
  const takeFormat = stronger && !analysisLocked;
  const preferIncomingUrl = RANGE_QUERY.test(existing.url) && !RANGE_QUERY.test(incoming.url);

  return {
    ...existing,
    url: preferIncomingUrl ? incoming.url : existing.url,
    category: takeFormat ? incoming.category : existing.category,
    mime: takeFormat ? (incoming.mime ?? existing.mime) : (existing.mime ?? incoming.mime),
    container: takeFormat
      ? (incoming.container ?? existing.container)
      : (existing.container ?? incoming.container),
    codecs: incoming.codecs ?? existing.codecs,
    capability: takeFormat ? incoming.capability : existing.capability,
    unsupported: takeFormat ? incoming.unsupported : existing.unsupported,
    stream: existing.stream ?? incoming.stream,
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
    thumbnailUrl: existing.thumbnailUrl ?? incoming.thumbnailUrl,
    title: existing.title ?? incoming.title,
    variants: mergeVariants(existing.variants, incoming.variants),
    likelyAd: existing.likelyAd || incoming.likelyAd,
    thumbnailOf: existing.thumbnailOf ?? incoming.thumbnailOf,
    subtitle: existing.subtitle ?? incoming.subtitle,
    live: incoming.live ?? existing.live,
    frameUrl: existing.frameUrl ?? incoming.frameUrl,
    confidence: Math.max(existing.confidence, incoming.confidence),
    provider: existing.provider ?? incoming.provider,
    // A player's state (started, Media Source, protection) follows the latest report.
    player: incoming.player ?? existing.player,
    scripted: existing.scripted === true && incoming.scripted,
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
