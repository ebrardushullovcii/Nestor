export function createWaitingApplicationWatchPlan() {
  /** When each waiting page is read next, and until when it is read closely. */
  const watchPlan = new Map<number, { next: number; closeUntil: number }>();
  const watchClosely = (id: number) =>
    watchPlan.set(id, { next: 0, closeUntil: Date.now() + WATCH_CLOSE_FOR_MS });

  const WATCH_CLOSE_FOR_MS = 120_000;
  return { watchClosely, watchPlan };
}
