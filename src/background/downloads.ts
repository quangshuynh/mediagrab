import { describeInterruptReason } from '../core/download/errors';
import { sanitizePath } from '../core/download/filename';
import {
  historyEntryFromJob,
  inventoryItemFromJob,
  type HistoryEntry,
} from '../core/download/history';
import { jobsToStart } from '../core/download/queue';
import { isActive, isTerminal, transition } from '../core/download/state';
import type {
  DownloadEvent,
  DownloadJob,
  DownloadMediaInfo,
  StreamJobOutput,
} from '../core/download/types';
import type { InventoryItem } from '../core/inventory/types';
import { isExpired } from '../core/media/expiry';
import type { DownloadAction } from '../core/messages';
import type { OffscreenEvent } from '../core/offscreen-protocol';
import type { Settings } from '../core/settings/settings';
import { describeFailure, failureOf, lacksAccess } from '../core/streaming/failure';
import { ext, lastErrorMessage, type Browser } from '../platform/browser';
import { sessionGet, sessionSet } from '../platform/storage';
import type { StreamCoordinator } from './streams';

/**
 * Download queue on top of the browser's downloads API.
 *
 * Direct files are streamed to disk by the browser itself (nothing is held in
 * memory). The queue enforces the concurrency limit, retries retryable
 * failures with exponential backoff (resuming partial downloads when the
 * browser allows it), polls progress only while a MediaGrab page is open,
 * and survives service worker restarts by persisting jobs to session storage
 * and reconciling them with the browser's own download records.
 */

const STORAGE_KEY = 'downloads:jobs';
const MAX_KEPT_JOBS = 300;
const POLL_INTERVAL_MS = 1000;
/** How long the browser may take to start a download before the attempt is abandoned. */
export const START_TIMEOUT_MS = 30_000;

export interface DownloadDependencies {
  settings: () => Settings;
  streams: StreamCoordinator;
  now: () => number;
  recordHistory: (entry: HistoryEntry) => Promise<void>;
  recordInventory: (item: InventoryItem) => Promise<void>;
  notifyComplete: (job: DownloadJob) => Promise<void>;
  /** A download has failed for good. */
  onFailed: (job: DownloadJob) => void;
  privateWindowOpen: () => Promise<boolean>;
  /** The address under which a page has shown the job's media last. */
  latestAddress: (job: DownloadJob) => string;
  /** Whether MediaGrab may read this address. */
  hasAccess: (url: string) => Promise<boolean>;
  online: () => boolean;
}

type StreamOutputs = Extract<OffscreenEvent, { type: 'stream/ready' }>['outputs'];
type StreamFailed = Extract<OffscreenEvent, { type: 'stream/failed' }>;

type DownloadDelta = Pick<
  Browser.downloads.DownloadDelta,
  'id' | 'state' | 'paused' | 'error' | 'filename'
>;

/** Types of what servers send in place of a file: a page to sign in, an error message. */
const MESSAGE_TYPE = /^(?:text\/html|application\/(?:xhtml\+xml|json))\b/i;
/** Badly set up servers state such a type for real files too. Only small ones need a closer look. */
const MAX_MESSAGE_BYTES = 1024 * 1024;

/** Enough of a file to tell text from sound or pictures. */
const SAMPLE_BYTES = 512;
const SAMPLE_TIMEOUT_MS = 10_000;
/** Characters that no text has, but every video or sound file. */
// eslint-disable-next-line no-control-regex
const BINARY = /[\x00-\x08\x0e-\x1a\x1c-\x1f]/;

/** Whether the server's answer begins like a media file. Null where MediaGrab may not read it. */
async function isBinary(url: string): Promise<boolean | null> {
  try {
    const signal = AbortSignal.timeout(SAMPLE_TIMEOUT_MS);
    const response = await fetch(url, { credentials: 'include', signal });
    const reader = response.body?.getReader();
    if (!response.ok || !reader) return null;
    const decoder = new TextDecoder('latin1');
    let sample = '';
    while (sample.length < SAMPLE_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      sample += decoder.decode(value.subarray(0, SAMPLE_BYTES));
    }
    void reader.cancel().catch(() => undefined);
    return BINARY.test(sample);
  } catch {
    return null;
  }
}

