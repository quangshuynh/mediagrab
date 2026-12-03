import { FragmentedSource } from '../core/mp4/fragmented';
import type { Mp4TrackKind } from '../core/mp4/muxer';
import { inspectMp4, remuxToMp4 } from '../core/mp4/remux';
import type { ChunkSource } from '../core/mp4/source';
import { TsSource } from '../core/mp4/ts';
import type { OffscreenEvent, OffscreenRequest } from '../core/offscreen-protocol';
import { parseDashManifest, planDashRepresentation } from '../core/streaming/dash';
import { parseHlsPlaylist, planHlsMedia, StreamError } from '../core/streaming/hls';
import { outputMime, remuxable, type SegmentPlan } from '../core/streaming/plan';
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
 * Segments are first joined byte for byte, which is valid for MPEG-TS and for
 * fragmented MP4 (init segment + media segments). Then, when the codecs allow
 * it, a second local pass copies the samples into one standard MP4 file: a
 * transport stream with H.264 and AAC, or separate fragmented MP4 video and
 * audio tracks. Nothing is re-encoded. When that is not possible the joined
 * files are delivered as they are, so a download never fails or degrades
 * because of the conversion.
 */

const DIRECTORY = 'mediagrab-streams';
const CONCURRENCY = 4;
const PROGRESS_INTERVAL_MS = 250;

type StartRequest = Extract<OffscreenRequest, { type: 'start' }>;
type Role = 'video' | 'audio' | 'subtitle' | 'muxed';
type Phase = Extract<OffscreenEvent, { type: 'stream/progress' }>['phase'];

interface Output {
  role: Role;
  extension: string;
  blobUrl: string;
  bytes: number;
}

