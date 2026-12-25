import { isExpired } from '../core/media/expiry';
import { FragmentedSource } from '../core/mp4/fragmented';
import type { Mp4TrackKind } from '../core/mp4/muxer';
import { inspectMp4, remuxToMp4 } from '../core/mp4/remux';
import type { ChunkSource } from '../core/mp4/source';
import { TsSource } from '../core/mp4/ts';
import {
  STREAM_DIRECTORY,
  type OffscreenEvent,
  type OffscreenRequest,
} from '../core/offscreen-protocol';
import { parseDashManifest, planDashRepresentation } from '../core/streaming/dash';
import { analyzeHls, parseHlsPlaylist, planHlsMedia, StreamError } from '../core/streaming/hls';
import { outputMime, remuxable, type SegmentPlan } from '../core/streaming/plan';
import { expectedBytes, type TrackProgress } from '../core/streaming/progress';
import { mergeWebVttSegments } from '../core/streaming/webvtt';
import { ext } from '../platform/browser';
import { fetchManifest, fetchSegmentText } from './fetching';
import { joinSegments, type SegmentLayout } from './joining';

/**
 * Assembles HLS/DASH tracks into files without holding them in memory:
 * segments are fetched a few at a time and appended in order to a file in the
 * origin-private file system (on disk). The finished file is exposed as a
 * blob URL backed by that file, which the service worker passes to the
 * downloads API. Temporary files are deleted when the download is complete,
 * fails or is cancelled. Those of a browser that was closed in between are
 * deleted when it starts again (see StreamCoordinator) or a document opens.
 *
 * Segments are first joined byte for byte, which is valid for MPEG-TS and for
 * fragmented MP4 (init segment + media segments). Then, when the codecs allow
 * it, a second local pass copies the samples into one standard MP4 file: a
 * transport stream with H.264 and AAC, or separate fragmented MP4 video and
 * audio tracks. Nothing is re-encoded. When that is not possible the joined
 * files are delivered as they are, so a download never fails or degrades
 * because of the conversion.
 */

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
interface JoinedTrack extends SegmentLayout {
  role: Role;
  plan: SegmentPlan;
  name: string;
  file: File;
}

interface JobState {
  controller: AbortController;
  /** Begins the names of this attempt's files, so that attempts never share any. */
  prefix: string;
  files: string[];
  blobUrls: string[];
  running: boolean;
  /** Resolves when the job writes nothing any more. */
  settled: Promise<void>;
}

interface PlannedTrack {
  role: Role;
  plan: SegmentPlan;
}

async function directory(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(STREAM_DIRECTORY, { create: true });
}

async function deleteFiles(job: JobState): Promise<void> {
  if (job.files.length === 0) return;
  const folder = await directory();
  for (const name of job.files) await folder.removeEntry(name).catch(() => undefined);
}

function emit(event: OffscreenEvent): void {
  void ext.runtime.sendMessage(event).catch(() => undefined);
}

export class StreamAssembler {
  private readonly jobs = new Map<string, JobState>();
  /** Files left behind by an earlier document are gone. */
  private readonly cleaned = navigator.storage
    .getDirectory()
    .then((root) => root.removeEntry(STREAM_DIRECTORY, { recursive: true }))
    .catch(() => undefined);

  status(): { activeJobs: string[]; heldOutputs: number } {
    return {
      activeJobs: [...this.jobs].filter(([, job]) => job.running).map(([id]) => id),
      heldOutputs: [...this.jobs.values()].reduce((sum, job) => sum + job.blobUrls.length, 0),
    };
  }

  start(request: StartRequest): void {
    const previous = this.jobs.get(request.jobId);
    if (previous) void this.dispose(previous);
    const job: JobState = {
      controller: new AbortController(),
      prefix: crypto.randomUUID(),
      files: [],
      blobUrls: [],
      running: true,
      settled: Promise.resolve(),
    };
    this.jobs.set(request.jobId, job);
    job.settled = this.work(request, job);
  }

