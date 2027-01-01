import { yieldToEventLoop } from "@nestor/core";
import { type FitQueueConfig } from "./fit-queue-contract";
import { type FitBacklog } from "./fit-backlog";
import { type FitWork, type FitOutcome } from "./fit-queue-state";
import { type FitQueueContext } from "./fit-queue-context";

export function fitQueueControls(
  {
    deps,
    signal,
    requests,
    onProgress,
    onError,
  }: Pick<
    FitQueueConfig,
    "deps" | "signal" | "requests" | "onProgress" | "onError"
  >,
  {
    backlog,
    work,
    outcome,
  }: { backlog: FitBacklog; work: FitWork; outcome: FitOutcome },
  {
    eligible,
    pump,
    stopped,
  }: Pick<FitQueueContext, "eligible"> & {
    pump: () => void;
    stopped: Promise<void>;
  },
) {
  const { addPending, ranks } = backlog;
  let pumpQueued = false;
  // Forming a batch reads the waiting jobs again. Saves queue jobs many times
  // in a burst, inside their own transaction: form one batch after them.
  const pumpSoon = () => {
    if (pumpQueued) return;
    pumpQueued = true;
    void yieldToEventLoop()
      .then(() => {
        pumpQueued = false;
        pump();
      })
      .catch((error: unknown) => {
        if (!signal.aborted) onError(error);
      });
  };
  return {
    get pendingCount() {
      return backlog.pending.size;
    },
    get activeCount() {
      return work.judging;
    },
    get scored() {
      return outcome.scored;
    },
    get needsAnotherPass() {
      return outcome.deferred || outcome.unanswered;
    },
    get hadUnansweredJobs() {
      return outcome.unanswered;
    },
    get yielded() {
      return outcome.transportYielded || outcome.laneYielded;
    },
    get yieldRetryAt() {
      return outcome.yieldRetryAt;
    },
    get yieldRateLimited() {
      return outcome.yieldRateLimited;
    },
    get yieldNextAttempt() {
      return outcome.yieldNextAttempt;
    },
    enqueue(ids: readonly number[], enqueueOptions?: { fresh?: boolean }) {
      if (signal.aborted) return;
      const isFresh = enqueueOptions?.fresh !== false;
      let added = false;
      for (const id of ids) {
        if (
          work.inFlight.has(id) ||
          backlog.pending.has(id) ||
          work.waiting.has(id)
        )
          continue;
        const job = deps.store.getJobForFit(id);
        if (!eligible(job)) continue;
        if (!backlog.seen.has(id) || job.fitStale) {
          backlog.seen.add(id);
          if (isFresh) backlog.freshIds.add(id);
          addPending(id);
          added = true;
        }
      }
      if (!added) return;
      pumpSoon();
      onProgress();
    },
    refresh(
      ids: readonly number[],
      visible: readonly number[],
      includeInFlight = false,
    ) {
      if (signal.aborted) return;
      backlog.savedOrder = ranks(ids);
      backlog.visibleOrder = ranks(visible);
      // A change to the inputs also queues in-flight IDs. Once their
      // requests answer, takeBatch checks whether there is still
      for (const id of ids) {
        if (!includeInFlight && work.inFlight.has(id)) continue;
        backlog.seen.add(id);
        addPending(id);
      }
      pump();
      onProgress();
    },
    prioritize(ids: readonly number[]) {
      backlog.visibleOrder = ranks(ids);
      pump();
    },
    resume: pump,
    /**
     * Settles when this queue's work has answered, or at once when it is
     * stopped: requests already sent then finish on their own.
     */
    async drain() {
      work.drainers++;
      try {
        while (!signal.aborted) {
          if (requests.paused) {
            await Promise.race([requests.paused, stopped]);
            continue;
          }
          outcome.laneYielded = false;
          pump();
          const pendingWork = [...work.active, ...work.waiting.values()];
          // Work held back by the request limit waits for any request to answer,
          // unless the queue intentionally yielded (e.g. active Apply wave).
          if (
            backlog.pending.size &&
            !outcome.transportYielded &&
            !outcome.laneYielded
          )
            pendingWork.push(...requests.sent);
          if (signal.aborted || !pendingWork.length) break;
          await Promise.race([...pendingWork, stopped]);
        }
      } finally {
        work.drainers--;
      }
    },
  };
}
