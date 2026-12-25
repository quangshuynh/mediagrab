import { unsupported } from '../media/classify';
import type { MediaRecord, StreamAnalysis, StreamFailure, UnsupportedInfo } from '../media/types';
import { describeFailure } from './failure';

/** Folds a manifest analysis into the stream's media record. */
export function applyStreamAnalysis(record: MediaRecord, analysis: StreamAnalysis): MediaRecord {
  let reason: UnsupportedInfo | null = null;
  if (analysis.encrypted) {
    const base = unsupported('encrypted');
    reason = analysis.encryption
      ? { ...base, message: `${base.message} (Detected: ${analysis.encryption}.)` }
      : base;
  } else if (analysis.live) {
    reason = unsupported('live-stream');
  } else if (analysis.video.length === 0 && analysis.audio.length === 0) {
    reason = unsupported('empty-stream');
  }
  const top = analysis.video[0] ?? analysis.audio[0] ?? null;
  const estimate = top?.estimatedSize ?? null;
  return {
    ...record,
    capability: reason ? 'none' : 'stream',
    unsupported: reason,
    duration: analysis.duration ?? record.duration,
    width: top?.width ?? record.width,
    height: top?.height ?? record.height,
    size: estimate ?? record.size,
    sizeIsEstimate: estimate != null,
    bitrate: top?.bitrate ?? record.bitrate,
    variants: analysis.video.map((rendition) => ({
      id: rendition.id,
      url: rendition.uri,
      label: rendition.label,
      width: rendition.width,
      height: rendition.height,
      bitrate: rendition.bitrate,
      mime: rendition.mime,
      codecs: rendition.codecs,
    })),
    stream: {
      protocol: analysis.protocol,
      state: reason ? 'unsupported' : 'ready',
      error: null,
      failure: null,
      analysis,
      observedSegments: record.stream?.observedSegments ?? 0,
    },
  };
}

/** Records why the stream could not be read; `error` says what is wrong with an invalid answer. */
export function applyStreamFailure(
  record: MediaRecord,
  failure: StreamFailure,
  error: string,
  earlier = false,
): MediaRecord {
  if (!record.stream) return record;
  const text = describeFailure(failure, error, earlier);
  return { ...record, stream: { ...record.stream, state: 'failed', error: text, failure } };
}