/** A track joined into a temporary file. */
interface JoinedTrack {
  role: Role;
  plan: SegmentPlan;
  name: string;
  file: File;
  /** Byte offset where each segment starts. */
  segmentStarts: number[];
  /** Byte offsets of segments that start a new timeline. */
  breaks: number[];
}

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
    const progress = (
      force = false,
      phase: Phase = 'fetching',
      done = bytes,
      total = estimatedTotal,
    ) => {
      const now = performance.now();
      if (!force && now - lastProgress < PROGRESS_INTERVAL_MS) return;
      lastProgress = now;
      emit({
        target: 'background',
        type: 'stream/progress',
        jobId: request.jobId,
        phase,
        segmentsDone,
        segmentsTotal,
        bytes: done,
        estimatedTotal: total,
      });
    };
    progress(true);

    const folder = await directory();
    const joined: JoinedTrack[] = [];
    for (const [index, track] of tracks.entries()) {
      const name = `${request.jobId}-${index}.${track.plan.extension}`;
      job.files.push(name);
      const handle = await folder.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      let layout: { segmentStarts: number[]; breaks: number[] } = { segmentStarts: [], breaks: [] };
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
          layout = await this.writeSegments(track.plan, writable, signal, (written) => {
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
      joined.push({ ...track, name, file, ...layout });
    }
    progress(true);

    const media = joined.filter((track) => track.role !== 'subtitle');
    const subtitles = joined.filter((track) => track.role === 'subtitle');
    let mediaOutputs: Output[] | null = null;
    if (remuxable(media.map((track) => track.plan.container)) && (await hasRoomFor(media))) {
      const total = media.reduce((sum, track) => sum + track.file.size, 0);
      progress(true, 'converting', 0, total);
      try {
        mediaOutputs = [
          await this.remux(media, request.jobId, job, folder, signal, (read) =>
            progress(false, 'converting', read, total),
          ),
        ];
        progress(true, 'converting', total, total);
      } catch (error) {
        if (signal.aborted) throw error;
        // The joined files are complete and valid as they are: deliver them instead.
      }
    }
    if (mediaOutputs) {
      for (const track of media) await this.removeFile(job, folder, track.name);
    }
    const outputs: Output[] = [];
    for (const track of mediaOutputs ? subtitles : joined) {
      // slice() re-labels the file-backed data with the right type without copying it.
      const blobUrl = URL.createObjectURL(
        track.file.slice(0, track.file.size, outputMime(track.plan, track.role)),
      );
      job.blobUrls.push(blobUrl);
      outputs.push({
        role: track.role,
        extension: track.plan.extension,
        blobUrl,
        bytes: track.file.size,
      });
    }
    return [...(mediaOutputs ?? []), ...outputs];
  }

  /** Copies the joined tracks' samples into one MP4 file. */
  private async remux(
    media: JoinedTrack[],
    jobId: string,
    job: JobState,
    folder: FileSystemDirectoryHandle,
    signal: AbortSignal,
    onProgress: (bytesRead: number) => void,
  ): Promise<Output> {
    const separate = media.length > 1;
    const sources: ChunkSource[] = media.map((track) => {
      // With separate tracks, each file supplies only its own kind.
      const kinds: Mp4TrackKind[] | undefined = separate
        ? [track.role === 'audio' ? 'audio' : 'video']
        : undefined;
      return track.plan.container === 'ts'
        ? new TsSource(track.file, { breaks: track.breaks, kinds })
        : new FragmentedSource(track.file, { segmentStarts: track.segmentStarts, kinds });
    });
    const name = `${jobId}-joined.mp4`;
    job.files.push(name);
    try {
      const handle = await folder.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      let kinds: Mp4TrackKind[];
      try {
        ({ kinds } = await remuxToMp4(
          sources,
          {
            write: (data) => writable.write(data),
            writeAt: (position, data) => writable.write({ type: 'write', position, data }),
          },
          { signal, onProgress },
        ));
        await writable.close();
      } catch (error) {
        await writable.abort().catch(() => undefined);
        throw error;
      }
      const file = await handle.getFile();
      // Never deliver a file whose structure does not hold together.
      await inspectMp4(file);
      const audioOnly = !kinds.includes('video');
      const blobUrl = URL.createObjectURL(
        file.slice(0, file.size, audioOnly ? 'audio/mp4' : 'video/mp4'),
      );
      job.blobUrls.push(blobUrl);
      return {
        role: audioOnly ? 'audio' : kinds.includes('audio') ? 'muxed' : 'video',
        extension: audioOnly ? 'm4a' : 'mp4',
        blobUrl,
        bytes: file.size,
      };
    } catch (error) {
      await this.removeFile(job, folder, name);
      throw error;
    }
  }

  private async removeFile(
    job: JobState,
    folder: FileSystemDirectoryHandle,
    name: string,
  ): Promise<void> {
    await folder.removeEntry(name).catch(() => undefined);
    job.files = job.files.filter((entry) => entry !== name);
  }

  /**
   * Fetches segments with bounded concurrency and appends them strictly in
   * order. Returns where each segment starts in the file, and which of them
   * start a new timeline.
   */
  private writeSegments(
    plan: SegmentPlan,
    writable: FileSystemWritableFileStream,
    signal: AbortSignal,
    onWritten: (bytes: number) => void,
  ): Promise<{ segmentStarts: number[]; breaks: number[] }> {
    const refs = plan.init ? [plan.init, ...plan.segments] : plan.segments;
    const ready = new Map<number, Uint8Array<ArrayBuffer>>();
    const segmentStarts: number[] = [];
    const breaks: number[] = [];
    let offset = 0;
    let nextFetch = 0;
    let nextWrite = 0;
    let active = 0;
    let writing = Promise.resolve();
    let failed = false;

    return new Promise((resolve, reject) => {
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
            segmentStarts.push(offset);
            if (refs[nextWrite]?.discontinuity) breaks.push(offset);
            await writable.write(chunk);
            offset += chunk.byteLength;
            onWritten(chunk.byteLength);
          }
          nextWrite += 1;
        }
        if (nextWrite === refs.length) resolve({ segmentStarts, breaks });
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
      if (refs.length === 0) resolve({ segmentStarts, breaks });
      else launch();
    });
  }
}

/** Whether there is room for one more copy of the joined tracks. */
async function hasRoomFor(tracks: JoinedTrack[]): Promise<boolean> {
  const size = tracks.reduce((sum, track) => sum + track.file.size, 0);
  const { quota = 0, usage = 0 } = await navigator.storage.estimate();
  return quota === 0 || size * 1.05 < quota - usage;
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
