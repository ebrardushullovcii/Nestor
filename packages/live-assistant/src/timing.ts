import type { Utterance } from "./language/speech";
import type { LiveServices } from "./ports";

export const isoAt = (ms: number): string => new Date(ms).toISOString();

export const OLD_MS = 120_000;

/** The captions were behind: the talk has moved on, but it may still be open. */
const LATE_MS = 10_000;

export const isLate = (
  services: Pick<LiveServices, "clock">,
  { heardAt }: Pick<Utterance, "heardAt">,
  than = LATE_MS,
) => services.clock() - Date.parse(heardAt) > than;

/** Calls `then` once this was heard longer ago `than` that: `isLate` says yes by then. */
export const onceOlder = (
  { clock }: Pick<LiveServices, "clock">,
  { heardAt, than }: Pick<Utterance, "heardAt"> & { than: number },
  then: () => void,
) => {
  const age = clock() - Date.parse(heardAt);
  setTimeout(then, Math.max(0, than - age) + 2);
};

/** What the task gives, or this when it takes longer. */
export async function atLatest<T>(
  task: Promise<T>,
  ms: number,
  otherwise: () => T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, ms));
  }).then(otherwise);
  try {
    return await Promise.race([task, late]);
  } finally {
    clearTimeout(timer);
  }
}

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
