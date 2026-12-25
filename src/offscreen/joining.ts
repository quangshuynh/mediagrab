import type { SegmentRef } from '../core/streaming/plan';
import { segmentChunks } from './fetching';

const CONCURRENCY = 4;
/** How much of a segment is fetched before its turn to be written. */
export const READ_AHEAD_BYTES = 8 * 1024 * 1024;

type Chunk = Uint8Array<ArrayBuffer>;

export interface SegmentSink {
  write(chunk: Chunk): Promise<void>;
  onBytes?(bytes: number): void;
  /** A segment is complete. */
  onSegment?(index: number): void;
  /** The server stated how large a segment is. */
  onSize?(index: number, bytes: number): void;
}

export interface SegmentLayout {
  /** Where each segment starts in the file. */
  segmentStarts: number[];
  /** Where the segments that begin a new timeline start. */
  breaks: number[];
}

/** Starts reading at once and pauses when `READ_AHEAD_BYTES` wait to be used. */
function readAhead(chunks: AsyncGenerator<Chunk, void>): ReadableStreamDefaultReader<Chunk> {
  return new ReadableStream<Chunk>(
    {
      async pull(controller) {
        const { done, value } = await chunks.next();
        if (done) controller.close();
        else controller.enqueue(value);
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: READ_AHEAD_BYTES }),
  ).getReader();
}

/**
 * Fetches segments a few at a time and writes them strictly in order. The one
 * whose turn it is goes straight to the file, and only a limited part of those
 * after it is kept in memory, however large the segments are.
 */
export async function joinSegments(
  refs: SegmentRef[],
  signal: AbortSignal,
  sink: SegmentSink,
): Promise<SegmentLayout> {
  const stop = new AbortController();
  const fetching = AbortSignal.any([signal, stop.signal]);
  const layout: SegmentLayout = { segmentStarts: [], breaks: [] };
  const ahead: Array<ReadableStreamDefaultReader<Chunk>> = [];
  let requested = 0;
  let offset = 0;
  const askUpTo = (count: number) => {
    for (const next of refs.slice(requested, count)) {
      const position = requested++;
      ahead.push(readAhead(segmentChunks(next, fetching, (size) => sink.onSize?.(position, size))));
    }
  };
  try {
    for (const [index, ref] of refs.entries()) {
      // The first one shows whether the server lets MediaGrab have them at all.
      askUpTo(index === 0 ? 1 : index + CONCURRENCY);
      layout.segmentStarts.push(offset);
      if (ref.discontinuity) layout.breaks.push(offset);
      const reader = ahead.shift();
      for (;;) {
        const chunk = await reader?.read();
        if (!chunk || chunk.done) break;
        askUpTo(index + CONCURRENCY);
        await sink.write(chunk.value);
        offset += chunk.value.byteLength;
        sink.onBytes?.(chunk.value.byteLength);
      }
      sink.onSegment?.(index);
    }
    return layout;
  } finally {
    stop.abort(); // Segments after a failed one are not needed.
  }
}
