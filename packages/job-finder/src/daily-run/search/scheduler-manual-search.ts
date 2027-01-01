import type { DailyRunSchedulerDeps } from "../lifecycle/scheduler-state";
import type {
  SearchPhasePorts,
  SearchProgressState,
} from "./scheduler-owned-search";
import type { ActiveRun, SchedulerOperations } from "../lifecycle/scheduler-state";
import {
  type JobSearchStatus,
  type JobSearchSettings,
  NESTOR_REQUEST_REJECTED_MESSAGE,
} from "@nestor/contracts";

export function readPriorSearch({
  deps,
  dailyRunStore,
  isColdPersistedRunningSearch,
  rejectedSearch,
}: Pick<
  SearchPhasePorts,
  "deps" | "dailyRunStore" | "isColdPersistedRunningSearch" | "rejectedSearch"
>) {
  const prior = deps.search.getStatus();
  const priorSearch = prior.search;
  const priorIsRunning = priorSearch?.state === "running";
  const priorIsColdPersisted = isColdPersistedRunningSearch(prior);
  const priorIsRejected = rejectedSearch(prior);
  const priorOwnedByDaily = Boolean(
    priorSearch && dailyRunStore.ownsSearch(priorSearch.id),
  );
  return {
    status: prior,
    priorSearch,
    priorIsRunning,
    priorIsColdPersisted,
    priorIsRejected,
    priorOwnedByDaily,
  };
}

export function adoptMatchingSearch(
  {
    dailyRunStore,
    setPhase,
    emitState,
  }: Pick<SearchPhasePorts, "dailyRunStore" | "setPhase" | "emitState">,
  run: ActiveRun,
  progress: SearchProgressState,
  input: {
    prior: ReturnType<typeof readPriorSearch>;
    searchSettings: JobSearchSettings;
  },
) {
  const { prior, searchSettings } = input;
  if (!shouldAdoptSearch(prior, searchSettings)) return false;
  const priorSearch = prior.priorSearch!;
  // A live runner is already running a search with Daily's exact
  // settings (for example, resuming an interrupted search on startup).
  // Adopt it and use its results instead of starting a redundant run.
  progress.searchId = priorSearch.id;
  progress.ownership.cycleSearchId = progress.searchId;
  progress.lastReportedSearchId = progress.searchId;
  progress.lastReportedFoundCount = priorSearch.found;
  run.searchStoppedByPause = false;
  setPhase(run, "searching");
  dailyRunStore.updateCycle(run.cycleId, {
    searchId: progress.searchId,
    foundCount: progress.lastReportedFoundCount,
  });
  emitState();
  return true;
}

function shouldAdoptSearch(
  {
    status: prior,
    priorSearch,
    priorIsRunning,
    priorIsColdPersisted,
    priorIsRejected,
  }: ReturnType<typeof readPriorSearch>,
  searchSettings: JobSearchSettings,
) {
  return (
    priorIsRunning &&
    priorSearch &&
    !priorIsColdPersisted &&
    !priorIsRejected &&
    !prior.parked &&
    searchMatchesDailySettings(priorSearch.settings, searchSettings)
  );
}

export function shouldWaitForOtherSearch(
  {
    status: prior,
    priorSearch,
    priorIsRunning,
    priorIsColdPersisted,
    priorIsRejected,
    priorOwnedByDaily,
  }: ReturnType<typeof readPriorSearch>,
  searchSettings: JobSearchSettings,
) {
  // Never adopt an active manual search with different scope/settings;
  // wait cleanly for it to finish before launching Daily run's search.
  // Cold persisted running rows have no booted runner yet, so never
  // stall on them — let search.start() boot the runner to resume.
  // start() also resumes a parked Daily-owned queue on a later slot.
  return (
    priorIsRunning &&
    !priorIsColdPersisted &&
    !(priorIsRejected && priorOwnedByDaily) &&
    !(
      prior.parked &&
      !priorIsRejected &&
      (priorOwnedByDaily ||
        (priorSearch !== null &&
          searchMatchesDailySettings(priorSearch.settings, searchSettings)))
    )
  );
}

export function watchOtherSearch(
  {
    deps,
    rejectedSearch,
    isColdPersistedRunningSearch,
  }: Pick<
    SearchPhasePorts,
    "deps" | "rejectedSearch" | "isColdPersistedRunningSearch"
  >,
  run: ActiveRun,
  searchSettings: JobSearchSettings,
) {
  let pausedWhileWaiting = false;
  return {
    condition: () => {
      if (run.paused) {
        pausedWhileWaiting = true;
        return true;
      }
      const status = deps.search.getStatus();
      return (
        rejectedSearch(status) ||
        status.search?.state !== "running" ||
        (!isColdPersistedRunningSearch(status) &&
          !status.parked &&
          status.search !== null &&
          searchMatchesDailySettings(status.search.settings, searchSettings))
      );
    },
    subscribe: (notify: () => void) => {
      const unsubStatus = deps.search.onStatus?.(() => notify());
      run.pauseStateListeners.add(notify);
      return () => {
        run.pauseStateListeners.delete(notify);
        unsubStatus?.();
      };
    },
    get pausedWhileWaiting() {
      return pausedWhileWaiting;
    },
  };
}

function otherSearchIsStillRunning({
  deps,
  rejectedSearch,
}: Pick<SearchPhasePorts, "deps" | "rejectedSearch">) {
  const afterWait = deps.search.getStatus();
  if (rejectedSearch(afterWait))
    throw new Error(NESTOR_REQUEST_REJECTED_MESSAGE);
  return afterWait.search?.state === "running";
}

export function resumedUnrelatedSearch({
  startedStatus,
  priorColdSearchId,
  searchSettings,
  isColdPersistedRunningSearch,
}: {
  startedStatus: JobSearchStatus;
  priorColdSearchId: string | null;
  searchSettings: JobSearchSettings;
  isColdPersistedRunningSearch: SchedulerOperations["isColdPersistedRunningSearch"];
}) {
  // Booting the runner resumed an interrupted non-matching search
  // (for example, a narrow manual search). Wait for it cleanly, then
  // launch Daily's own search.
  return (
    priorColdSearchId !== null &&
    startedStatus.search?.id === priorColdSearchId &&
    !searchMatchesDailySettings(
      startedStatus.search.settings,
      searchSettings,
    ) &&
    !isColdPersistedRunningSearch(startedStatus)
  );
}

function searchMatchesDailySettings(
  candidate: JobSearchSettings,
  desired: JobSearchSettings,
): boolean {
  return (
    candidate.depth === desired.depth &&
    candidate.postedWithin === desired.postedWithin &&
    candidate.picky === desired.picky &&
    candidate.note === desired.note &&
    "all" in candidate.sites &&
    candidate.sites.all === true &&
    candidate.sites.except.length === 0
  );
}

export function resumeOwnedSearchAfterWaiting(
  ports: Pick<SearchPhasePorts, "deps" | "rejectedSearch">,
  run: ActiveRun,
  wait: Pick<ReturnType<typeof watchOtherSearch>, "pausedWhileWaiting">,
): boolean {
  if (wait.pausedWhileWaiting || run.paused) return true;
  return otherSearchIsStillRunning(ports);
}
export function shouldInspectBrowserState(
  deps: DailyRunSchedulerDeps,
  run: ActiveRun,
) {
  return run.trigger !== "manual" && deps.isBrowserClosedByPerson;
}
export function coldPriorSearchId({
  priorIsColdPersisted,
  priorSearch,
}: ReturnType<typeof readPriorSearch>) {
  return priorIsColdPersisted && priorSearch ? priorSearch.id : null;
}
