import type { DownloadJob } from '../core/download/types';
import type { StreamProtocol } from '../core/media/types';
import {
  OFFSCREEN_PATH,
  STREAM_DIRECTORY,
  type AnalyzeResult,
  type OffscreenRequest,
  type OffscreenStatus,
} from '../core/offscreen-protocol';
import { ext } from '../platform/browser';

/**
 * Owns the offscreen document used for stream work. Service workers cannot
 * create blob URLs or parse XML, so manifest analysis and segment assembly
 * run in an offscreen document created on demand and closed when idle.
 */
export class StreamCoordinator {
  /** Work on the document and its jobs, one after another in the order it was asked for. */
  private queue: Promise<unknown> = Promise.resolve();
  private analyses = 0;

  private inOrder<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async hasDocument(): Promise<boolean> {
    const runtime = ext.runtime as typeof ext.runtime & {
      getContexts?: (filter: { contextTypes: string[] }) => Promise<unknown[]>;
    };
    if (!runtime.getContexts) return false;
    const contexts = await runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    return contexts.length > 0;
  }

  private async ensureDocument(): Promise<void> {
    if (await this.hasDocument()) return;
    await ext.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['BLOBS'],
      justification:
        'Join HLS/DASH segments into a file on local disk and hand it to the downloads API.',
    });
  }

  private async closeIfIdle(): Promise<void> {
    if (this.analyses > 0 || !(await this.hasDocument())) return;
    const status = await this.send<OffscreenStatus | undefined>({
      target: 'offscreen',
      type: 'status',
    });
    const idle = status?.activeJobs.length === 0 && status.heldOutputs === 0;
    // An analysis that began in the meantime waits for this to end, but needs the document.
    if (idle && this.analyses === 0) await ext.offscreen.closeDocument();
  }

  private send<T>(message: OffscreenRequest): Promise<T> {
    return ext.runtime.sendMessage<OffscreenRequest, T>(message);
  }

  async analyze(url: string, protocol: StreamProtocol): Promise<AnalyzeResult> {
    this.analyses += 1;
    try {
      await this.inOrder(() => this.ensureDocument());
      const result = await this.send<AnalyzeResult | undefined>({
        target: 'offscreen',
        type: 'analyze',
        url,
        protocol,
      });
      return (
        result ?? { ok: false, error: 'The stream analyser did not respond.', code: 'internal' }
      );
    } finally {
      this.analyses -= 1;
      this.inOrder(() => this.closeIfIdle()).catch(() => undefined);
    }
  }

  start(job: DownloadJob): Promise<void> {
    return this.inOrder(async () => {
      if (!job.stream) throw new Error('Not a stream download.');
      await this.ensureDocument();
      const response = await this.send<{ ok: boolean; error?: string } | undefined>({
        target: 'offscreen',
        type: 'start',
        jobId: job.id,
        protocol: job.stream.protocol,
        manifestUrl: job.stream.manifestUrl,
        videoUri: job.stream.videoUri,
        audioUri: job.stream.audioUri,
        subtitleUri: job.stream.subtitleUri,
        videoId: job.stream.videoId,
        audioId: job.stream.audioId,
        subtitleId: job.stream.subtitleId,
        bitrate: null,
      });
      if (!response?.ok) throw new Error(response?.error ?? 'The stream assembler did not start.');
    });
  }

  async isActive(jobId: string): Promise<boolean> {
    if (!(await this.hasDocument())) return false;
    const status = await this.send<OffscreenStatus | undefined>({
      target: 'offscreen',
      type: 'status',
    });
    return status?.activeJobs.includes(jobId) ?? false;
  }

  /** Stops a job if it is still working and deletes its temporary files. */
  release(jobId: string): Promise<void> {
    return this.inOrder(async () => {
      if (!(await this.hasDocument())) return;
      await this.send({ target: 'offscreen', type: 'release', jobId });
      await this.closeIfIdle();
    });
  }

  /**
   * Closes the document that a stopped worker left idle, and deletes temporary
   * files of downloads during which the browser was closed.
   */
  cleanUp(): Promise<void> {
    return this.inOrder(async () => {
      await this.closeIfIdle();
      if (await this.hasDocument()) return;
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(STREAM_DIRECTORY, { recursive: true }).catch(() => undefined);
    });
  }
}
