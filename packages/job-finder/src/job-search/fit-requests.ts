export interface FitPrefix {
  active: number;
  warmedAt?: number;
  warmWithSingleJob: boolean;
}

const FIT_PREFIX_TTL_MS = 4 * 60_000;

/**
 * Fit requests that outlive the queue that sent them. A search's Stop, or a
 * new search replacing background scoring, ends what a queue takes next; a
 * request already sent is paid for, so it runs on until `signal` (the app
 * quitting) and its answer is kept when its inputs are unchanged. Every
 * queue sharing these waits for a listing another queue has in flight
 * instead of asking about it a second time, and counts the person's request
 * limit over all of their requests.
 */
export interface FitRequests {
  signal: AbortSignal;
  /** Profile edits hold dispatch across both search and background queues. */
  paused: Promise<void> | null;
  /** Each listing's request that has not answered yet. */
  inFlight: Map<number, Promise<void>>;
  /** Requests sent and not answered yet, from every queue. */
  sent: Set<Promise<void>>;
  /** Queues waiting for a request to answer and free a place. */
  wake: Set<() => void>;
  /** Shared wire prefixes across search and background scoring. */
  prefixes: Map<string, FitPrefix>;
  lastDispatchedPrefix?: string;
  now: () => number;
}

export const createFitRequests = (
  signal: AbortSignal,
  now: () => number = Date.now,
): FitRequests => ({
  signal,
  paused: null,
  inFlight: new Map(),
  sent: new Set(),
  wake: new Set(),
  prefixes: new Map(),
  now,
});
export function isFitPrefixWarm(
  requests: FitRequests,
  prefix: FitPrefix | undefined,
) {
  return (
    prefix?.warmedAt !== undefined &&
    requests.now() - prefix.warmedAt < FIT_PREFIX_TTL_MS
  );
}
