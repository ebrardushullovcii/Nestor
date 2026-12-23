/** The person pressed Stop before an answer was on screen. */
class Stopped extends Error {
  constructor() {
    super("Stopped.");
  }
}

/** What the task gives, unless the person stops it first. Then nothing waits for it. */
export function untilStopped<T>(
  signal: AbortSignal,
  task: Promise<T> | T,
): Promise<T> {
  const stopped = new Promise<never>((_, reject) => {
    const over = () => reject(new Stopped());
    if (signal.aborted) over();
    else signal.addEventListener("abort", over, { once: true });
  });
  return Promise.race([task, stopped]);
}
