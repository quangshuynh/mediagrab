import { describe, expect, it } from 'vitest';
import { createJob, isActive, isTerminal, transition } from './state';
import type { DownloadJob } from './types';

function job(overrides: Partial<DownloadJob> = {}): DownloadJob {
  return {
    ...createJob({
      id: 'j1',
      kind: 'direct',
      url: 'https://cdn.test/clip.mp4',
      filename: 'MediaGrab/clip.mp4',
      saveAs: false,
      maxAttempts: 3,
      media: null,
      incognito: false,
      now: 1000,
    }),
    ...overrides,
  };
}

describe('transition', () => {
  it('moves through the happy path queued -> starting -> downloading -> completed', () => {
    let current = job();
    current = transition(current, { type: 'start' }, 1100);
    expect(current.state).toBe('starting');
    expect(current.attempts).toBe(1);
    current = transition(current, { type: 'started', browserDownloadId: 42 }, 1200);
    expect(current).toMatchObject({
      state: 'downloading',
      browserDownloadIds: [42],
      startedAt: 1200,
    });
    current = transition(
      current,
      { type: 'complete', finalPath: 'C:/Downloads/MediaGrab/clip.mp4', totalBytes: 500 },
      2000,
    );
    expect(current).toMatchObject({
      state: 'completed',
      finishedAt: 2000,
      bytesReceived: 500,
      finalPath: 'C:/Downloads/MediaGrab/clip.mp4',
      error: null,
    });
  });

  it('does not keep the data of a saved file that was written into its page', () => {
    const saved = (url: string) =>
      transition(job({ state: 'downloading', url }), { type: 'complete' }, 2000).url;
    expect(saved('data:image/png;base64,iVBORw0KGgo=')).toBe('data:image/png,');
    expect(saved('https://cdn.test/a.png?data:x;y')).toBe('https://cdn.test/a.png?data:x;y');
  });

  it('computes speed and remaining time from progress samples', () => {
    let current = job({ state: 'downloading', lastProgressAt: 1000, bytesReceived: 0 });
    current = transition(
      current,
      { type: 'progress', bytesReceived: 1_000_000, totalBytes: 3_000_000 },
      2000,
    );
    expect(current.speed).toBe(1_000_000);
    expect(current.eta).toBe(2);
  });

  it('smooths speed across samples', () => {
    let current = job({ state: 'downloading', lastProgressAt: 0, bytesReceived: 0, speed: 1000 });
    current = transition(
      current,
      { type: 'progress', bytesReceived: 2000, totalBytes: null },
      1000,
    );
    // 0.3 * 2000 + 0.7 * 1000
    expect(current.speed).toBe(1300);
    expect(current.eta).toBeNull();
  });

  it('re-queues a retryable failure while attempts remain', () => {
    const current = transition(
      job({ state: 'downloading', attempts: 1 }),
      { type: 'fail', error: 'NETWORK_FAILED', retryable: true },
      3000,
    );
    expect(current).toMatchObject({ state: 'queued', error: 'NETWORK_FAILED' });
  });

  it('fails permanently once attempts are exhausted', () => {
    const current = transition(
      job({ state: 'downloading', attempts: 3 }),
      { type: 'fail', error: 'NETWORK_FAILED', retryable: true },
      3000,
    );
    expect(current).toMatchObject({ state: 'failed', finishedAt: 3000 });
  });

  it('fails immediately for non-retryable errors', () => {
    const current = transition(
      job({ state: 'downloading', attempts: 1 }),
      { type: 'fail', error: 'SERVER_FORBIDDEN', retryable: false },
      3000,
    );
    expect(current.state).toBe('failed');
  });

  it('supports pause and resume of an active download', () => {
    const paused = transition(job({ state: 'downloading' }), { type: 'pause' }, 1);
    expect(paused.state).toBe('paused');
    expect(transition(paused, { type: 'resume' }, 2).state).toBe('downloading');
  });

  it('lets the user retry a failed or cancelled job with a fresh attempt budget', () => {
    const retried = transition(
      job({ state: 'failed', attempts: 3, error: 'x', finishedAt: 5 }),
      { type: 'retry' },
      10,
    );
    expect(retried).toMatchObject({ state: 'queued', attempts: 0, error: null, finishedAt: null });
  });

  it('cancels any non-terminal job', () => {
    for (const state of ['queued', 'starting', 'downloading', 'paused'] as const) {
      expect(transition(job({ state }), { type: 'cancel' }, 9).state).toBe('cancelled');
    }
  });

  it('ignores events that are invalid for the current state', () => {
    const completed = job({ state: 'completed' });
    expect(transition(completed, { type: 'pause' }, 1)).toBe(completed);
    expect(transition(completed, { type: 'cancel' }, 1)).toBe(completed);
    const queued = job();
    expect(transition(queued, { type: 'resume' }, 1)).toBe(queued);
  });
});

describe('state predicates', () => {
  it('classifies active and terminal states', () => {
    expect(isActive('downloading')).toBe(true);
    expect(isActive('starting')).toBe(true);
    expect(isActive('paused')).toBe(false);
    expect(isTerminal('completed')).toBe(true);
    expect(isTerminal('failed')).toBe(true);
    expect(isTerminal('queued')).toBe(false);
  });
});
