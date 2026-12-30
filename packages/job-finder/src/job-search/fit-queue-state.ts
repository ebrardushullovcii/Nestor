export function createFitWork() {
  return {
    inFlight: new Set<number>(),
    active: new Set<Promise<void>>(),
    /** Listings this queue is waiting on because another queue asked first. */
    waiting: new Map<number, Promise<void>>(),
    waitingMeta: new Map<number, { queuedAt: number; fresh: boolean }>(),
    judging: 0,
    drainers: 0,
    readingContext: 0,
  };
}

export function createFitOutcome() {
  return {
    scored: 0,
    deferred: false,
    unanswered: false,
    laneYielded: false,
    transportYielded: false,
    yieldRetryAt: 0,
    yieldRateLimited: false,
    yieldNextAttempt: 0,
  };
}

export interface FitPrefixState {
  lastPrefix: { revision: string; key: string } | undefined;
}

export type FitWork = ReturnType<typeof createFitWork>;
export type FitOutcome = ReturnType<typeof createFitOutcome>;
