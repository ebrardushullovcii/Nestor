import { runTraceEnabled } from "@nestor/core/run-trace";
import { type JobStore } from "@nestor/db/job-store";
import { type FitBatch, type FitQueueConfig } from "./fit-queue-contract";
import type { FitPrefix } from "./fit-requests";
import { isFitPrefixWarm } from "./fit-requests";
import { reportFitLimit } from "./fit-queue-limits";
import { type FitBacklog } from "./fit-backlog";
import {
  type FitPrefixState,
  type FitWork,
  type FitOutcome,
} from "./fit-queue-state";
import { type FitPartialBatchTimer } from "./fit-partial-batch-timer";
import { type FitApplicationPriority } from "./fit-application-priority";
import { BATCH_JOBS, type TakeFitBatch } from "./fit-batch-selection";
import { type FitBatchJudge } from "./fit-batch-judge";

export function bindFitPump(
  {
    deps,
    signal,
    requests,
    onError,
  }: Pick<FitQueueConfig, "deps" | "signal" | "requests" | "onError">,
  {
    backlog,
    timer,
    work,
    outcome,
    prefixState,
  }: {
    backlog: FitBacklog;
    timer: FitPartialBatchTimer;
    work: FitWork;
    outcome: FitOutcome;
    prefixState: FitPrefixState;
  },
  {
    takeBatch,
    judge,
    stopWatchingApplicationFits,
    watchApplicationFitsWhileBusy,
  }: FitApplicationPriority & {
    takeBatch: TakeFitBatch;
    judge: FitBatchJudge;
  },
  wake: () => void,
) {
  const { orderedPending } = backlog;
  const { clearTimer } = timer;
  const isWarm = (prefix: FitPrefix | undefined) =>
    isFitPrefixWarm(requests, prefix);
  const pump = wake;
  const run = () => {
    if (signal.aborted) {
      clearTimer();
      backlog.pending.clear();
      backlog.freshIds.clear();
      work.waitingMeta.clear();
      requests.wake.delete(pump);
      stopWatchingApplicationFits();
      return;
    }
    if (outcome.transportYielded) {
      clearTimer();
      requests.wake.delete(pump);
      watchApplicationFitsWhileBusy();
      return;
    }
    if (requests.paused || !backlog.pending.size) {
      watchApplicationFitsWhileBusy();
      clearTimer();
      requests.wake.delete(pump);
      return;
    }
    const prefix =
      prefixState.lastPrefix &&
      prefixState.lastPrefix.revision === deps.store.fitRevision()
        ? requests.prefixes.get(prefixState.lastPrefix.key)
        : undefined;
    const canUsePrefix = () =>
      isWarm(prefix) || (!work.readingContext && !prefix?.active);
    let blocked = false;
    let yieldedNow = false;
    while (backlog.pending.size && canUsePrefix()) {
      const batch = takeBatch(work.drainers > 0, timer.partialReady);
      if (batch === null) break;
      if ("yielded" in batch) {
        outcome.laneYielded = true;
        yieldedNow = true;
        clearTimer();
        break;
      }
      if ("blockedAt" in batch) {
        blocked = true;
        reportBlockedFitPump(batch.blockedAt, orderedPending, deps.store);
        break;
      }
      startBatch(batch, prefix);
    }
    watchApplicationFitsWhileBusy();
    if (backlog.pending.size && !yieldedNow && (blocked || !canUsePrefix()))
      requests.wake.add(pump);
    else requests.wake.delete(pump);
    if (!backlog.pending.size || work.drainers || yieldedNow) clearTimer();
    else if (!timer.partialReady) timer.wait();
  };

  function startBatch(batch: FitBatch, prefix: FitPrefix | undefined) {
    clearTimer();
    if (batch.lead || (batch.freshIds && batch.freshIds.size > 0))
      timer.freshLeadDispatched = true;
    const task = judge(batch, isWarm(prefix))
      .catch((error: unknown) => {
        if (!signal.aborted) onError(error);
      })
      .finally(() => {
        work.active.delete(task);
        pump();
      });
    work.active.add(task);
  }
  return run;
}

function reportBlockedFitPump(
  blockedAt: number,
  orderedPending: FitBacklog["orderedPending"],
  store: JobStore,
) {
  reportFitLimit(
    runTraceEnabled()
      ? orderedPending()
          .slice(0, BATCH_JOBS)
          .map((id) => store.getJob(id))
      : [],
    {
      limit: "fit_concurrency",
      kind: "concurrency",
      value: blockedAt,
      where: "job-finder/fitQueue/pump",
    },
  );
}
