import { type JobChange } from "@nestor/contracts";
import { type FitQueueConfig } from "./fit-queue-contract";
import { type FitBacklog } from "./fit-backlog";
import { type FitWork } from "./fit-queue-state";

export function bindApplicationFitPriority(
  {
    deps,
    options,
    signal,
    onProgress,
  }: Pick<FitQueueConfig, "deps" | "options" | "signal" | "onProgress">,
  backlog: FitBacklog,
  work: FitWork,
  pump: () => void,
) {
  const { addPending } = backlog;
  let unsubscribeApplicationFits: (() => void) | undefined;
  const stopWatchingApplicationFits = () => {
    unsubscribeApplicationFits?.();
    unsubscribeApplicationFits = undefined;
  };
  const watchApplicationFitsWhileBusy = () => {
    if (signal.aborted) {
      stopWatchingApplicationFits();
      return;
    }
    if (backlog.pending.size || work.active.size || work.waiting.size)
      unsubscribeApplicationFits ??= deps.store.onChange(
        prioritizeEmployerFits,
      );
    else stopWatchingApplicationFits();
  };
  signal.addEventListener("abort", stopWatchingApplicationFits, { once: true });
  function prioritizeEmployerFits(change: JobChange) {
    if (signal.aborted || change.cause !== "application_fit") return;
    // A large invalidation omits IDs from its notification. The durable
    // ready lane is the source of truth in that case, excluding unrelated
    // bulk background rows (fit_stale IN (2, 5)) even for live search queues
    // that do not pass backgroundIds, and skipping view-deferred (fit_stale=4)
    // rows via getJobForFit.
    const backgroundExcluded =
      change.ids === null
        ? new Set([
            ...(options?.backgroundIds ?? []),
            ...deps.store.backgroundFitJobIds(Number.MAX_SAFE_INTEGER),
          ])
        : null;
    const ids =
      change.ids ??
      deps.store
        .unscoredJobIds(Number.MAX_SAFE_INTEGER)
        .filter((id) => !backgroundExcluded?.has(id));
    let added = false;
    for (const id of ids) {
      if (!deps.store.getJobForFit(id)) continue;
      backlog.employerPriority.add(id);
      addPending(id);
      added = true;
    }
    if (!added) return;
    pump();
    onProgress();
  }
  return { stopWatchingApplicationFits, watchApplicationFitsWhileBusy };
}

export type FitApplicationPriority = ReturnType<
  typeof bindApplicationFitPriority
>;