  /** Stops a job if it is still working and deletes its files. */
  async release(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job) return;
    this.jobs.delete(jobId);
    await this.dispose(job);
  }

  private async dispose(job: JobState): Promise<void> {
    job.controller.abort();
    // A file cannot be deleted while it is being written.
    await job.settled;
    for (const url of job.blobUrls) URL.revokeObjectURL(url);
    await deleteFiles(job);
  }

  private async work(request: StartRequest, job: JobState): Promise<void> {
    const { jobId } = request;
    let event: OffscreenEvent;
    try {
      await this.cleaned;
      const outputs = await this.run(request, job);
      event = { target: 'background', type: 'stream/ready', jobId, outputs };
    } catch (error) {
      await deleteFiles(job).catch(() => undefined);
      if (this.jobs.get(jobId) === job) this.jobs.delete(jobId);
      const failure =
        error instanceof StreamError
          ? error
          : new StreamError(error instanceof Error ? error.message : 'The download failed.');
      event = {
        target: 'background',
        type: 'stream/failed',
        jobId,
        error: failure.message,
        code: failure.code,
        request: failure.request,
      };
    }
    job.running = false;
    if (!job.controller.signal.aborted) emit(event);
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
      tracks.push(...(await this.planHls(request, signal)));
    }
    if (tracks.length === 0) throw new StreamError('No track was selected.', 'empty');
    if (tracks.length === 1 && tracks[0]?.role === 'video') tracks[0].role = 'muxed';
    return tracks;
  }

  /**
   * Reads the playlists of the chosen tracks. A service may have signed their
   * addresses for a short while only: when they no longer work, the stream is
   * asked for them once more, as players do.
   */
  private async planHls(request: StartRequest, signal: AbortSignal): Promise<PlannedTrack[]> {
    const chosen = [
      { role: 'video' as const, uri: request.videoUri, id: request.videoId },
      { role: 'audio' as const, uri: request.audioUri, id: request.audioId },
      { role: 'subtitle' as const, uri: request.subtitleUri, id: request.subtitleId },
    ].flatMap(({ uri, ...track }) => (uri == null ? [] : [{ ...track, uri }]));
    const read = async (tracks: typeof chosen) => {
      const planned: PlannedTrack[] = [];
      for (const { role, uri } of tracks) {
        const { text, url } = await fetchManifest(uri, signal);
        const plan = planHlsMedia(parseHlsPlaylist(text, url), role, request.bitrate);
        planned.push({ role: role === 'video' && !request.audioUri ? 'muxed' : role, plan });
      }
      return planned;
    };

    const renewable = chosen.some(({ uri }) => uri !== request.manifestUrl);
    if (!renewable || !chosen.some(({ uri }) => isExpired(uri, Date.now()))) {
      try {
        return await read(chosen);
      } catch (error) {
        if (!renewable || !isTurnedAway(error)) throw error;
      }
    }
    const { text, url } = await fetchManifest(request.manifestUrl, signal);
    const { video, audio, subtitles } = analyzeHls(parseHlsPlaylist(text, url));
    const offered = [...video, ...audio, ...subtitles];
    return read(
      chosen.map((track) => {
        const { uri } = offered.find(({ id }) => id === track.id) ?? {};
        if (uri) return { ...track, uri };
        throw new StreamError(
          'The stream no longer offers the chosen quality. Check it again and choose another.',
        );
      }),
    );
  }

  private async run(request: StartRequest, job: JobState) {
    const { signal } = job.controller;
    const tracks = await this.plan(request, signal);
    const measured = tracks.map(({ plan }): TrackProgress => ({
      estimate: plan.estimatedSize,
      size: null,
      segments: plan.segments.length,
      segmentsDone: 0,
      bytesDone: 0,
    }));
    const segmentsTotal = measured.reduce((sum, track) => sum + track.segments, 0);

    const { quota = 0, usage = 0 } = await navigator.storage.estimate();
    const estimatedTotal = expectedBytes(measured);
    if (estimatedTotal != null && quota > 0 && estimatedTotal * 1.1 > quota - usage) {
      throw new StreamError(
        'There is not enough free browser storage to assemble this stream.',
        'unsupported',
      );
    }

    let bytes = 0;
    let lastProgress = 0;
    const progress = (force = false, phase: Phase = 'fetching', done = bytes, total?: number) => {
      const now = performance.now();
      if (!force && now - lastProgress < PROGRESS_INTERVAL_MS) return;
      lastProgress = now;
      emit({
        target: 'background',
        type: 'stream/progress',
        jobId: request.jobId,
        phase,
        segmentsDone: measured.reduce((sum, track) => sum + track.segmentsDone, 0),
        segmentsTotal,
        bytes: done,
        estimatedTotal: total ?? expectedBytes(measured),
      });
    };
    progress(true);

    const folder = await directory();
    const joined: JoinedTrack[] = [];
    for (const [index, track] of tracks.entries()) {
      const { plan } = track;
      const name = `${job.prefix}-${index}.${plan.extension}`;
      job.files.push(name);
      const handle = await folder.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      const written: TrackProgress | undefined = measured[index];
      let trackBytes = 0;
      const onBytes = (count: number) => {
        trackBytes += count;
        bytes += count;
        progress();
      };
      const onSegment = () => {
        if (!written) return;
        written.segmentsDone += 1;
        written.bytesDone = trackBytes;
        progress();
      };
      let layout: SegmentLayout = { segmentStarts: [], breaks: [] };
      try {
        if (plan.container === 'vtt') {
          const texts: string[] = [];
          for (const segment of plan.segments) {
            texts.push(await fetchSegmentText(segment, signal));
            onSegment();
          }
          const merged = new TextEncoder().encode(mergeWebVttSegments(texts));
          await writable.write(merged);
          onBytes(merged.byteLength);
        } else {
          const refs = plan.init ? [plan.init, ...plan.segments] : plan.segments;
          const firstMedia = refs.length - plan.segments.length;
          layout = await joinSegments(refs, signal, {
            write: (chunk) => writable.write(chunk),
            onBytes,
            onSegment: (position) => {
              if (position >= firstMedia) onSegment();
            },
            onSize: (_, size) => {
              if (written && refs.length === 1) written.size = size;
            },
          });
        }
        await writable.close();
      } catch (error) {
        await writable.abort().catch(() => undefined);
        throw error;
      }
      const file = await handle.getFile();
      if (file.size === 0) throw new StreamError('The assembled file is empty.', 'empty');
      await assertContainer(file, plan);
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
          await this.remux(media, job, folder, signal, (read) =>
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
        : new FragmentedSource(track.file, {
            segmentStarts: track.segmentStarts,
            breaks: track.breaks,
            timeOffset: track.plan.timeOffset,
            kinds,
          });
    });
    const name = `${job.prefix}-joined.mp4`;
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
}

/** The server is there, but no longer accepts this address. */
function isTurnedAway(error: unknown): boolean {
  const status = error instanceof StreamError ? error.request?.status : null;
  return status != null && [401, 403, 404, 410].includes(status);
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
