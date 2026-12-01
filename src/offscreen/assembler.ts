import type { OffscreenEvent, OffscreenRequest } from '../core/offscreen-protocol';
import { parseDashManifest, planDashRepresentation } from '../core/streaming/dash';
import { parseHlsPlaylist, planHlsMedia, StreamError } from '../core/streaming/hls';
import { outputMime, type SegmentPlan } from '../core/streaming/plan';
import { mergeWebVttSegments } from '../core/streaming/webvtt';
import { ext } from '../platform/browser';
import { fetchManifest, fetchSegment, fetchSegmentText } from './fetching';

/**
 * Assembles HLS/DASH tracks into files without holding them in memory:
 * segments are fetched a few at a time and appended in order to a file in the
 * origin-private file system (on disk). The finished file is exposed as a
 * blob URL backed by that file, which the service worker passes to the
 * downloads API. Temporary files are deleted after the download completes,
 * on cancellation, and on the next start-up.
 *
 * Joining is a byte-level concatenation, which is valid for MPEG-TS and for
 * fragmented MP4 (init segment + media segments). Separate audio and video
 * tracks are saved as separate files; combining them needs a muxer.
 */

const DIRECTORY = 'mediagrab-streams';
const CONCURRENCY = 4;
const PROGRESS_INTERVAL_MS = 250;

type StartRequest = Extract<OffscreenRequest, { type: 'start' }>;
type Role = 'video' | 'audio' | 'subtitle' | 'muxed';

interface JobState {
  controller: AbortController;
  files: string[];
  blobUrls: string[];
  running: boolean;
}

interface PlannedTrack {
  role: Role;
  plan: SegmentPlan;
}

async function directory(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(DIRECTORY, { create: true });
}

function emit(event: OffscreenEvent): void {
  void ext.runtime.sendMessage(event).catch(() => undefined);
}

export class StreamAssembler {
  private readonly jobs = new Map<string, JobState>();

  /** Removes temporary files left behind by a previous session. */
  async cleanUpLeftovers(): Promise<void> {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(DIRECTORY, { recursive: true }).catch(() => undefined);
  }

  status(): { activeJobs: string[]; heldOutputs: number } {
    return {
      activeJobs: [...this.jobs].filter(([, job]) => job.running).map(([id]) => id),
      heldOutputs: [...this.jobs.values()].reduce((sum, job) => sum + job.blobUrls.length, 0),
    };
  }

  start(request: StartRequest): void {
    if (this.jobs.has(request.jobId)) void this.release(request.jobId);
    const job: JobState = {
      controller: new AbortController(),
      files: [],
      blobUrls: [],
      running: true,
    };
    this.jobs.set(request.jobId, job);
    this.run(request, job)
      .then((outputs) => {
        job.running = false;
        emit({ target: 'background', type: 'stream/ready', jobId: request.jobId, outputs });
      })
      .catch(async (error: unknown) => {
        job.running = false;
        await this.release(request.jobId);
        if (job.controller.signal.aborted) return;
        const failure =
          error instanceof StreamError
            ? error
            : new StreamError(error instanceof Error ? error.message : 'The download failed.');
        emit({
          target: 'background',
          type: 'stream/failed',
          jobId: request.jobId,
          error: failure.message,
          code: failure.code,
        });
      });
  }

  async cancel(jobId: string): Promise<void> {
    this.jobs.get(jobId)?.controller.abort();
    await this.release(jobId);
  }

