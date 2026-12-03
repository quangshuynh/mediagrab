import { describeInterruptReason } from '../core/download/errors';
import { sanitizePath } from '../core/download/filename';
import {
  historyEntryFromJob,
  inventoryItemFromJob,
  type HistoryEntry,
} from '../core/download/history';
import { jobsToStart } from '../core/download/queue';
import { isTerminal, transition } from '../core/download/state';
import type { DownloadEvent, DownloadJob, StreamJobOutput } from '../core/download/types';
import type { InventoryItem } from '../core/inventory/types';
import type { DownloadAction } from '../core/messages';
import type { OffscreenEvent } from '../core/offscreen-protocol';
import type { Settings } from '../core/settings/settings';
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
}

type DownloadDelta = Pick<
  Browser.downloads.DownloadDelta,
  'id' | 'state' | 'paused' | 'error' | 'filename'
>;

export class DownloadManager {
  private readonly jobs = new Map<string, DownloadJob>();
  private readonly browserIndex = new Map<number, string>();
  private readonly listeners = new Set<() => void>();
  private readonly cooldown = new Map<string, number>();
  private readonly finalized = new Set<string>();
  private readonly completedOutputs = new Map<string, Set<number>>();
  private pumping = false;
  private repump = false;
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
    void this.pump();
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
    void this.pump();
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
        await this.cancel(job);
        break;
      case 'retry':
        this.finalized.delete(jobId);
        this.completedOutputs.delete(jobId);
        if (job.kind === 'stream' && job.stream) {
          this.patch(jobId, {
            stream: { ...job.stream, outputs: [], phase: 'planning', segmentsDone: 0 },
          });
        }
        this.apply(jobId, { type: 'retry' });
        void this.pump();
        break;
      case 'remove':
        if (!isTerminal(job.state)) await this.cancel(job);
        this.jobs.delete(jobId);
        for (const id of job.browserDownloadIds) this.browserIndex.delete(id);
        this.changed();
        break;
    }
  }

  clearFinished(): void {
    for (const job of [...this.jobs.values()]) {
      if (!isTerminal(job.state)) continue;
      this.jobs.delete(job.id);
      for (const id of job.browserDownloadIds) this.browserIndex.delete(id);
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
      const [item] = await ext.downloads.search({ id: delta.id });
      this.apply(jobId, {
        type: 'complete',
        finalPath: item?.filename ?? null,
        totalBytes: item ? (item.totalBytes > 0 ? item.totalBytes : item.bytesReceived) : null,
      });
      void this.pump();
    } else if (state === 'interrupted') {
      const current = this.jobs.get(jobId);
      if (!current || isTerminal(current.state)) return;
      let reason = delta.error?.current;
      if (!reason)
        [{ error: reason } = { error: undefined }] = await ext.downloads.search({ id: delta.id });
      const description = describeInterruptReason(reason ?? 'FAILED');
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
      void this.pump();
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
        this.apply(job.id, {
          type: 'fail',
          error: event.error,
          retryable: event.code === 'network' && this.deps.settings().downloads.maxRetries > 0,
        });
        void this.pump();
        break;
    }
  }

  async pump(): Promise<void> {
    if (this.pumping) {
      this.repump = true;
      return;
    }
    this.pumping = true;
    try {
      do {
        this.repump = false;
        const now = this.deps.now();
        const eligible = [...this.jobs.values()].filter(
          (job) => job.state !== 'queued' || (this.cooldown.get(job.id) ?? 0) <= now,
        );
        for (const id of jobsToStart(eligible, this.deps.settings().downloads.maxConcurrent)) {
          await this.startJob(id);
        }
      } while (this.repump);
    } finally {
      this.pumping = false;
    }
  }

  private async startJob(jobId: string): Promise<void> {
    const job = this.apply(jobId, { type: 'start' });
    if (job?.state !== 'starting') return;
    if (job.kind === 'stream') {
      try {
        await this.deps.streams.start(job);
        this.apply(jobId, { type: 'started' });
      } catch (error) {
        this.apply(jobId, { type: 'fail', error: lastErrorMessage(error), retryable: false });
      }
      return;
    }

    const lastId = job.browserDownloadIds.at(-1);
    if (lastId != null) {
      const [previous] = await ext.downloads.search({ id: lastId });
      if (previous?.state === 'interrupted' && previous.canResume) {
        try {
          await ext.downloads.resume(lastId);
          this.apply(jobId, { type: 'started' });
          return;
        } catch {
          // Fall back to a fresh download.
        }
      }
    }

    try {
      const browserId = await this.startBrowserDownload(job);
      if (browserId === 'timeout') {
        this.apply(jobId, {
          type: 'fail',
          error: 'The browser did not start the download.',
          retryable: true,
        });
        return;
      }
      this.browserIndex.set(browserId, jobId);
      this.apply(jobId, { type: 'started', browserDownloadId: browserId });
      await this.syncBrowserItem(browserId);
    } catch (error) {
      this.apply(jobId, {
        type: 'fail',
        error: `The browser refused the download: ${lastErrorMessage(error)}`,
        retryable: false,
      });
    }
  }

  /**
   * Asks the browser to start a download. If the browser has not started it
   * after START_TIMEOUT_MS the attempt is abandoned (and retried by the queue);
   * should the browser start it later anyway, that orphan is cancelled so it
   * cannot duplicate the retry. "Download as" is exempt: the browser waits for
   * the user's save dialog for as long as they take.
   */
  private async startBrowserDownload(job: DownloadJob): Promise<number | 'timeout'> {
    const request = ext.downloads.download({
      url: job.url,
      filename: job.filename,
      conflictAction: 'uniquify',
      saveAs: job.saveAs,
    });
    if (job.saveAs) return request;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), START_TIMEOUT_MS);
    });
    const outcome = await Promise.race([request, timeout]);
    clearTimeout(timer);
    if (outcome === 'timeout') {
      request.then(
        (lateId) => {
          void ext.downloads.cancel(lateId).catch(() => undefined);
          void ext.downloads.erase({ id: lateId }).catch(() => undefined);
        },
        () => undefined,
      );
    }
    return outcome;
  }

  private async saveStreamOutputs(
    job: DownloadJob,
    outputs: Extract<OffscreenEvent, { type: 'stream/ready' }>['outputs'],
  ): Promise<void> {
    const base = job.filename.replace(/\.[a-z0-9]{1,5}$/i, '');
    const saved: StreamJobOutput[] = [];
    for (const [index, output] of outputs.entries()) {
      const suffix =
        output.role === 'audio' && outputs.length > 1
          ? ' (audio)'
          : output.role === 'subtitle'
            ? ' (subtitles)'
            : '';
      const filename = sanitizePath(`${base}${suffix}.${output.extension}`);
      try {
        const browserId = await ext.downloads.download({
          url: output.blobUrl,
          filename,
          conflictAction: 'uniquify',
          saveAs: job.saveAs && index === 0,
        });
        this.browserIndex.set(browserId, job.id);
        saved.push({
          role: output.role,
          filename,
          browserDownloadId: browserId,
          bytes: output.bytes,
        });
      } catch (error) {
        this.apply(job.id, {
          type: 'fail',
          error: `Could not save the assembled file: ${lastErrorMessage(error)}`,
          retryable: false,
        });
        return;
      }
    }
    const current = this.jobs.get(job.id);
    if (!current?.stream) return;
    this.patch(job.id, {
      browserDownloadIds: [
        ...current.browserDownloadIds,
        ...saved.flatMap((output) =>
          output.browserDownloadId != null ? [output.browserDownloadId] : [],
        ),
      ],
      stream: { ...current.stream, phase: 'saving', outputs: saved },
      totalBytes: saved.reduce((sum, output) => sum + output.bytes, 0),
    });
    for (const output of saved) {
      if (output.browserDownloadId != null) await this.syncBrowserItem(output.browserDownloadId);
    }
  }

  private async onStreamOutputChanged(job: DownloadJob, delta: DownloadDelta): Promise<void> {
    const state = delta.state?.current;
    if (state === 'complete') {
      const done = this.completedOutputs.get(job.id) ?? new Set<number>();
      done.add(delta.id);
      this.completedOutputs.set(job.id, done);
      const outputs = job.stream?.outputs ?? [];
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
      void this.pump();
    } else if (state === 'interrupted') {
      const description = describeInterruptReason(delta.error?.current ?? 'FAILED');
      if (description.cancelled) await this.cancel(job);
      else this.apply(job.id, { type: 'fail', error: description.message, retryable: false });
    }
  }

  private async cancel(job: DownloadJob): Promise<void> {
    this.apply(job.id, { type: 'cancel' });
    if (job.kind === 'stream') await this.deps.streams.cancel(job.id).catch(() => undefined);
    for (const id of job.browserDownloadIds) {
      const [item] = await ext.downloads.search({ id }).catch(() => []);
      if (item?.state === 'in_progress') await ext.downloads.cancel(id).catch(() => undefined);
    }
    void this.pump();
  }

  private async reconcile(): Promise<void> {
    for (const job of [...this.jobs.values()]) {
      if (isTerminal(job.state) || job.state === 'queued') continue;
      if (job.kind === 'stream') {
        const outputs = job.stream?.outputs ?? [];
        if (outputs.length > 0) {
          for (const output of outputs) {
            if (output.browserDownloadId != null)
              await this.syncBrowserItem(output.browserDownloadId);
          }
        } else if (!(await this.deps.streams.isActive(job.id).catch(() => false))) {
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
    if (!item) return;
    await this.onBrowserDownloadChanged({
      id: browserId,
      state: { current: item.state },
      paused: { current: item.paused },
      ...(item.error ? { error: { current: item.error } } : {}),
      ...(item.filename ? { filename: { current: item.filename } } : {}),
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
      void this.pump();
    }, delay);
  }

  private async finalize(job: DownloadJob): Promise<void> {
    if (this.finalized.has(job.id)) return;
    this.finalized.add(job.id);
    const settings = this.deps.settings();
    try {
      if (!job.incognito && settings.privacy.historyRetentionDays > 0) {
        await this.deps.recordHistory(historyEntryFromJob(job));
      }
      if (job.state === 'completed') {
        if (!job.incognito && settings.creator.addToInventory) {
          await this.deps.recordInventory(inventoryItemFromJob(job, settings));
        }
        if (settings.downloads.notifyOnComplete) await this.deps.notifyComplete(job);
      }
    } catch (error) {
      console.warn('MediaGrab: could not record a finished download', error);
    }
    if (job.kind === 'stream') await this.deps.streams.release(job.id).catch(() => undefined);
  }

  private trim(): void {
    if (this.jobs.size <= MAX_KEPT_JOBS) return;
    const finished = [...this.jobs.values()]
      .filter((job) => isTerminal(job.state))
      .sort((a, b) => a.createdAt - b.createdAt);
    while (this.jobs.size > MAX_KEPT_JOBS && finished.length > 0) {
      const oldest = finished.shift();
      if (oldest) this.jobs.delete(oldest.id);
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
      if (!item || item.state !== 'in_progress') continue;
      this.apply(job.id, {
        type: 'progress',
        bytesReceived: item.bytesReceived,
        totalBytes: item.totalBytes > 0 ? item.totalBytes : null,
      });
    }
  }
}
