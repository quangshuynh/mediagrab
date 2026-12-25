import { describe, expect, it } from 'vitest';
import { jobsToStart } from './queue';
import type { DownloadJob, DownloadState } from './types';

function job(id: string, state: DownloadState, createdAt: number): DownloadJob {
  return {
    id,
    kind: 'direct',
    state,
    url: `https://cdn.test/${id}.mp4`,
    filename: `${id}.mp4`,
    finalPath: null,
    saveAs: false,
    browserDownloadIds: [],
    bytesReceived: 0,
    totalBytes: null,
    speed: null,
    eta: null,
    lastProgressAt: null,
    attempts: 0,
    maxAttempts: 3,
    error: null,
    missingAccess: null,
    createdAt,
    startedAt: null,
    finishedAt: null,
    media: null,
    stream: null,
    incognito: false,
  };
}

describe('jobsToStart', () => {
  it('starts the oldest queued jobs up to the concurrency limit', () => {
    const jobs = [job('c', 'queued', 3), job('a', 'queued', 1), job('b', 'queued', 2)];
    expect(jobsToStart(jobs, 2)).toEqual(['a', 'b']);
  });

  it('counts starting and downloading jobs against the limit', () => {
    const jobs = [job('a', 'downloading', 1), job('b', 'starting', 2), job('c', 'queued', 3)];
    expect(jobsToStart(jobs, 2)).toEqual([]);
    expect(jobsToStart(jobs, 3)).toEqual(['c']);
  });

  it('does not count paused jobs against the limit', () => {
    const jobs = [job('a', 'paused', 1), job('b', 'queued', 2)];
    expect(jobsToStart(jobs, 1)).toEqual(['b']);
  });

  it('treats a limit below one as one', () => {
    expect(jobsToStart([job('a', 'queued', 1), job('b', 'queued', 2)], 0)).toEqual(['a']);
  });
});
