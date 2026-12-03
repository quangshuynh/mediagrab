import type {
  DownloadStartResponse,
  FrameAccess,
  LibraryEntry,
  PageDiagnostics,
  TabStateResponse,
} from '../core/api';
import { uniquePaths } from '../core/download/filename';
import { buildDownloadPath, mediaInfoFromRecord } from '../core/download/history';
import { createJob } from '../core/download/state';
import type { DownloadJob } from '../core/download/types';
import { extensionForMime, extensionFromUrl } from '../core/media/formats';
import { selectAudioRendition, selectVideoRendition } from '../core/media/quality';
import type { MediaRecord, StreamRendition } from '../core/media/types';
import type { DownloadItemRequest } from '../core/messages';
import { isRestrictedPageUrl } from '../core/security/url';
import { isAutoDetectionAllowed, isSiteExcluded, type Settings } from '../core/settings/settings';
import { ext, type Browser } from '../platform/browser';
import { hasOriginAccess, hostAccessFor } from '../platform/permissions';
import { originOf } from '../core/media/status';
import { emptyDiagnostics, type TabState, type TabStore } from './tab-store';

function stripHash(url: string): string {
  const index = url.indexOf('#');
  return index === -1 ? url : url.slice(0, index);
}

const MAX_REPORTED_FRAMES = 20;

/** Frame origins of the page (reported frames and embedded players) and whether MediaGrab reads them. */
async function frameAccess(state: TabState, allSites: boolean): Promise<FrameAccess[]> {
  const stored = state.diagnostics ?? emptyDiagnostics();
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
      detector: (stored.detectorOrigins[origin] ?? 0) > 0,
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
    detectorFrames: Object.values(stored.detectorOrigins).reduce((sum, count) => sum + count, 0),
  };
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
  const pageUrl = tabInfo?.url ?? state?.pageUrl ?? null;
  // The tab moved to another page that MediaGrab has not scanned: hide the old results.
  const stale = Boolean(
    tabInfo?.url && state && stripHash(tabInfo.url) !== stripHash(state.pageUrl),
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
    incognitoBlocked: incognito && !settings.privacy.allowIncognito,
    hostAccess,
    autoDetect:
      hostAccess !== 'none' && pageUrl != null && isAutoDetectionAllowed(pageUrl, settings),
    scanned: !stale && (state?.scanned ?? false),
    records: stale ? [] : store.records(tabId),
    segmentCount: stale ? 0 : (state?.segmentCount ?? 0),
    meta: stale ? null : (state?.meta ?? null),
    stats: stale ? null : (state?.stats ?? null),
    diagnostics: await pageDiagnostics(state, stale, hostAccess === 'all'),
  };
}

export function buildLibrary(store: TabStore): LibraryEntry[] {
  return store.tabIds().flatMap((tabId) => {
    const tab = store.get(tabId);
    if (!tab) return [];
    return Object.values(tab.records).map((record) => ({
      ...record,
      siteName: tab.meta?.siteName ?? null,
    }));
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
  now: number;
  newId: () => string;
  language: string;
}

/** Turns validated download requests into queued jobs (or per-item errors). */
export function buildJobs(
  items: DownloadItemRequest[],
  saveAs: boolean,
  context: JobContext,
): DownloadStartResponse {
  const { store, settings, now } = context;
  const jobs: DownloadJob[] = [];
  const errors: DownloadStartResponse['errors'] = [];

  for (const item of items) {
    const tab = store.get(item.tabId);
    const record = tab?.records[item.mediaId];
    if (!tab || !record) {
      errors.push({
        mediaId: item.mediaId,
        message: 'This item is no longer available. Rescan the page and try again.',
      });
      continue;
    }
    if (record.capability === 'none') {
      errors.push({
        mediaId: item.mediaId,
        message: record.unsupported?.message ?? 'This item cannot be downloaded.',
      });
      continue;
    }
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
      jobs.push(
        createJob({
          ...base,
          kind: 'direct',
          url: variant?.url ?? record.url,
          filename: buildDownloadPath(record, settings, {
            now: new Date(now),
            ...(variantExtension ? { extension: variantExtension } : {}),
            quality: variant?.label ?? null,
          }),
          media: mediaInfoFromRecord(record, tab.meta, variant?.label ?? null),
        }),
      );
      continue;
    }

    const analysis = record.stream?.analysis;
    if (!analysis || record.stream?.state !== 'ready') {
      errors.push({ mediaId: item.mediaId, message: 'Analyze the stream before downloading it.' });
      continue;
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
          )
        : null);
    const subtitle = selection?.subtitleId
      ? (analysis.subtitles.find((r) => r.id === selection.subtitleId) ?? null)
      : null;
    if (!video && !audio) {
      errors.push({ mediaId: item.mediaId, message: 'The stream has no downloadable tracks.' });
      continue;
    }
    const job = createJob({
      ...base,
      kind: 'stream',
      url: record.url,
      filename: buildDownloadPath(record, settings, {
        now: new Date(now),
        extension: streamExtension(record, video),
        quality: video?.label ?? null,
      }),
      media: mediaInfoFromRecord(record, tab.meta, video?.label ?? null),
    });
    job.stream = {
      protocol: analysis.protocol,
      manifestUrl: record.url,
      videoUri: video?.uri ?? null,
      audioUri: audio && audio.uri !== video?.uri ? audio.uri : null,
      subtitleUri: subtitle?.uri ?? null,
      segmentsDone: 0,
      segmentsTotal: 0,
      phase: 'planning',
      outputs: [],
    };
    jobs.push(job);
  }

  const paths = uniquePaths(jobs.map((job) => job.filename));
  jobs.forEach((job, index) => {
    job.filename = paths[index] ?? job.filename;
  });
  return { jobs, errors };
}
