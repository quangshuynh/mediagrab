import type { DownloadJob } from '../core/download/types';
import type { StreamProtocol } from '../core/media/types';
import {
  OFFSCREEN_PATH,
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
  private creating: Promise<void> | null = null;

  private async hasDocument(): Promise<boolean> {
    const runtime = ext.runtime as typeof ext.runtime & {
      getContexts?: (filter: { contextTypes: string[] }) => Promise<unknown[]>;
    };
    if (!runtime.getContexts) return false;
    const contexts = await runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    return contexts.length > 0;
  }

  private async ensureDocument(): Promise<void> {
    // A document being created is listed before its script listens for messages.
    if (this.creating) return this.creating;
    if (await this.hasDocument()) return;
    this.creating ??= ext.offscreen
      .createDocument({
        url: OFFSCREEN_PATH,
        reasons: ['BLOBS'],
        justification:
          'Join HLS/DASH segments into a file on local disk and hand it to the downloads API.',
      })
      .finally(() => {
        this.creating = null;
      });
    await this.creating;
  }

  private send<T>(message: OffscreenRequest): Promise<T> {
    return ext.runtime.sendMessage<OffscreenRequest, T>(message);
  }

  async analyze(url: string, protocol: StreamProtocol): Promise<AnalyzeResult> {
    await this.ensureDocument();
    const result = await this.send<AnalyzeResult | undefined>({
      target: 'offscreen',
      type: 'analyze',
      url,
      protocol,
    });
    return result ?? { ok: false, error: 'The stream analyser did not respond.', code: 'invalid' };
  }

  async start(job: DownloadJob): Promise<void> {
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
      bitrate: null,
    });
    if (!response?.ok) throw new Error(response?.error ?? 'The stream assembler did not start.');
  }

  async cancel(jobId: string): Promise<void> {
    if (!(await this.hasDocument())) return;
    await this.send({ target: 'offscreen', type: 'cancel', jobId });
  }

  async isActive(jobId: string): Promise<boolean> {
    if (!(await this.hasDocument())) return false;
    const status = await this.send<OffscreenStatus | undefined>({
      target: 'offscreen',
      type: 'status',
    });
    return status?.activeJobs.includes(jobId) ?? false;
  }

  /** Frees a finished job's temporary file and closes the document when nothing is left. */
  async release(jobId: string): Promise<void> {
    if (!(await this.hasDocument())) return;
    await this.send({ target: 'offscreen', type: 'release', jobId });
    const status = await this.send<OffscreenStatus | undefined>({
      target: 'offscreen',
      type: 'status',
    });
    if (status && status.activeJobs.length === 0 && status.heldOutputs === 0) {
      await ext.offscreen.closeDocument().catch(() => undefined);
    }
  }
}
