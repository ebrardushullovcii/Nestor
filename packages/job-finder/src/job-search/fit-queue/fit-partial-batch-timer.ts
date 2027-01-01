import { type FitBacklog } from "./fit-backlog";

const FIT_LEAD_BATCH_WAIT_MS = 250;
const FIT_PRIORITY_PARTIAL_WAIT_MS = 3_000;
const FIT_BACKGROUND_PARTIAL_WAIT_MS = 25_000;
export function createPartialBatchTimer(
  signal: AbortSignal,
  { hasPendingFresh, hasPendingPriority }: FitBacklog,
  pump: () => void,
) {
  const timer = {
    partialTimer: null as ReturnType<typeof setTimeout> | null,
    partialTimerWaitMs: null as number | null,
    partialReady: false,
    freshLeadDispatched: false,
  };
  const clearTimer = () => {
    if (timer.partialTimer) clearTimeout(timer.partialTimer);
    timer.partialTimer = null;
    timer.partialTimerWaitMs = null;
    timer.partialReady = false;
  };
  signal.addEventListener("abort", clearTimer, { once: true });
  const wait = () => {
    const waitMs =
      !timer.freshLeadDispatched && hasPendingFresh()
        ? FIT_LEAD_BATCH_WAIT_MS
        : hasPendingPriority()
          ? FIT_PRIORITY_PARTIAL_WAIT_MS
          : FIT_BACKGROUND_PARTIAL_WAIT_MS;
    if (
      !timer.partialTimer ||
      (timer.partialTimerWaitMs !== null && waitMs < timer.partialTimerWaitMs)
    ) {
      if (timer.partialTimer) clearTimeout(timer.partialTimer);
      timer.partialTimerWaitMs = waitMs;
      timer.partialTimer = setTimeout(() => {
        timer.partialTimer = null;
        timer.partialTimerWaitMs = null;
        timer.partialReady = true;
        pump();
      }, waitMs);
      timer.partialTimer.unref();
    }
  };
  return Object.assign(timer, { clearTimer, wait });
}

export type FitPartialBatchTimer = ReturnType<typeof createPartialBatchTimer>;
