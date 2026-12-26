import type {
  DownloadStartResponse,
  FrameAccess,
  LibraryEntry,
  PageDiagnostics,
  TabStateResponse,
} from '../core/api';
import { uniquePaths } from '../core/download/filename';
import { buildDownloadPath, mediaInfoFromRecord } from '../core/download/history';
import { createJob, isTerminal } from '../core/download/state';
import type { DownloadJob } from '../core/download/types';
import { isWorthKeeping } from '../core/media/assets';
import { canonicalKey, freshestUrl, playlistKey } from '../core/media/canonical';
import { extensionForMime, extensionFromUrl } from '../core/media/formats';
import { selectAudioRendition, selectVideoRendition } from '../core/media/quality';
import type { MediaRecord, StreamRendition } from '../core/media/types';
import type { DownloadItemRequest } from '../core/messages';
import { isRestrictedPageUrl, pageAddress, siteDomain } from '../core/security/url';
import { isAutoDetectionAllowed, isSiteExcluded, type Settings } from '../core/settings/settings';
import { ext, type Browser } from '../platform/browser';
import { hasOriginAccess, hostAccessFor } from '../platform/permissions';
import { originOf } from '../core/media/status';
import { emptyDiagnostics, type TabState, type TabStore } from './tab-store';

const MAX_REPORTED_FRAMES = 20;

/** Frame origins of the page (reported frames and embedded players) and whether MediaGrab reads them. */
async function frameAccess(state: TabState, allSites: boolean): Promise<FrameAccess[]> {
  const stored = state.diagnostics ?? emptyDiagnostics();
  const watched = new Set(Object.values(state.detectors).map((detector) => detector.origin));
  const pageOrigin = originOf(state.pageUrl);
  const origins = new Set(stored.frameOrigins);
  for (const record of Object.values(state.records)) {
    if (record.player?.kind === 'embed') {
      const origin = originOf(record.url);
      if (origin) origins.add(origin);
    }
  }
  origins.delete(pageOrigin ?? '');
  const frames: FrameAccess[] = [];
  for (const origin of [...origins].slice(0, MAX_REPORTED_FRAMES)) {
    frames.push({
      origin,
      detector: watched.has(origin),
      access: allSites || (await hasOriginAccess(origin)),
    });
  }
  return frames;
}

async function pageDiagnostics(
  state: TabState | undefined,
  stale: boolean,
  allSites: boolean,
): Promise<PageDiagnostics> {
  if (!state || stale) {
    return {
      frames: [],
      rejected: {},
      lastScanAt: null,
      resourceBufferFull: false,
      startedLate: false,
      detectorFrames: 0,
    };
  }
  const stored = state.diagnostics ?? emptyDiagnostics();
  return {
    frames: await frameAccess(state, allSites),
    rejected: { ...stored.rejected },
    lastScanAt: stored.lastScanAt,
    resourceBufferFull: stored.resourceBufferFull,
    startedLate: stored.startedLate,
    detectorFrames: Object.keys(state.detectors).length,
  };
}

/** Whether pages that the user is not looking at have something that could be saved. */
function mediaElsewhere(
  store: TabStore,
  tabId: number,
  pageUrl: string | null,
  incognito: boolean,
): TabStateResponse['elsewhere'] {
  const site = pageUrl ? siteDomain(pageUrl) : null;
  let found: TabStateResponse['elsewhere'] = null;
  for (const other of store.tabIds()) {
    if ((store.get(other)?.incognito ?? false) !== incognito) continue;
    for (const page of store.pages(other)) {
      if (other === tabId && !page.earlier) continue;
      const sameSite = site != null && siteDomain(page.pageUrl) === site;
      if ((found && !sameSite) || !page.records.some(isWorthKeeping)) continue;
      if (sameSite) return 'site';
      found = 'other';
    }
  }
  return found;
}