/** A picture that no page has shown yet: only a link says that it is one. */
const isUnseenPicture = ({ category, width }: DownloadMediaInfo) =>
  category === 'image' && width == null;

/** The browser saves whatever arrives under the name of the file that was asked for. */
function seemsMessage(job: DownloadJob, item: Browser.downloads.DownloadItem): boolean {
  const { media } = job;
  return (
    media != null &&
    (media.category === 'video' || media.category === 'audio' || isUnseenPicture(media)) &&
    MESSAGE_TYPE.test(item.mime) &&
    item.bytesReceived < MAX_MESSAGE_BYTES
  );
}

export class DownloadManager {
  private readonly jobs = new Map<string, DownloadJob>();
  private readonly browserIndex = new Map<number, string>();
  private readonly listeners = new Set<() => void>();
  private readonly cooldown = new Map<string, number>();
  private readonly finalized = new Set<string>();
  private readonly completedOutputs = new Map<string, Set<number>>();
  /** The latest start of each job: answers to earlier ones are not wanted any more. */
  private readonly starts = new Map<string, symbol>();
  private watchers = 0;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: DownloadDependencies) {}

  async load(): Promise<void> {
    const stored = (await sessionGet<DownloadJob[]>(STORAGE_KEY)) ?? [];
    for (const job of stored) {
      if (!job || typeof job.id !== 'string') continue;
      this.jobs.set(job.id, job);
      for (const id of job.browserDownloadIds) this.browserIndex.set(id, job.id);
      if (isTerminal(job.state)) this.finalized.add(job.id);
    }
    await this.reconcile();
    this.pump();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  list(): DownloadJob[] {
    return [...this.jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  enqueue(jobs: DownloadJob[]): void {
    for (const job of jobs) this.jobs.set(job.id, job);
    this.trim();
    this.changed();
    this.pump();
  }

  /** Keeps progress polling alive while a MediaGrab page is watching. */
  watch(): () => void {
    this.watchers += 1;
    this.updatePolling();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.watchers = Math.max(0, this.watchers - 1);
      this.updatePolling();
    };
  }

  async action(jobId: string, action: DownloadAction): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job) return;
    const browserId = job.browserDownloadIds.at(-1);
    switch (action) {
      case 'pause':
        if (job.kind === 'direct' && job.state === 'downloading' && browserId != null) {
          await ext.downloads.pause(browserId);
          this.apply(jobId, { type: 'pause' });
        }
        break;
      case 'resume':
        if (job.kind === 'direct' && job.state === 'paused' && browserId != null) {
          await ext.downloads.resume(browserId);
          this.apply(jobId, { type: 'resume' });
        }
        break;
      case 'cancel':
        await this.cancel(jobId);
        break;
      case 'retry':
        this.finalized.delete(jobId);
        this.completedOutputs.delete(jobId);
        this.cooldown.delete(jobId);
        if (job.kind === 'stream' && job.stream) {
          this.patch(jobId, {
            stream: { ...job.stream, outputs: [], phase: 'planning', segmentsDone: 0 },
          });
        }
        this.apply(jobId, { type: 'retry' });
        this.pump();
        break;
      case 'remove':
        await this.cancel(jobId);
        this.forget(jobId);
        this.changed();
        break;
    }
  }

  clearFinished(): void {
    for (const job of [...this.jobs.values()]) {
      if (isTerminal(job.state)) this.forget(job.id);
    }
    this.changed();
  }

  /** Drops what private windows downloaded once the last of them is closed. */
  async forgetPrivate(): Promise<void> {
    if (![...this.jobs.values()].some((job) => job.incognito)) return;
    if (await this.deps.privateWindowOpen()) return;
    for (const job of [...this.jobs.values()]) {
      if (job.incognito && isTerminal(job.state)) this.forget(job.id);
    }
    this.changed();
  }

  async onBrowserDownloadChanged(delta: DownloadDelta): Promise<void> {
    const jobId = this.browserIndex.get(delta.id);
    const job = jobId ? this.jobs.get(jobId) : undefined;
    if (!jobId || !job) return;
    if (job.kind === 'stream') {
      await this.onStreamOutputChanged(job, delta);
      return;
    }
    if (delta.filename?.current) this.patch(jobId, { finalPath: delta.filename.current });
    const state = delta.state?.current;
    if (delta.paused?.current === true && state !== 'interrupted')
      this.apply(jobId, { type: 'pause' });
    else if (delta.paused?.current === false && job.state === 'paused' && state !== 'interrupted') {
      this.apply(jobId, { type: 'resume' });
    }
    if (state === 'complete') {
      const start = this.starts.get(jobId);
      const [item] = await ext.downloads.search({ id: delta.id });
      if (item && seemsMessage(job, item) && !(await isBinary(job.url))) {
        await this.discard(delta.id);
        const error =
          'The server sent a web page instead of the file, so nothing was saved. ' +
          'Reload the page, sign in again if needed, and try once more.';
        if (this.isCurrent(jobId, start)) {
          this.apply(jobId, { type: 'fail', error, retryable: false });
        }
        return;
      }
      this.apply(jobId, {
        type: 'complete',
        finalPath: item?.filename ?? null,
        totalBytes: item ? (item.totalBytes > 0 ? item.totalBytes : item.bytesReceived) : null,
      });
    } else if (state === 'interrupted') {
      const current = this.jobs.get(jobId);
      if (!current || isTerminal(current.state)) return;
      let reason = delta.error?.current;
      if (!reason)
        [{ error: reason } = { error: undefined }] = await ext.downloads.search({ id: delta.id });
      const expired = isExpired(job.url, this.deps.now());
      const description = describeInterruptReason(reason ?? 'FAILED', expired);
      this.apply(
        jobId,
        description.cancelled
          ? { type: 'cancel' }
          : {
              type: 'fail',
              error: description.message,
              retryable: description.retryable && this.deps.settings().downloads.maxRetries > 0,
            },
      );
    }
  }

  async onStreamEvent(event: OffscreenEvent): Promise<void> {
    const job = this.jobs.get(event.jobId);
    if (!job?.stream || isTerminal(job.state)) return;
    switch (event.type) {
      case 'stream/progress':
        this.patch(job.id, {
          stream: {
            ...job.stream,
            phase: event.phase,
            segmentsDone: event.segmentsDone,
            segmentsTotal: event.segmentsTotal,
          },
          // A new phase measures new work: start its speed and time left afresh.
          ...(event.phase !== job.stream.phase
            ? { bytesReceived: 0, speed: null, eta: null, lastProgressAt: null }
            : {}),
        });
        this.apply(job.id, {
          type: 'progress',
          bytesReceived: event.bytes,
          totalBytes: event.estimatedTotal,
        });
        break;
      case 'stream/ready':
        await this.saveStreamOutputs(job, event.outputs);
        break;
      case 'stream/failed':
        await this.onStreamFailed(job, event);
        break;
    }
  }

  /**
   * A stream may come from several servers. That MediaGrab may not read one of
   * them shows only when the pieces are fetched. A connection that broke once
   * looks the same, so this is tried once more before the user is asked.
   */
  private async onStreamFailed(job: DownloadJob, failed: StreamFailed): Promise<void> {
    const { id, url, attempts, maxAttempts } = job;
    const start = this.starts.get(id);
    const failure = failureOf(failed, {
      access: await this.deps.hasAccess(failed.request?.url ?? url),
      online: this.deps.online(),
      now: this.deps.now(),
    });
    if (!this.isCurrent(id, start)) return;
    const { origin, reason } = failure;
    const retryable = failed.code === 'network' && this.deps.settings().downloads.maxRetries > 0;
    const isGuess = reason === 'permission' && retryable && attempts === 1 && maxAttempts > 1;
    if (origin && lacksAccess(failure) && !isGuess) {
      const error = describeFailure(failure, failed.error);
      this.apply(id, { type: 'fail', error, retryable: false, missingAccess: origin });
      return;
    }
    this.apply(id, { type: 'fail', error: failed.error, retryable });
  }

  /** The user has allowed websites: the downloads that failed for want of access go on. */
  async accessChanged(): Promise<void> {
    for (const { id, missingAccess } of this.list().reverse()) {
      if (missingAccess && (await this.deps.hasAccess(missingAccess))) {
        await this.action(id, 'retry');
      }
    }
  }

  /** Starts queued downloads, side by side, while there are free slots. */
  private pump(): void {
    const now = this.deps.now();
    const eligible = [...this.jobs.values()].filter(
      (job) => job.state !== 'queued' || (this.cooldown.get(job.id) ?? 0) <= now,
    );
    for (const id of jobsToStart(eligible, this.deps.settings().downloads.maxConcurrent)) {
      void this.startJob(id);
    }
  }

  private async startJob(jobId: string): Promise<void> {
    const starting = this.apply(jobId, { type: 'start' });
    if (starting?.state !== 'starting') return;
    const job = this.renewAddress(starting);
    const start = Symbol(jobId);
    this.starts.set(jobId, start);
    if (job.kind === 'direct') {
      if (await this.resumePartial(job, start)) return;
      if (this.isCurrent(jobId, start)) await this.startBrowserDownload(job, start);
      return;
    }
    let event: DownloadEvent = { type: 'started' };
    try {
      await this.deps.streams.start(job);
    } catch (error) {
      event = { type: 'fail', error: lastErrorMessage(error), retryable: false };
    }
    if (this.isCurrent(jobId, start)) this.apply(jobId, event);
  }

  private renewAddress(job: DownloadJob): DownloadJob {
    const url = this.deps.latestAddress(job);
    if (url === job.url) return job;
    const stream = job.stream && { ...job.stream, manifestUrl: url };
    this.patch(job.id, { url, stream });
    return { ...job, url, stream };
  }

  /** Whether a job still works on a start. The user may have cancelled it, or it began anew. */
  private isCurrent(jobId: string, start: symbol | undefined): boolean {
    const job = this.jobs.get(jobId);
    return job != null && isActive(job.state) && this.starts.get(jobId) === start;
  }

  /** Continues the partial file of an interrupted attempt if the browser can. */
  private async resumePartial(job: DownloadJob, start: symbol): Promise<boolean> {
    const browserId = job.browserDownloadIds.at(-1);
    if (browserId == null) return false;
    const [previous] = await ext.downloads.search({ id: browserId });
    if (previous?.state !== 'interrupted' || !previous.canResume) return false;
    if (previous.url !== new URL(job.url).href) {
      // The browser would ask for the rest under the address of then, which has been replaced.
      await this.discard(browserId);
      return false;
    }
    try {
      await ext.downloads.resume(browserId);
    } catch {
      return false; // A fresh download is started instead.
    }
    if (this.isCurrent(job.id, start)) this.apply(job.id, { type: 'started' });
    else await this.discard(browserId);
    return true;
  }

  /**
   * Asks the browser to download the job's file. It answers once the server
   * does: an attempt without an answer after START_TIMEOUT_MS is given up and
   * repeated by the queue ("Download as" is exempt). A download that starts
   * after that, or after the user cancelled it, is taken back.
   */
  private async startBrowserDownload(job: DownloadJob, start: symbol): Promise<void> {
    const fail = (error: string, retryable: boolean) => {
      if (this.isCurrent(job.id, start)) this.apply(job.id, { type: 'fail', error, retryable });
    };
    const timer = job.saveAs
      ? undefined
      : setTimeout(() => fail('The browser did not start the download.', true), START_TIMEOUT_MS);
    let browserId: number;
    try {
      browserId = await ext.downloads.download({
        url: job.url,
        filename: job.filename,
        conflictAction: 'uniquify',
        saveAs: job.saveAs,
      });
    } catch (error) {
      fail(`The browser refused the download: ${lastErrorMessage(error)}`, false);
      return;
    } finally {
      clearTimeout(timer);
    }
    if (!this.isCurrent(job.id, start)) {
      await this.discard(browserId);
      return;
    }
    this.browserIndex.set(browserId, job.id);
    this.apply(job.id, { type: 'started', browserDownloadId: browserId });
    await this.syncBrowserItem(browserId);
  }

  /** Takes back a browser download: nothing stays on disk or in the browser's list. */
  private async discard(browserId: number): Promise<void> {
    this.browserIndex.delete(browserId);
    await ext.downloads.cancel(browserId).catch(() => undefined);
    const [item] = await ext.downloads.search({ id: browserId }).catch(() => []);
    // It was complete before it could be stopped.
    if (item?.state === 'complete') {
      await ext.downloads.removeFile(browserId).catch(() => undefined);
    }
    await ext.downloads.erase({ id: browserId }).catch(() => undefined);
  }

  private async saveStreamOutputs(job: DownloadJob, outputs: StreamOutputs): Promise<void> {
    if (!job.stream) return;
    const start = this.starts.get(job.id);
    const base = job.filename.replace(/\.[a-z0-9]{1,5}$/i, '');
    const files = outputs.map((output): StreamJobOutput => {
      const suffix =
        output.role === 'audio' && outputs.length > 1
          ? ' (audio)'
          : output.role === 'subtitle'
            ? ' (subtitles)'
            : '';
      return {
        role: output.role,
        filename: sanitizePath(`${base}${suffix}.${output.extension}`),
        browserDownloadId: null,
        bytes: output.bytes,
      };
    });
    // All files are listed from the start: the job is complete when each of them is saved.
    this.patch(job.id, {
      stream: { ...job.stream, phase: 'saving', outputs: files },
      totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
    });
    for (const [index, file] of files.entries()) {
      const url = outputs[index]?.blobUrl;
      if (!url || !this.isCurrent(job.id, start)) return;
      let browserId: number;
      try {
        browserId = await ext.downloads.download({
          url,
          filename: file.filename,
          conflictAction: 'uniquify',
          saveAs: job.saveAs && index === 0,
        });
      } catch (error) {
        if (!this.isCurrent(job.id, start)) return;
        this.apply(job.id, {
          type: 'fail',
          error: `Could not save the assembled file: ${lastErrorMessage(error)}`,
          retryable: false,
        });
        return;
      }
      const current = this.jobs.get(job.id);
      if (!current?.stream || !this.isCurrent(job.id, start)) {
        await this.discard(browserId);
        return;
      }
      this.browserIndex.set(browserId, job.id);
      this.patch(job.id, {
        browserDownloadIds: [...current.browserDownloadIds, browserId],
        stream: {
          ...current.stream,
          outputs: current.stream.outputs.with(index, { ...file, browserDownloadId: browserId }),
        },
      });
      await this.syncBrowserItem(browserId);
    }
  }

  private async onStreamOutputChanged(job: DownloadJob, delta: DownloadDelta): Promise<void> {
    if (isTerminal(job.state)) return;
    const outputs = job.stream?.outputs ?? [];
    const state = delta.state?.current;
    if (state === 'complete') {
      const done = this.completedOutputs.get(job.id) ?? new Set<number>();
      done.add(delta.id);
      this.completedOutputs.set(job.id, done);
      const allDone =
        outputs.length > 0 &&
        outputs.every(
          (output) => output.browserDownloadId != null && done.has(output.browserDownloadId),
        );
      if (!allDone) return;
      const firstId = outputs[0]?.browserDownloadId;
      const [first] = firstId != null ? await ext.downloads.search({ id: firstId }) : [];
      this.apply(job.id, {
        type: 'complete',
        finalPath: first?.filename ?? null,
        totalBytes: outputs.reduce((sum, output) => sum + output.bytes, 0),
      });
    } else if (state === 'interrupted') {
      const description = describeInterruptReason(delta.error?.current ?? 'FAILED');
      this.apply(
        job.id,
        description.cancelled
          ? { type: 'cancel' }
          : { type: 'fail', error: description.message, retryable: false },
      );
      // Files that are complete stay; the browser ignores cancelling those.
      for (const { browserDownloadId } of outputs) {
        if (browserDownloadId != null) {
          await ext.downloads.cancel(browserDownloadId).catch(() => undefined);
        }
      }
    }
  }

  /** Stops a job for the user. Nothing of an unfinished download stays on disk. */
  private async cancel(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job || isTerminal(job.state)) return;
    this.apply(jobId, { type: 'cancel' });
    if (job.kind === 'stream') {
      await this.deps.streams.release(jobId).catch(() => undefined);
      // The files of a stream belong together: some of them alone are not what was asked for.
      for (const { browserDownloadId } of job.stream?.outputs ?? []) {
        if (browserDownloadId != null) await this.discard(browserDownloadId);
      }
      return;
    }
    for (const id of job.browserDownloadIds) {
      const [item] = await ext.downloads.search({ id }).catch(() => []);
      if (item?.state === 'in_progress') await ext.downloads.cancel(id).catch(() => undefined);
      // An attempt that waits to go on: the browser deletes its partial file with the entry.
      if (item?.state === 'interrupted') await ext.downloads.erase({ id }).catch(() => undefined);
    }
  }

  private async reconcile(): Promise<void> {
    for (const job of [...this.jobs.values()]) {
      if (isTerminal(job.state) || job.state === 'queued') continue;
      if (job.kind === 'stream') {
        const outputs = job.stream?.outputs ?? [];
        const saved = outputs.flatMap((output) => output.browserDownloadId ?? []);
        if (outputs.length > 0 && saved.length === outputs.length) {
          for (const id of saved) await this.syncBrowserItem(id);
        } else if (!(await this.deps.streams.isActive(job.id).catch(() => false))) {
          for (const id of saved) await this.discard(id);
          this.apply(job.id, {
            type: 'fail',
            error: 'The stream download was interrupted.',
            retryable: true,
          });
        }
        continue;
      }
      const lastId = job.browserDownloadIds.at(-1);
      if (lastId == null) {
        this.apply(job.id, {
          type: 'fail',
          error: 'The download was interrupted before it started.',
          retryable: true,
        });
      } else {
        await this.syncBrowserItem(lastId);
      }
    }
  }

  private async syncBrowserItem(browserId: number): Promise<void> {
    const [item] = await ext.downloads.search({ id: browserId });
    if (!item) {
      this.lost(browserId);
      return;
    }
    await this.onBrowserDownloadChanged({
      id: browserId,
      state: { current: item.state },
      paused: { current: item.paused },
      ...(item.error ? { error: { current: item.error } } : {}),
      ...(item.filename ? { filename: { current: item.filename } } : {}),
    });
  }

  /** The browser's record of a download is gone, for example because its list was cleared. */
  private lost(browserId: number): void {
    const jobId = this.browserIndex.get(browserId);
    if (!jobId) return;
    this.apply(jobId, {
      type: 'fail',
      error: 'The browser no longer lists this download, so its result is unknown.',
      retryable: false,
    });
  }

  private apply(jobId: string, event: DownloadEvent): DownloadJob | null {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    const next = transition(job, event, this.deps.now());
    if (next === job) return job;
    this.jobs.set(jobId, next);
    this.changed();
    if (isTerminal(next.state)) void this.finalize(next);
    if (event.type === 'fail' && next.state === 'queued') this.scheduleRetry(next);
    if (isActive(job.state) && !isActive(next.state)) this.pump();
    return next;
  }

  private patch(jobId: string, update: Partial<DownloadJob>): void {
    const job = this.jobs.get(jobId);
    if (!job) return;
    this.jobs.set(jobId, { ...job, ...update });
    this.changed();
  }

  private scheduleRetry(job: DownloadJob): void {
    const delay = Math.min(30_000, 1000 * 2 ** Math.max(0, job.attempts - 1));
    this.cooldown.set(job.id, this.deps.now() + delay);
    setTimeout(() => {
      this.cooldown.delete(job.id);
      this.pump();
    }, delay);
  }

  private async finalize(job: DownloadJob): Promise<void> {
    if (this.finalized.has(job.id)) return;
    this.finalized.add(job.id);
    if (job.state === 'failed') this.deps.onFailed(job);
    const settings = this.deps.settings();
    try {
      if (!job.incognito && settings.privacy.historyRetentionDays > 0) {
        await this.deps.recordHistory(historyEntryFromJob(job));
      }
      if (job.state === 'completed') {
        if (!job.incognito && settings.creator.addToInventory) {
          await this.deps.recordInventory(inventoryItemFromJob(job, settings));
        }
        // The system may keep a list of notifications.
        if (!job.incognito && settings.downloads.notifyOnComplete) {
          await this.deps.notifyComplete(job);
        }
      }
    } catch (error) {
      console.warn('MediaGrab: could not record a finished download', error);
    }
    // The user may have started it again while the lines above were at work.
    if (!isTerminal(this.jobs.get(job.id)?.state ?? job.state)) return;
    if (job.kind === 'stream') await this.deps.streams.release(job.id).catch(() => undefined);
    if (job.incognito) await this.unlist(job);
  }

  /**
   * The browser saves files from private windows as those of ordinary ones and
   * would keep them in its list of downloads: takes them off it. The files stay.
   */
  private async unlist(job: DownloadJob): Promise<void> {
    for (const id of job.browserDownloadIds) {
      this.browserIndex.delete(id);
      await ext.downloads.erase({ id }).catch(() => undefined);
    }
    this.patch(job.id, { browserDownloadIds: [] });
    await this.forgetPrivate();
  }

  private forget(jobId: string): void {
    for (const id of this.jobs.get(jobId)?.browserDownloadIds ?? []) this.browserIndex.delete(id);
    this.jobs.delete(jobId);
    this.starts.delete(jobId);
    this.finalized.delete(jobId);
    this.completedOutputs.delete(jobId);
  }

  private trim(): void {
    if (this.jobs.size <= MAX_KEPT_JOBS) return;
    const finished = [...this.jobs.values()]
      .filter((job) => isTerminal(job.state))
      .sort((a, b) => a.createdAt - b.createdAt);
    while (this.jobs.size > MAX_KEPT_JOBS && finished.length > 0) {
      const oldest = finished.shift();
      if (oldest) this.forget(oldest.id);
    }
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
    this.updatePolling();
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      sessionSet(STORAGE_KEY, [...this.jobs.values()]).catch((error: unknown) =>
        console.warn('MediaGrab: could not persist the download queue', error),
      );
    }, 150);
  }

  private updatePolling(): void {
    const needed =
      this.watchers > 0 &&
      [...this.jobs.values()].some(
        (job) =>
          job.kind === 'direct' && job.state === 'downloading' && job.browserDownloadIds.length > 0,
      );
    if (needed && !this.pollTimer) {
      this.pollTimer = setInterval(() => void this.poll(), POLL_INTERVAL_MS);
    } else if (!needed && this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private async poll(): Promise<void> {
    for (const job of [...this.jobs.values()]) {
      if (job.kind !== 'direct' || job.state !== 'downloading') continue;
      const browserId = job.browserDownloadIds.at(-1);
      if (browserId == null) continue;
      const [item] = await ext.downloads.search({ id: browserId });
      if (!item) this.lost(browserId);
      if (item?.state !== 'in_progress') continue;
      this.apply(job.id, {
        type: 'progress',
        bytesReceived: item.bytesReceived,
        totalBytes: item.totalBytes > 0 ? item.totalBytes : null,
      });
    }
  }
}
