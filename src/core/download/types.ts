import type { MediaCategory, StreamProtocol } from '../media/types';

export const DOWNLOAD_STATES = [
  'queued',
  'starting',
  'downloading',
  'paused',
  'completed',
  'failed',
  'cancelled',
] as const;
export type DownloadState = (typeof DOWNLOAD_STATES)[number];

/** Media metadata carried with a download for history and attribution. */
export interface DownloadMediaInfo {
  mediaId: string | null;
  tabId: number | null;
  title: string | null;
  category: MediaCategory;
  mime: string | null;
  container: string | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  pageUrl: string | null;
  pageTitle: string | null;
  siteName: string | null;
  author: string | null;
  license: string | null;
  licenseUrl: string | null;
  quality: string | null;
}

export interface StreamJobOutput {
  role: 'video' | 'audio' | 'subtitle' | 'muxed';
  filename: string;
  browserDownloadId: number | null;
  bytes: number;
}

/** Plan and progress of an HLS/DASH download assembled by the offscreen document. */
export interface StreamJobInfo {
  protocol: StreamProtocol;
  manifestUrl: string;
  videoUri: string | null;
  audioUri: string | null;
  subtitleUri: string | null;
  /** Ids of the chosen tracks, by which they are found when their addresses have changed. */
  videoId: string | null;
  audioId: string | null;
  subtitleId: string | null;
  segmentsDone: number;
  segmentsTotal: number;
  phase: 'planning' | 'fetching' | 'converting' | 'saving' | 'done';
  outputs: StreamJobOutput[];
}

export interface DownloadJob {
  id: string;
  kind: 'direct' | 'stream';
  state: DownloadState;
  /** Full URL. Kept only in session storage, never in persistent history. */
  url: string;
  /** Requested path relative to the browser's download directory. */
  filename: string;
  /** Absolute path reported by the browser after completion. */
  finalPath: string | null;
  saveAs: boolean;
  browserDownloadIds: number[];
  bytesReceived: number;
  totalBytes: number | null;
  /** Bytes per second (smoothed). */
  speed: number | null;
  /** Seconds remaining. */
  eta: number | null;
  lastProgressAt: number | null;
  attempts: number;
  maxAttempts: number;
  error: string | null;
  /** The server that MediaGrab needs access to before this download can go on. */
  missingAccess: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  media: DownloadMediaInfo | null;
  stream: StreamJobInfo | null;
  incognito: boolean;
  /** Started from the browser's menu: no page of MediaGrab was open to show what becomes of it. */
  fromMenu?: boolean;
}

export type DownloadEvent =
  | { type: 'start' }
  | { type: 'started'; browserDownloadId?: number }
  | { type: 'progress'; bytesReceived: number; totalBytes: number | null }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'complete'; finalPath?: string | null; totalBytes?: number | null }
  | { type: 'fail'; error: string; retryable: boolean; missingAccess?: string }
  | { type: 'cancel' }
  | { type: 'retry' };