  async release(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job) return;
    this.jobs.delete(jobId);
    for (const url of job.blobUrls) URL.revokeObjectURL(url);
    const folder = await directory();
    for (const name of job.files) await folder.removeEntry(name).catch(() => undefined);
  }

  private async plan(request: StartRequest, signal: AbortSignal): Promise<PlannedTrack[]> {
    const tracks: PlannedTrack[] = [];
    if (request.protocol === 'dash') {
      const manifest = await fetchManifest(request.manifestUrl, signal);
      const parsed = parseDashManifest(manifest.text, manifest.url);
      if (request.videoUri) {
        tracks.push({ role: 'video', plan: planDashRepresentation(parsed, request.videoUri) });
      }
      if (request.audioUri) {
        tracks.push({ role: 'audio', plan: planDashRepresentation(parsed, request.audioUri) });
      }
      if (request.subtitleUri) {
        tracks.push({
          role: 'subtitle',
          plan: planDashRepresentation(parsed, request.subtitleUri),
        });
      }
    } else {
      const load = async (uri: string, role: 'video' | 'audio' | 'subtitle') => {
        const playlist = await fetchManifest(uri, signal);
        return planHlsMedia(parseHlsPlaylist(playlist.text, playlist.url), role, request.bitrate);
      };
      if (request.videoUri) {
        tracks.push({
          role: request.audioUri ? 'video' : 'muxed',
          plan: await load(request.videoUri, 'video'),
        });
      }
      if (request.audioUri)
        tracks.push({ role: 'audio', plan: await load(request.audioUri, 'audio') });
      if (request.subtitleUri) {
        tracks.push({ role: 'subtitle', plan: await load(request.subtitleUri, 'subtitle') });
      }
    }
    if (tracks.length === 0) throw new StreamError('No track was selected.', 'empty');
    if (tracks.length === 1 && tracks[0]?.role === 'video') tracks[0].role = 'muxed';
    return tracks;
  }

  private async run(request: StartRequest, job: JobState) {
    const { signal } = job.controller;
    const tracks = await this.plan(request, signal);
    const segmentsTotal = tracks.reduce(
      (sum, track) => sum + track.plan.segments.length + (track.plan.init ? 1 : 0),
      0,
    );
    const estimates = tracks.map((track) => track.plan.estimatedSize);
    const estimatedTotal = estimates.every((value) => value != null)
      ? estimates.reduce<number>((sum, value) => sum + (value ?? 0), 0)
      : null;

    const { quota = 0, usage = 0 } = await navigator.storage.estimate();
    if (estimatedTotal != null && quota > 0 && estimatedTotal * 1.1 > quota - usage) {
      throw new StreamError(
        'There is not enough free browser storage to assemble this stream.',
        'unsupported',
      );
    }

    let segmentsDone = 0;
    let bytes = 0;
    let lastProgress = 0;
    const progress = (force = false) => {
      const now = performance.now();
      if (!force && now - lastProgress < PROGRESS_INTERVAL_MS) return;
      lastProgress = now;
      emit({
        target: 'background',
        type: 'stream/progress',
        jobId: request.jobId,
        phase: 'fetching',
        segmentsDone,
        segmentsTotal,
        bytes,
        estimatedTotal,
      });
    };
    progress(true);

    const folder = await directory();
    const outputs: Array<{ role: Role; extension: string; blobUrl: string; bytes: number }> = [];
    for (const [index, track] of tracks.entries()) {
      const name = `${request.jobId}-${index}.${track.plan.extension}`;
      job.files.push(name);
      const handle = await folder.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      try {
        if (track.plan.container === 'vtt') {
          const texts: string[] = [];
          for (const segment of track.plan.segments) {
            texts.push(await fetchSegmentText(segment, signal));
            segmentsDone += 1;
            progress();
          }
          const merged = new TextEncoder().encode(mergeWebVttSegments(texts));
          await writable.write(merged);
          bytes += merged.byteLength;
        } else {
          await this.writeSegments(track.plan, writable, signal, (written) => {
            segmentsDone += 1;
            bytes += written;
            progress();
          });
        }
        await writable.close();
      } catch (error) {
        await writable.abort().catch(() => undefined);
        throw error;
      }
      const file = await handle.getFile();
      if (file.size === 0) throw new StreamError('The assembled file is empty.', 'empty');
      await assertContainer(file, track.plan);
      // slice() re-labels the file-backed data with the right type without copying it.
      const blobUrl = URL.createObjectURL(
        file.slice(0, file.size, outputMime(track.plan, track.role)),
      );
      job.blobUrls.push(blobUrl);
      outputs.push({
        role: track.role,
        extension: track.plan.extension,
        blobUrl,
        bytes: file.size,
      });
    }
    progress(true);
    return outputs;
  }

  /** Fetches segments with bounded concurrency and appends them strictly in order. */
  private writeSegments(
    plan: SegmentPlan,
    writable: FileSystemWritableFileStream,
    signal: AbortSignal,
    onWritten: (bytes: number) => void,
  ): Promise<void> {
    const refs = plan.init ? [plan.init, ...plan.segments] : plan.segments;
    const ready = new Map<number, Uint8Array<ArrayBuffer>>();
    let nextFetch = 0;
    let nextWrite = 0;
    let active = 0;
    let writing = Promise.resolve();
    let failed = false;

    return new Promise<void>((resolve, reject) => {
      const fail = (error: unknown) => {
        if (failed) return;
        failed = true;
        reject(error instanceof Error ? error : new StreamError('The download failed.'));
      };
      const drain = async () => {
        while (ready.has(nextWrite)) {
          const chunk = ready.get(nextWrite);
          ready.delete(nextWrite);
          if (chunk) {
            await writable.write(chunk);
            onWritten(chunk.byteLength);
          }
          nextWrite += 1;
        }
        if (nextWrite === refs.length) resolve();
      };
      const launch = () => {
        // Back-pressure: never hold more than a few completed segments in memory.
        while (
          !failed &&
          active < CONCURRENCY &&
          nextFetch < refs.length &&
          ready.size < CONCURRENCY * 2
        ) {
          const index = nextFetch++;
          const ref = refs[index];
          if (!ref) continue;
          active += 1;
          fetchSegment(ref, signal)
            .then((chunk) => {
              active -= 1;
              ready.set(index, chunk);
              writing = writing.then(drain).then(launch).catch(fail);
            })
            .catch(fail);
        }
      };
      if (refs.length === 0) resolve();
      else launch();
    });
  }
}

/** Sanity-checks the first bytes so an HTML error page is never saved as video. */
async function assertContainer(file: File, plan: SegmentPlan): Promise<void> {
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const ascii = (start: number, end: number) => String.fromCharCode(...head.slice(start, end));
  let valid = true;
  if (plan.container === 'ts') valid = head[0] === 0x47;
  else if (plan.container === 'fmp4')
    valid = ['ftyp', 'styp', 'moof', 'sidx', 'moov'].includes(ascii(4, 8));
  else if (plan.container === 'webm')
    valid = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
  else if (plan.container === 'vtt') valid = ascii(0, 6) === 'WEBVTT';
  if (!valid) {
    throw new StreamError(
      'The server returned data that is not a valid media segment, so nothing was saved.',
      'invalid',
    );
  }
}