export async function buildTabState(
  tabId: number,
  store: TabStore,
  settings: Settings,
): Promise<TabStateResponse> {
  let tabInfo: Browser.tabs.Tab | undefined;
  try {
    tabInfo = await ext.tabs.get(tabId);
  } catch {
    tabInfo = undefined;
  }
  const state = store.get(tabId);
  const pageUrl = tabInfo?.url ?? (state?.left ? null : state?.pageUrl) ?? null;
  // The tab moved to another page that MediaGrab has not scanned: hide the old results.
  const stale = Boolean(
    state?.left ||
    (tabInfo?.url && state && pageAddress(tabInfo.url) !== pageAddress(state.pageUrl)),
  );
  const incognito = tabInfo?.incognito ?? state?.incognito ?? false;
  const restricted = pageUrl ? isRestrictedPageUrl(pageUrl) : false;
  const hostAccess = pageUrl && !restricted ? await hostAccessFor(pageUrl) : 'none';
  return {
    tabId,
    pageUrl,
    pageTitle: tabInfo?.title ?? state?.pageTitle ?? null,
    restricted,
    excluded: pageUrl ? isSiteExcluded(pageUrl, settings) : false,
    incognito,
    incognitoBlocked: incognito && !settings.privacy.allowIncognito,
    hostAccess,
    autoDetect:
      hostAccess !== 'none' && pageUrl != null && isAutoDetectionAllowed(pageUrl, settings),
    scanned: !stale && (state?.scanned ?? false),
    records: stale ? [] : store.records(tabId),
    elsewhere: mediaElsewhere(store, tabId, pageUrl, incognito),
    segmentCount: stale ? 0 : (state?.segmentCount ?? 0),
    meta: stale ? null : (state?.meta ?? null),
    stats: stale ? null : (state?.stats ?? null),
    note: stale ? null : (state?.note ?? null),
    diagnostics: await pageDiagnostics(state, stale, hostAccess === 'all'),
  };
}

export function buildLibrary(store: TabStore): LibraryEntry[] {
  return store.tabIds().flatMap((tabId) => {
    const incognito = store.get(tabId)?.incognito ?? false;
    return store.pages(tabId).flatMap(({ records, meta, earlier }) =>
      records.map((record) => ({
        ...record,
        siteName: meta?.siteName ?? null,
        earlier,
        incognito,
      })),
    );
  });
}

function streamExtension(record: MediaRecord, video: StreamRendition | null): string {
  const mime = video?.mime ?? '';
  if (record.stream?.protocol === 'dash' && mime.endsWith('/webm')) return 'webm';
  return 'mp4';
}

export interface JobContext {
  store: TabStore;
  settings: Settings;
  now: () => number;
  newId: () => string;
  language: string;
}

export interface StartContext extends JobContext {
  /** Reads the manifest of a stream; the store holds the outcome afterwards. */
  read: (tabId: number, mediaId: string) => Promise<unknown>;
  /** The queue, with what has finished. */
  jobs: () => DownloadJob[];
  enqueue: (jobs: DownloadJob[]) => void;
}

/** Whether two jobs get the same file: the same media in the same quality. */
function isSameDownload(a: DownloadJob, b: DownloadJob): boolean {
  if (a.kind !== b.kind || a.media?.mediaId !== b.media?.mediaId) return false;
  if (a.kind === 'direct') return canonicalKey(a.url) === canonicalKey(b.url);
  return (['videoId', 'audioId', 'subtitleId'] as const).every(
    (track) => a.stream?.[track] === b.stream?.[track],
  );
}

/**
 * Queues downloads, or says for each why it cannot be downloaded. A stream
 * whose manifest has not been read, or could not be, is asked for first: the
 * user wants it now. Nothing else waits for that. What is on its way already
 * is not fetched twice, unless the user picks a place for each file: that may
 * be another one.
 */
export async function startDownloads(
  items: DownloadItemRequest[],
  saveAs: boolean,
  context: StartContext,
): Promise<DownloadStartResponse> {
  const response: DownloadStartResponse = { jobs: [], alreadyQueued: [], errors: [] };
  const names = new Set<string>();
  const add = (ready: DownloadItemRequest[]) => {
    const jobs: DownloadJob[] = [];
    const underway = saveAs ? [] : context.jobs().filter((job) => !isTerminal(job.state));
    for (const item of ready) {
      const { mediaId } = item;
      const job = buildJob(item, saveAs, context);
      if (typeof job === 'string') response.errors.push({ mediaId, message: job });
      else if (underway.some((other) => isSameDownload(other, job))) {
        response.alreadyQueued.push(mediaId);
      } else jobs.push(job);
    }
    const paths = uniquePaths(
      jobs.map((job) => job.filename),
      names,
    );
    jobs.forEach((job, index) => {
      job.filename = paths[index] ?? job.filename;
    });
    if (jobs.length > 0) context.enqueue(jobs);
    response.jobs.push(...jobs);
  };
  const isUnread = ({ tabId, mediaId }: DownloadItemRequest) => {
    const record = context.store.find(tabId, mediaId);
    return record?.capability === 'stream' && record.stream?.state !== 'ready';
  };
  const unread = items.filter(isUnread);
  add(items.filter((item) => !unread.includes(item)));
  await Promise.all(
    unread.map(async (item) => {
      await context.read(item.tabId, item.mediaId);
      add([item]);
    }),
  );
  return response;
}

