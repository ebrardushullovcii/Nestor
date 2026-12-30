import { type JobSearchSettings } from "@nestor/contracts";
import { type JobSearchContext, type JobSearchRunnerDeps } from "./types";
import { type FitQueueOptions } from "./fit-queue-contract";
import { createFitRequests, type FitRequests } from "./fit-requests";
import { createFitBacklog } from "./fit-backlog";
import {
  createFitWork,
  createFitOutcome,
  type FitPrefixState,
} from "./fit-queue-state";
import { createPartialBatchTimer } from "./fit-partial-batch-timer";
import { bindFitContext, fitPostingCutoff } from "./fit-queue-context";
import { bindApplicationFitPriority } from "./fit-application-priority";
import { bindWaitingListings } from "./fit-waiting-listings";
import { fitQueueControls } from "./fit-queue-controls";
import { bindTakeFitBatch } from "./fit-batch-selection";
import { bindFitPump } from "./fit-queue-pump";
import { bindFitBatchJudge, fitRequestYieldControl } from "./fit-batch-judge";

export { createRecoveryFitLimit, hasActiveApplyWork } from "./fit-queue-limits";

export { createFitRequests } from "./fit-requests";

/** Scores queued jobs in parallel batches. Unfinished work stays persisted. */
export function createFitQueue(
  deps: JobSearchRunnerDeps,
  context: JobSearchContext,
  signal: AbortSignal,
  {
    limit,
    onScored,
    onError,
    settings,
    onProgress = () => {},
    requests = createFitRequests(signal),
    options,
  }: {
    limit: number;
    onScored: (count: number) => void;
    onError: (error: unknown) => void;
    settings?: JobSearchSettings | undefined;
    onProgress?: () => void;
    requests?: FitRequests;
    options?: FitQueueOptions;
  },
) {
  const config = {
    deps,
    context,
    signal,
    limit,
    onScored,
    onError,
    settings,
    onProgress,
    requests,
    options,
  };
  const backlog = createFitBacklog(config);
  const work = createFitWork();
  const outcome = createFitOutcome();
  const prefixState: FitPrefixState = { lastPrefix: undefined };
  const stopped = new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
  const cutoff = fitPostingCutoff(settings);
  const effectiveYieldControl = fitRequestYieldControl(signal, options);
  const applicationPriority = bindApplicationFitPriority(
    config,
    backlog,
    work,
    pump,
  );
  const timer = createPartialBatchTimer(signal, backlog, pump);
  const fitContext = bindFitContext(config, cutoff);
  const awaitFlight = bindWaitingListings(
    config,
    { backlog, work },
    {
      eligible: fitContext.eligible,
      watchApplicationFitsWhileBusy:
        applicationPriority.watchApplicationFitsWhileBusy,
      pump,
    },
  );
  const judge = bindFitBatchJudge(
    config,
    { backlog, work, outcome, timer, prefixState },
    fitContext,
    { pump, effectiveYieldControl },
  );
  const takeBatch = bindTakeFitBatch(
    config,
    { backlog, timer },
    { ...fitContext, awaitFlight },
  );
  const run = bindFitPump(
    config,
    { backlog, timer, work, outcome, prefixState },
    { ...applicationPriority, takeBatch, judge },
    pump,
  );
  function pump() {
    run();
  }
  signal.addEventListener(
    "abort",
    () => {
      backlog.pending.clear();
      backlog.freshIds.clear();
      work.waitingMeta.clear();
      requests.wake.delete(pump);
    },
    { once: true },
  );
  return fitQueueControls(
    config,
    { backlog, work, outcome },
    { eligible: fitContext.eligible, pump, stopped },
  );
}
