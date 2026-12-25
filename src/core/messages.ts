import { emptyCandidate, type MediaCandidate } from './media/candidate';
import { DOM_SOURCES } from './media/types';
import { z } from './zod';

/**
 * Runtime message contracts. Everything that crosses a trust boundary is
 * validated here:
 *
 * - Detector messages come from content scripts, which run inside web pages.
 *   Their payloads are data only and are never allowed to trigger downloads,
 *   settings changes or other privileged actions.
 * - UI requests are accepted only from MediaGrab's own extension pages.
 */

import { MAX_DATA_URL_LENGTH, MAX_REPORT_ITEMS, MAX_URL_LENGTH } from './limits';

export { MAX_DATA_URL_LENGTH, MAX_REPORT_ITEMS, MAX_URL_LENGTH };

const urlString = z
  .string()
  .min(1)
  .refine(
    (value) => value.length <= (value.startsWith('data:') ? MAX_DATA_URL_LENGTH : MAX_URL_LENGTH),
  );
const text = (max: number) =>
  z
    .string()
    .transform((value) => value.slice(0, max))
    .nullable();
const dimension = z.number().finite().nonnegative().max(1_000_000).nullable();

/** Identifies a media element within its document. */
const elementKey = z.string().regex(/^[a-z0-9-]{1,40}$/);
/** Counts what that element has played: 1 for the first, 2 for the next. */
const playCount = z.number().int().positive().max(1_000_000);

export const RawItemSchema = z.object({
  url: urlString,
  source: z.enum([...DOM_SOURCES, 'resource']),
  mime: z.string().max(255).nullable(),
  width: dimension,
  height: dimension,
  duration: z.number().finite().nonnegative().nullable(),
  live: z.boolean(),
  title: text(500),
  thumbnailUrl: urlString.nullable(),
  track: z.object({ kind: text(40), language: text(40), label: text(200) }).nullable(),
  variants: z
    .array(
      z.object({
        url: urlString,
        width: dimension,
        density: z.number().finite().positive().max(16).nullable(),
        mime: z.string().max(255).nullable(),
      }),
    )
    .max(32),
  ad: z.boolean(),
  thumbnailOf: urlString.nullable(),
  element: elementKey.nullable().default(null),
  play: playCount.nullable().default(null),
  /** Playlists: what had all of its video by then, and so did not ask for this one. */
  notFor: z
    .array(z.object({ element: elementKey, play: playCount }))
    .max(100)
    .default([]),
  /**
   * Whether a media element plays without sound and controls, over and over or
   * on a link. Null for anything else.
   */
  preview: z.boolean().nullable().default(null),
  /** Was on the page before its current route began, and may be about to leave it. */
  inherited: z.boolean().default(false),
  /** Present when the item is a player (embedded frame or element without a visible file). */
  player: z
    .object({
      started: z.boolean().nullable(),
      encrypted: z.boolean(),
      mediaSource: z.boolean(),
      audio: z.boolean(),
    })
    .nullable()
    .default(null),
  /**
   * Resource timing entries: whether a media element or page script (fetch or
   * XMLHttpRequest) loaded the resource. Null when unknown.
   */
  initiator: z.enum(['media', 'script']).nullable().default(null),
  /** Resource timing entries: the response was partial content (HTTP 206). */
  partial: z.boolean().default(false),
  /** Playlists: when the page asked for it on this route (ms since the epoch). */
  at: z.number().finite().nonnegative().nullable().default(null),
  /** Playlists: when what was loaded with it last asked for it, if that was not the first time. */
  againAt: z.number().finite().nonnegative().nullable().default(null),
});
export type RawItem = z.infer<typeof RawItemSchema>;
export type RawItemInput = z.input<typeof RawItemSchema>;

export const PageMetaSchema = z.object({
  siteName: text(200),
  author: text(200),
  publisher: text(200),
  license: text(300),
  licenseUrl: urlString.nullable(),
});

const pageFields = {
  pageUrl: urlString,
  pageTitle: z.string().transform((value) => value.slice(0, 500)),
  frameUrl: urlString.nullable(),
  isTop: z.boolean(),
  /**
   * Origin of the top-level page, as the browser reports it to an embedded
   * frame (`location.ancestorOrigins`). Used for site rules when the tab's own
   * address is not visible to MediaGrab.
   */
  topOrigin: urlString.nullable().default(null),
};

const DetectorMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('detector/hello'),
    ...pageFields,
    navigation: z.boolean(),
    /** After such a change: when it began (ms since the epoch), with the click that led to it. */
    routeStartedAt: z.number().nonnegative().nullable().default(null),
    /** Injected on demand by the popup rather than by automatic registration. */
    manual: z.boolean().default(false),
    /** Null while the page is still loading (its metadata is not parsed yet) and in frames. */
    meta: PageMetaSchema.nullable(),
  }),
  z.object({
    type: z.literal('detector/report'),
    ...pageFields,
    items: z
      .array(RawItemSchema)
      .max(5000)
      .transform((items) => items.slice(0, MAX_REPORT_ITEMS)),
    /** What was reported before and is no longer on the page. */
    gone: z
      .array(RawItemSchema)
      .max(5000)
      .transform((items) => items.slice(0, MAX_REPORT_ITEMS))
      .default([]),
    /** Origins of the frames embedded in this document (diagnostics). */
    frameOrigins: z.array(z.string().max(300)).max(50).default([]),
    /** Scan cost measured by the detector, shown as diagnostics. */
    stats: z
      .object({
        scanMs: z.number().finite().nonnegative().max(600_000),
        elements: z.number().int().nonnegative().max(10_000_000),
        /** Shadow roots searched for media. */
        shadowRoots: z.number().int().nonnegative().max(10_000_000).default(0),
        /**
         * The browser's resource timing buffer was already full when the detector
         * started, so requests made earlier may be missing.
         */
        resourceBufferFull: z.boolean().default(false),
        /** The detector started after the page had finished loading (on demand). */
        startedLate: z.boolean().default(false),
      })
      .nullable()
      .default(null),
  }),
  /** The top document is no longer shown. */
  z.object({ type: z.literal('detector/left') }),
]);
export type DetectorMessage = z.infer<typeof DetectorMessageSchema>;
export type ScanStats = NonNullable<Extract<DetectorMessage, { type: 'detector/report' }>['stats']>;
export type DetectorMessageInput = z.input<typeof DetectorMessageSchema>;

export function parseDetectorMessage(value: unknown): DetectorMessage | null {
  const result = DetectorMessageSchema.safeParse(value);
  return result.success ? result.data : null;
}

/** An observation of the document `documentId`, which `frameUrl` names unless it is the top one. */
export function rawItemToCandidate(
  item: RawItem,
  frameUrl: string | null,
  documentId: string | null = null,
): MediaCandidate {
  return {
    ...emptyCandidate(item.url, item.source === 'resource' ? 'resource-timing' : 'dom'),
    domSource: item.source === 'resource' ? null : item.source,
    mimeHint: item.mime,
    width: item.width,
    height: item.height,
    duration: item.live ? Infinity : item.duration,
    title: item.title,
    thumbnailUrl: item.thumbnailUrl,
    frameUrl,
    track: item.track,
    variants: item.variants,
    adHint: item.ad,
    thumbnailOf: item.thumbnailOf,
    documentId,
    requestedAt: item.at,
    requestedAgainAt: item.againAt,
    elementKey: item.element,
    play: item.play,
    notFor: item.notFor,
    preview: item.preview,
    inherited: item.inherited,
    player: item.player,
    requestType: item.initiator === 'script' ? 'xmlhttprequest' : item.initiator,
    partialResponse: item.partial,
  };
}

const tabId = z.number().int().nonnegative();
const id = z.string().min(1).max(64);

const StreamSelectionSchema = z.object({
  videoId: id.nullable(),
  audioId: id.nullable(),
  subtitleId: id.nullable(),
});
export type StreamSelection = z.infer<typeof StreamSelectionSchema>;

const DownloadItemRequestSchema = z.object({
  tabId,
  mediaId: id,
  variantUrl: urlString.nullable(),
  stream: StreamSelectionSchema.nullable(),
});
export type DownloadItemRequest = z.infer<typeof DownloadItemRequestSchema>;

export const DOWNLOAD_ACTIONS = ['pause', 'resume', 'cancel', 'retry', 'remove'] as const;
export type DownloadAction = (typeof DOWNLOAD_ACTIONS)[number];

const UiRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('tab/state'), tabId }),
  z.object({
    type: z.literal('tab/scan'),
    tabId,
    /** The user asked for it: streams that could not be read are to be read again. */
    recheck: z.boolean().optional(),
  }),
  z.object({ type: z.literal('tab/note-seen'), tabId }),
  z.object({
    type: z.literal('media/set-hidden'),
    tabId,
    mediaIds: z.array(id).max(1000),
    hidden: z.boolean(),
  }),
  z.object({
    type: z.literal('download/start'),
    items: z.array(DownloadItemRequestSchema).min(1).max(500),
    saveAs: z.boolean(),
  }),
  z.object({ type: z.literal('download/action'), jobId: id, action: z.enum(DOWNLOAD_ACTIONS) }),
  z.object({ type: z.literal('download/clear-finished') }),
  z.object({ type: z.literal('downloads/list') }),
  z.object({
    type: z.literal('stream/analyze'),
    tabId,
    mediaId: id,
    /** A list shows the stream: nobody has asked for it in particular. */
    automatic: z.boolean().optional(),
  }),
  z.object({ type: z.literal('library/list') }),
  z.object({ type: z.literal('records/clear-all') }),
  z.object({ type: z.literal('permissions/sync') }),
]);
export type UiRequest = z.infer<typeof UiRequestSchema>;

export function parseUiRequest(value: unknown): UiRequest | null {
  const result = UiRequestSchema.safeParse(value);
  return result.success ? result.data : null;
}

export interface SenderLike {
  id?: string;
  url?: string;
  tab?: { id?: number };
}

/**
 * True only for this extension's own pages (popup, manager, offscreen
 * document). Content scripts report the web page's URL as `sender.url`, which
 * the browser sets and a page cannot forge.
 */
export function isExtensionPageSender(
  sender: SenderLike,
  extensionId: string,
  extensionOrigin: string,
): boolean {
  return (
    sender.id === extensionId &&
    typeof sender.url === 'string' &&
    sender.url.startsWith(extensionOrigin)
  );
}
