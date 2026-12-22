import type { InventoryItem } from '../inventory/types';
import type { MediaCategory, MediaRecord, PageMeta } from '../media/types';
import { redactUrl, siteDomain } from '../security/url';
import type { Settings } from '../settings/settings';
import { finalizeFilename, sanitizePath, withoutMediaExtension } from './filename';
import { renderTemplate } from './template';
import type { DownloadJob, DownloadMediaInfo } from './types';

/** A finished download as kept in IndexedDB. URLs are always redacted. */
export interface HistoryEntry {
  id: string;
  kind: DownloadJob['kind'];
  state: 'completed' | 'failed' | 'cancelled';
  title: string;
  filename: string;
  /** Where the file was saved, relative to the download folder (see {@link savedPath}). */
  savedPath: string | null;
  url: string;
  pageUrl: string | null;
  pageTitle: string | null;
  siteDomain: string | null;
  category: MediaCategory;
  mime: string | null;
  size: number | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  quality: string | null;
  createdAt: number;
  finishedAt: number;
  error: string | null;
  /** Lets the history open the file in its folder while the browser still knows it. */
  browserDownloadId: number | null;
}

function splitName(filename: string): { stem: string; extension: string | null } {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0) return { stem: filename, extension: null };
  return { stem: filename.slice(0, dot), extension: filename.slice(dot + 1).toLowerCase() };
}

export interface PathOptions {
  now: Date;
  /** Output extension when it differs from the source (e.g. a stream saved as .ts). */
  extension?: string;
  quality?: string | null;
}

/** Relative download path: optional subdirectory + rendered filename template. */
export function buildDownloadPath(
  record: MediaRecord,
  settings: Settings,
  options: PathOptions,
): string {
  const { stem, extension: nameExtension } = splitName(record.filename);
  const extension = (options.extension ?? record.container ?? nameExtension)?.toLowerCase() ?? null;
  const rendered = renderTemplate(settings.downloads.filenameTemplate, {
    title: record.title && withoutMediaExtension(record.title),
    name: stem,
    extension,
    domain: siteDomain(record.pageUrl),
    mediaDomain: siteDomain(record.url),
    category: record.category,
    width: record.width,
    height: record.height,
    quality: options.quality ?? null,
    duration: record.duration,
    date: options.now,
    project: settings.creator.project || null,
    pageTitle: withoutMediaExtension(record.pageTitle) || null,
  });
  const segments = rendered.split('/');
  const last = segments.pop() ?? 'untitled';
  segments.push(finalizeFilename(last, extension));
  const relative = segments.join('/');
  const subdirectory = settings.downloads.subdirectory.trim();
  return sanitizePath(subdirectory ? `${subdirectory}/${relative}` : relative);
}

export function mediaInfoFromRecord(
  record: MediaRecord,
  meta: PageMeta | null,
  quality: string | null,
): DownloadMediaInfo {
  return {
    mediaId: record.id,
    tabId: record.tabId,
    title: record.title ?? splitName(record.filename).stem,
    category: record.category,
    mime: record.mime,
    container: record.container,
    width: record.width,
    height: record.height,
    duration: record.duration,
    pageUrl: record.pageUrl,
    pageTitle: record.pageTitle,
    siteName: meta?.siteName ?? null,
    author: meta?.author ?? null,
    license: meta?.license ?? null,
    licenseUrl: meta?.licenseUrl ?? null,
    quality,
  };
}

/**
 * Where a download ended up, relative to the browser's download folder, e.g.
 * `MediaGrab/example.com/clip (1).mp4`. The absolute path the browser reports
 * names the user's account and folders, so MediaGrab never shows, stores or
 * exports it. When the user picked the folder, or the file landed somewhere
 * other than requested, only the file name is kept.
 */
export function savedPath(job: Pick<DownloadJob, 'filename' | 'finalPath' | 'saveAs'>): string {
  if (!job.finalPath) return job.filename;
  const segments = job.finalPath.split(/[\\/]/).filter(Boolean);
  const name = segments.pop();
  if (!name) return job.filename;
  if (job.saveAs) return name;
  const folders = job.filename.split('/').slice(0, -1);
  if (folders.length > segments.length) return name;
  const tail = segments.slice(segments.length - folders.length);
  const inRequestedFolders = folders.every(
    (folder, index) => folder.toLowerCase() === tail[index]?.toLowerCase(),
  );
  return inRequestedFolders ? [...folders, name].join('/') : name;
}

function finalState(job: DownloadJob): HistoryEntry['state'] {
  if (job.state === 'completed' || job.state === 'cancelled') return job.state;
  return 'failed';
}

export function historyEntryFromJob(job: DownloadJob): HistoryEntry {
  const media = job.media;
  const pageUrl = media?.pageUrl ?? null;
  return {
    id: job.id,
    kind: job.kind,
    state: finalState(job),
    title: media?.title ?? splitName(job.filename.split('/').pop() ?? job.filename).stem,
    filename: job.filename,
    savedPath: job.state === 'completed' ? savedPath(job) : null,
    url: redactUrl(job.url),
    pageUrl: pageUrl ? redactUrl(pageUrl) || null : null,
    pageTitle: media?.pageTitle ?? null,
    siteDomain: pageUrl ? siteDomain(pageUrl) : null,
    category: media?.category ?? 'video',
    mime: media?.mime ?? null,
    size: job.totalBytes ?? (job.bytesReceived > 0 ? job.bytesReceived : null),
    width: media?.width ?? null,
    height: media?.height ?? null,
    duration: media?.duration ?? null,
    quality: media?.quality ?? null,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt ?? job.createdAt,
    error: job.error,
    browserDownloadId: job.browserDownloadIds.at(-1) ?? null,
  };
}

export function inventoryItemFromJob(job: DownloadJob, settings: Settings): InventoryItem {
  const entry = historyEntryFromJob(job);
  const media = job.media;
  return {
    id: job.id,
    downloadedAt: entry.finishedAt,
    title: entry.title,
    mediaUrl: entry.url,
    sourcePageUrl: entry.pageUrl,
    website: entry.siteDomain,
    siteName: media?.siteName ?? null,
    creator: media?.author ?? null,
    license: media?.license ?? null,
    licenseUrl: media?.licenseUrl ?? null,
    localFilename: savedPath(job),
    category: entry.category,
    mime: entry.mime,
    width: entry.width,
    height: entry.height,
    duration: entry.duration,
    size: entry.size,
    tags: [...settings.creator.defaultTags],
    project: settings.creator.project || null,
    notes: '',
  };
}
