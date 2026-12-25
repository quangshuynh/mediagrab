/** Runs a task each time it is asked for, but never twice at once: every run waits for the last. */
export function oneAtATime(task: () => Promise<void>): () => Promise<void> {
  let last: Promise<void> = Promise.resolve();
  return () => {
    last = last.catch(() => undefined).then(task);
    return last;
  };
}
