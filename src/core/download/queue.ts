import { isActive } from './state';
import type { DownloadJob } from './types';

/**
 * Returns the ids of queued jobs that may start now, oldest first, without
 * exceeding the concurrency limit. Paused jobs do not occupy a slot.
 */
export function jobsToStart(jobs: DownloadJob[], maxConcurrent: number): string[] {
  const limit = Math.max(1, Math.floor(maxConcurrent));
  const slots = limit - jobs.filter((job) => isActive(job.state)).length;
  if (slots <= 0) return [];
  return jobs
    .filter((job) => job.state === 'queued')
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, slots)
    .map((job) => job.id);
}
