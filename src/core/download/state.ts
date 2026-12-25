import type { DownloadEvent, DownloadJob, DownloadMediaInfo, DownloadState } from './types';

/**
 * Download job state machine.
 *
 *   queued -> starting -> downloading -> completed
 *                 |            |  ^
 *                 |            v  |
 *                 |          paused
 *                 v            v
 *          (retryable fail: back to queued while attempts remain) / failed
 *   any non-terminal state -> cancelled;  failed/cancelled -> queued (retry)
 *
 * Invalid events return the job unchanged (same reference).
 */

export interface NewJob {
  id: string;
  kind: DownloadJob['kind'];
  url: string;
  filename: string;
  saveAs: boolean;
  maxAttempts: number;
  media: DownloadMediaInfo | null;
  incognito: boolean;
  now: number;
}

const ACTIVE_STATES: ReadonlySet<DownloadState> = new Set(['starting', 'downloading']);
const TERMINAL_STATES: ReadonlySet<DownloadState> = new Set(['completed', 'failed', 'cancelled']);
const SPEED_SMOOTHING = 0.3;

export function isActive(state: DownloadState): boolean {
  return ACTIVE_STATES.has(state);
}

export function isTerminal(state: DownloadState): boolean {
  return TERMINAL_STATES.has(state);
}

export function createJob(input: NewJob): DownloadJob {
  return {
    id: input.id,
    kind: input.kind,
    state: 'queued',
    url: input.url,
    filename: input.filename,
    finalPath: null,
    saveAs: input.saveAs,
    browserDownloadIds: [],
    bytesReceived: 0,
    totalBytes: null,
    speed: null,
    eta: null,
    lastProgressAt: null,
    attempts: 0,
    maxAttempts: Math.max(1, input.maxAttempts),
    error: null,
    missingAccess: null,
    createdAt: input.now,
    startedAt: null,
    finishedAt: null,
    media: input.media,
    stream: null,
    incognito: input.incognito,
  };
}

export function transition(job: DownloadJob, event: DownloadEvent, now: number): DownloadJob {
  switch (event.type) {
    case 'start':
      if (job.state !== 'queued') return job;
      return { ...job, state: 'starting', attempts: job.attempts + 1, speed: null, eta: null };

    case 'started':
      if (job.state !== 'starting') return job;
      return {
        ...job,
        state: 'downloading',
        browserDownloadIds:
          event.browserDownloadId != null
            ? [...job.browserDownloadIds, event.browserDownloadId]
            : job.browserDownloadIds,
        startedAt: job.startedAt ?? now,
        lastProgressAt: now,
        error: null,
      };

    case 'progress': {
      if (job.state !== 'downloading' && job.state !== 'paused') return job;
      const elapsedSeconds = job.lastProgressAt != null ? (now - job.lastProgressAt) / 1000 : 0;
      const delta = event.bytesReceived - job.bytesReceived;
      let speed = job.speed;
      if (job.state === 'downloading' && elapsedSeconds > 0 && delta >= 0) {
        const instant = delta / elapsedSeconds;
        speed = Math.round(
          job.speed == null
            ? instant
            : SPEED_SMOOTHING * instant + (1 - SPEED_SMOOTHING) * job.speed,
        );
      }
      const totalBytes = event.totalBytes ?? job.totalBytes;
      const eta =
        speed != null && speed > 0 && totalBytes != null
          ? Math.max(0, (totalBytes - event.bytesReceived) / speed)
          : null;
      return {
        ...job,
        bytesReceived: event.bytesReceived,
        totalBytes,
        speed,
        eta,
        lastProgressAt: now,
      };
    }

    case 'pause':
      if (job.state !== 'downloading') return job;
      return { ...job, state: 'paused', speed: null, eta: null };

    case 'resume':
      if (job.state !== 'paused') return job;
      return { ...job, state: 'downloading', lastProgressAt: now };

    case 'complete': {
      if (job.state !== 'downloading' && job.state !== 'starting' && job.state !== 'paused') {
        return job;
      }
      const totalBytes = event.totalBytes ?? job.totalBytes;
      return {
        ...job,
        state: 'completed',
        bytesReceived: totalBytes ?? job.bytesReceived,
        totalBytes,
        finalPath: event.finalPath ?? job.finalPath,
        // A file that was written into its page is all in its address. It is on disk now.
        url: job.url.replace(/^(data:[^;,]*).*$/is, '$1,'),
        finishedAt: now,
        error: null,
        speed: null,
        eta: null,
      };
    }

    case 'fail':
      if (isTerminal(job.state)) return job;
      if (event.retryable && job.attempts < job.maxAttempts) {
        return { ...job, state: 'queued', error: event.error, speed: null, eta: null };
      }
      return {
        ...job,
        state: 'failed',
        error: event.error,
        missingAccess: event.missingAccess ?? null,
        finishedAt: now,
        speed: null,
        eta: null,
      };

    case 'cancel':
      if (isTerminal(job.state)) return job;
      return { ...job, state: 'cancelled', finishedAt: now, speed: null, eta: null };

    case 'retry':
      if (job.state !== 'failed' && job.state !== 'cancelled') return job;
      return {
        ...job,
        state: 'queued',
        attempts: 0,
        error: null,
        missingAccess: null,
        finishedAt: null,
        bytesReceived: 0,
        speed: null,
        eta: null,
      };
  }
}
