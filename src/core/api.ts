import type { DownloadJob } from './download/types';
import type { MediaRecord, PageMeta, Rejections } from './media/types';
import type { ScanStats } from './messages';

/**
 * Response and push-message shapes exchanged between the service worker and
 * MediaGrab's own pages (popup, manager).
 */

export type HostAccess = 'all' | 'site' | 'none';

/** An embedded frame's origin and whether MediaGrab can read it (no paths or queries). */
export interface FrameAccess {
  origin: string;
  /** A MediaGrab detector runs in a frame of this origin on the current page. */
  detector: boolean;
  /** Website access was granted for this origin. */
  access: boolean;
}

/** Detection facts for the diagnostics panel. Contains origins and counts only. */
export interface PageDiagnostics {
  frames: FrameAccess[];
  /** Observations that were not listed, by reason. */
  rejected: Rejections;
  /** Last detector report for this page (ms since the epoch). */
  lastScanAt: number | null;
  /** The browser's resource timing buffer was full before detection started. */
  resourceBufferFull: boolean;
  /** Detection started after the page had loaded (on demand from the popup). */
  startedLate: boolean;
  /** Documents (the page and its frames) with a running detector. */
  detectorFrames: number;
}

/** What the user should know about something that was saved from the browser's menu. */
export interface GrabNote {
  tone: 'info' | 'problem';
  message: string;
  /** When it was written (ms since the epoch); tells one note from the next. */
  at: number;
}

export interface TabStateResponse {
  tabId: number;
  pageUrl: string | null;
  pageTitle: string | null;
  /** Browser-internal page, extension store or local file: never scanned. */
  restricted: boolean;
  /** Excluded by the user's site rules. */
  excluded: boolean;
  /** The tab belongs to a private window. */
  incognito: boolean;
  /** Private window while "Work in private windows" is off. */
  incognitoBlocked: boolean;
  hostAccess: HostAccess;
  /** Automatic detection is enabled and permitted for this site. */
  autoDetect: boolean;
  /** The detector has reported for the current page. */
  scanned: boolean;
  records: MediaRecord[];
  /** Where else there is something to save: on other pages of this site, or only on other sites. */
  elsewhere: 'site' | 'other' | null;
  segmentCount: number;
  meta: PageMeta | null;
  stats: ScanStats | null;
  /** Waits until a page of MediaGrab has shown it. */
  note: GrabNote | null;
  diagnostics: PageDiagnostics;
}

export type ScanFailureReason = 'restricted' | 'excluded' | 'incognito' | 'no-access' | 'error';

export type ScanResponse = { ok: true } | { ok: false; reason: ScanFailureReason; message: string };

export interface DownloadStartResponse {
  jobs: DownloadJob[];
  /** Media that is being downloaded already, in the same quality: it is not added again. */
  alreadyQueued: string[];
  errors: Array<{ mediaId: string; message: string }>;
}

export interface LibraryEntry extends MediaRecord {
  siteName: string | null;
  /** Found on a page that its tab no longer shows. */
  earlier: boolean;
  /** Found in a private window. */
  incognito: boolean;
}

export type UiPortMessage = {
  type: 'subscribe';
  tabId: number | null;
  downloads: boolean;
  library: boolean;
};

export type BackgroundPushMessage =
  | { type: 'tab-state'; state: TabStateResponse }
  | { type: 'downloads'; jobs: DownloadJob[] }
  | { type: 'library'; records: LibraryEntry[] };

export const UI_PORT_NAME = 'mediagrab-ui';
