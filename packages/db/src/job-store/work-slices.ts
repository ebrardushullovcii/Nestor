/**
 * Long maintenance work written as a generator that pauses after each small
 * piece. The same steps run in one go (`runAtOnce`), or a few milliseconds at
 * a time with the app's other work let in between (`runInSlices`).
 */
type WorkSteps<Result> = Generator<undefined, Result>;

/** Short enough that a click or a frame waiting behind a slice isn't felt. */
const SLICE_MS = 8;

export function runAtOnce<Result>(steps: WorkSteps<Result>): Result {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * Each slice is saved in its own transaction, so nothing is held open while
 * other work runs. Returns null when `isActive` says to stop part-way.
 */
export async function runInSlices<Result>(
  steps: WorkSteps<Result>,
  options: {
    transaction: <T>(write: () => T) => T;
    isActive: () => boolean;
  },
): Promise<Result | null> {
  for (;;) {
    if (!options.isActive()) return null;
    const step = options.transaction(() => {
      const until = performance.now() + SLICE_MS;
      let next = steps.next();
      while (!next.done && performance.now() < until) next = steps.next();
      return next;
    });
    if (step.done) return step.value;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
