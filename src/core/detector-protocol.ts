/**
 * What the background tells a running detector. Kept in a dependency-free
 * module so the content script bundle stays small. The detector's own messages
 * are defined and validated in messages.ts.
 */

const STOP_DETECTOR = 'detector/stop';

/** The detector may no longer watch its document. */
export function stopDetectorMessage(): { type: string } {
  return { type: STOP_DETECTOR };
}

export function isStopDetectorMessage(message: unknown): boolean {
  return (message as { type?: unknown } | null | undefined)?.type === STOP_DETECTOR;
}
