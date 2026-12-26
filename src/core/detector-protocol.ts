/**
 * What the background tells a running detector. Kept in a dependency-free
 * module so the content script bundle stays small. The detector's own messages
 * are defined and validated in messages.ts.
 */

/** The answer to what a detector says. */
export interface DetectorAnswer {
  /** Whether it may watch its document. */
  active: boolean;
  /**
   * For a frame that has stayed: when the page around it changed its address
   * without a reload (ms since the epoch). It cannot know that by itself.
   */
  routeStartedAt?: number;
}

const STOP_DETECTOR = 'detector/stop';

/** The detector may no longer watch its document. */
export function stopDetectorMessage(): { type: string } {
  return { type: STOP_DETECTOR };
}

export function isStopDetectorMessage(message: unknown): boolean {
  return (message as { type?: unknown } | null | undefined)?.type === STOP_DETECTOR;
}
