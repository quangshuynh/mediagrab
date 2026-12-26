import type { StreamAnalysis, StreamProtocol } from './media/types';
import type { FailedAnalysis } from './streaming/failure';
import { z } from './zod';

/**
 * Messages between the service worker and the offscreen document that
 * analyses manifests and assembles HLS/DASH downloads. Both directions are
 * validated: the service worker only accepts these from offscreen.html.
 */

export const OFFSCREEN_PATH = 'offscreen.html';
/** Folder for unfinished files in the extension's own file system. */
export const STREAM_DIRECTORY = 'mediagrab-streams';

export type OffscreenRequest =
  | { target: 'offscreen'; type: 'analyze'; url: string; protocol: StreamProtocol }
  | {
      target: 'offscreen';
      type: 'start';
      jobId: string;
      protocol: StreamProtocol;
      manifestUrl: string;
      videoUri: string | null;
      audioUri: string | null;
      subtitleUri: string | null;
      /** Ids of the chosen tracks, by which they are found when their addresses have changed. */
      videoId: string | null;
      audioId: string | null;
      subtitleId: string | null;
      bitrate: number | null;
    }
  /** Stops the job if it is still working and deletes its files. */
  | { target: 'offscreen'; type: 'release'; jobId: string }
  | { target: 'offscreen'; type: 'status' };

export type AnalyzeResult =
  { ok: true; analysis: StreamAnalysis } | ({ ok: false } & FailedAnalysis);

export interface OffscreenStatus {
  activeJobs: string[];
  heldOutputs: number;
}

const id = z.string().min(1).max(64);

export const OffscreenEventSchema = z.discriminatedUnion('type', [
  z.object({
    target: z.literal('background'),
    type: z.literal('stream/progress'),
    jobId: id,
    phase: z.enum(['planning', 'fetching', 'converting', 'saving']),
    segmentsDone: z.number().int().nonnegative(),
    segmentsTotal: z.number().int().nonnegative(),
    bytes: z.number().nonnegative(),
    estimatedTotal: z.number().nonnegative().nullable(),
  }),
  z.object({
    target: z.literal('background'),
    type: z.literal('stream/ready'),
    jobId: id,
    outputs: z
      .array(
        z.object({
          role: z.enum(['video', 'audio', 'subtitle', 'muxed']),
          extension: z.string().regex(/^[a-z0-9]{1,5}$/),
          blobUrl: z.string().startsWith('blob:'),
          bytes: z.number().nonnegative(),
        }),
      )
      .min(1)
      .max(3),
  }),
  z.object({
    target: z.literal('background'),
    type: z.literal('stream/failed'),
    jobId: id,
    error: z.string().max(1000),
    code: z.string().max(40),
    /** The request that failed, when one did. */
    request: z
      .object({
        url: z.string(),
        status: z.number().int().nullable(),
        timedOut: z.boolean().optional(),
        readable: z.boolean().optional(),
      })
      .nullable(),
  }),
]);
export type OffscreenEvent = z.infer<typeof OffscreenEventSchema>;

export function parseOffscreenEvent(value: unknown): OffscreenEvent | null {
  const result = OffscreenEventSchema.safeParse(value);
  return result.success ? result.data : null;
}