/** The job for a validated download request, or why there is none. */
function buildJob(
  item: DownloadItemRequest,
  saveAs: boolean,
  { store, settings, ...context }: JobContext,
): DownloadJob | string {
  const tab = store.get(item.tabId);
  const record = store.find(item.tabId, item.mediaId);
  if (!tab || !record) return 'This item is no longer available. Rescan the page and try again.';
  if (record.capability === 'none') {
    return record.unsupported?.message ?? 'This item cannot be downloaded.';
  }
  const now = context.now();
  const base = {
    id: context.newId(),
    saveAs,
    maxAttempts: settings.downloads.maxRetries + 1,
    incognito: tab.incognito,
    now,
  };

  if (record.capability === 'direct') {
    const variant = item.variantUrl
      ? record.variants.find((candidate) => candidate.url === item.variantUrl)
      : undefined;
    const variantExtension = variant
      ? (extensionFromUrl(variant.url) ?? (variant.mime ? extensionForMime(variant.mime) : null))
      : null;
    return createJob({
      ...base,
      kind: 'direct',
      url: variant?.url ?? record.url,
      filename: buildDownloadPath(record, settings, {
        now: new Date(now),
        ...(variantExtension ? { extension: variantExtension } : {}),
        quality: variant?.label ?? null,
      }),
      media: mediaInfoFromRecord(record, store.metaOf(record), variant?.label ?? null),
    });
  }

  const analysis = record.stream?.analysis;
  if (!analysis || record.stream?.state !== 'ready') {
    return record.stream?.error ?? 'The stream could not be read. Check it again.';
  }
  const selection = item.stream;
  const video =
    (selection?.videoId ? analysis.video.find((r) => r.id === selection.videoId) : undefined) ??
    selectVideoRendition(analysis.video, settings.downloads.preferredVideoQuality);
  const needsAudio = !video || !video.hasMuxedAudio;
  const audio =
    (selection?.audioId ? analysis.audio.find((r) => r.id === selection.audioId) : undefined) ??
    (needsAudio
      ? selectAudioRendition(
          analysis.audio,
          settings.downloads.preferredAudioFormat,
          context.language,
          video?.audioGroupId,
        )
      : null);
  const subtitle = selection?.subtitleId
    ? (analysis.subtitles.find((r) => r.id === selection.subtitleId) ?? null)
    : null;
  if (!video && !audio) return 'The stream has no downloadable tracks.';
  const job = createJob({
    ...base,
    kind: 'stream',
    url: record.url,
    filename: buildDownloadPath(record, settings, {
      now: new Date(now),
      extension: streamExtension(record, video),
      quality: video?.label ?? null,
    }),
    media: mediaInfoFromRecord(record, store.metaOf(record), video?.label ?? null),
  });
  job.stream = {
    protocol: analysis.protocol,
    manifestUrl: record.url,
    videoUri: video?.uri ?? null,
    audioUri: audio && audio.uri !== video?.uri ? audio.uri : null,
    subtitleUri: subtitle?.uri ?? null,
    videoId: video?.id ?? null,
    audioId: audio?.id ?? null,
    subtitleId: subtitle?.id ?? null,
    segmentsDone: 0,
    segmentsTotal: 0,
    phase: 'planning',
    outputs: [],
  };
  return job;
}

/**
 * The address under which a page has shown a job's media last. A signed one may
 * have run out while the job waited, or since it failed; a page that was loaded
 * again has a new one for the same file.
 */
export function latestAddress(job: DownloadJob, store: TabStore): string {
  const { tabId, mediaId } = job.media ?? {};
  const record = tabId != null && mediaId ? store.find(tabId, mediaId) : null;
  if (!record) return job.url;
  const keyOf = job.kind === 'stream' ? playlistKey : canonicalKey;
  const key = keyOf(job.url);
  const shown = [record.url, ...record.variants.map((variant) => variant.url)];
  const same = shown.find((url) => keyOf(url) === key);
  return same ? freshestUrl(job.url, same) : job.url;
}
