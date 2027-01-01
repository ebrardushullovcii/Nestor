import type { createJobSitesStore } from "@nestor/db/job-store";
import { type DailyRunStore, type JobStore } from "@nestor/db/job-store";
import type {
  SchedulerOperations,
  SchedulerLifeState,
  DailyRunSchedulerDeps,
  ActiveRun,
} from "../lifecycle/scheduler-state";
import {
  type JobSearchStatus,
  NESTOR_REQUEST_REJECTED_MESSAGE,
} from "@nestor/contracts";

export type SearchProgressState = {
  ownership: { cycleSearchId: string | null };
  searchId: string | null;
  lastReportedSearchId: string | null;
  lastReportedFoundCount: number;
  pausedDuringSearch: boolean;
  rejected: boolean;
};

export type SearchPhasePorts = {
  sitesStore: ReturnType<typeof createJobSitesStore>;
  dailyRunStore: DailyRunStore;
  readSettings: SchedulerOperations["readSettings"];
  emitState: SchedulerOperations["emitState"];
  waitWhilePaused: SchedulerOperations["waitWhilePaused"];
  life: SchedulerLifeState;
  deps: DailyRunSchedulerDeps;
  store: JobStore;
  setPhase: SchedulerOperations["setPhase"];
  isColdPersistedRunningSearch: SchedulerOperations["isColdPersistedRunningSearch"];
  rejectedSearch: SchedulerOperations["rejectedSearch"];
  waitForCondition: SchedulerOperations["waitForCondition"];
};

export function restoreOwnedSearch(
  {
    deps,
    store,
    dailyRunStore,
    emitState,
    setPhase,
  }: Pick<
    SearchPhasePorts,
    "deps" | "store" | "dailyRunStore" | "emitState" | "setPhase"
  >,
  run: ActiveRun,
  progress: SearchProgressState,
): boolean {
  if (progress.ownership.cycleSearchId !== null) {
    const current = deps.search.getStatus();
    const matchingCurrent =
      current.search && current.search.id === progress.ownership.cycleSearchId
        ? current.search
        : null;
    const persisted =
      matchingCurrent ?? store.searches.get(progress.ownership.cycleSearchId);
    if (persisted?.state === "running") {
      progress.searchId = persisted.id;
      progress.lastReportedSearchId = persisted.id;
      progress.lastReportedFoundCount = persisted.found;
      setPhase(run, "searching");
      dailyRunStore.updateCycle(run.cycleId, {
        searchId: progress.searchId,
        foundCount: progress.lastReportedFoundCount,
      });
      emitState();
    } else if (persisted && persisted.state !== "stopped") {
      const foundCount = persisted.found;
      const searchError =
        persisted.state === "failed" && foundCount === 0
          ? (persisted.error ?? "Search failed.")
          : null;
      dailyRunStore.updateCycle(run.cycleId, {
        searchId: persisted.id,
        foundCount,
      });
      emitState();
      if (searchError) throw new Error(searchError);
      return true;
    } else {
      progress.ownership.cycleSearchId = null;
    }
  }
  return false;
}

export function rememberStartedSearch(
  {
    dailyRunStore,
    emitState,
  }: Pick<SearchPhasePorts, "dailyRunStore" | "emitState">,
  run: ActiveRun,
  progress: SearchProgressState,
  startedStatus: JobSearchStatus,
) {
  progress.searchId = startedStatus.search?.id ?? null;
  progress.ownership.cycleSearchId = progress.searchId;
  progress.lastReportedSearchId = progress.searchId;
  progress.lastReportedFoundCount = startedStatus.search?.found ?? 0;
  if (progress.searchId) {
    dailyRunStore.updateCycle(run.cycleId, {
      searchId: progress.searchId,
      foundCount: progress.lastReportedFoundCount,
    });
    emitState();
  }
}

export function watchOwnedSearch(
  {
    deps,
    store,
    dailyRunStore,
    emitState,
    rejectedSearch,
  }: Pick<
    SearchPhasePorts,
    "deps" | "store" | "dailyRunStore" | "emitState" | "rejectedSearch"
  >,
  run: ActiveRun,
  progress: SearchProgressState,
) {
  const reportSearchProgress = (
    nextSearchId: string,
    nextFoundCount: number,
  ): void => {
    if (
      nextSearchId === progress.lastReportedSearchId &&
      nextFoundCount === progress.lastReportedFoundCount
    ) {
      return;
    }
    progress.lastReportedSearchId = nextSearchId;
    progress.lastReportedFoundCount = nextFoundCount;
    dailyRunStore.updateCycle(run.cycleId, {
      searchId: nextSearchId,
      foundCount: nextFoundCount,
    });
    emitState();
  };
  progress.pausedDuringSearch = false;
  progress.rejected = false;
  return {
    condition: () => {
      if (run.paused) {
        progress.pausedDuringSearch = true;
        return true;
      }
      const current = deps.search.getStatus();
      if (
        rejectedSearch(current) &&
        (!progress.searchId || current.search?.id === progress.searchId)
      ) {
        progress.rejected = true;
        return true;
      }
      if (
        current.search &&
        (!progress.searchId || current.search.id === progress.searchId)
      ) {
        reportSearchProgress(current.search.id, current.search.found);
        return current.search.state !== "running";
      }
      const persisted = progress.searchId
        ? store.searches.get(progress.searchId)
        : store.searches.latest();
      if (!persisted) return true;
      if (
        persisted.state === "running" &&
        persisted.error === NESTOR_REQUEST_REJECTED_MESSAGE
      ) {
        progress.rejected = true;
        return true;
      }
      reportSearchProgress(persisted.id, persisted.found);
      return persisted.state !== "running";
    },
    subscribe: (notify: () => void) => {
      const unsubStatus = deps.search.onStatus?.(() => notify());
      const unsubStore = store.onChange((change) => {
        if (change.cause === "found" || change.cause === "fit") notify();
      });
      run.pauseStateListeners.add(notify);
      return () => {
        run.pauseStateListeners.delete(notify);
        unsubStatus?.();
        unsubStore();
      };
    },
  };
}

export function resumeAfterSearchPause(
  run: ActiveRun,
  progress: SearchProgressState,
) {
  if (progress.rejected) throw new Error(NESTOR_REQUEST_REJECTED_MESSAGE);
  if (progress.pausedDuringSearch || run.paused) {
    // An AI-account pause keeps the parked search queue intact so recovery
    // resumes unfinished sites; manual/suspend pauses stop search cleanly.
    if (run.searchStoppedByPause) {
      progress.ownership.cycleSearchId = null;
      run.searchStoppedByPause = false;
    }
    return true;
  }
  return false;
}

export function finalizeOwnedSearch(
  {
    store,
    dailyRunStore,
    emitState,
  }: Pick<SearchPhasePorts, "store" | "dailyRunStore" | "emitState">,
  run: ActiveRun,
  progress: SearchProgressState,
) {
  const finalSearch = progress.searchId
    ? store.searches.get(progress.searchId)
    : store.searches.latest();
  const foundCount = finalSearch?.found ?? 0;
  const searchError =
    finalSearch?.state === "failed" && foundCount === 0
      ? (finalSearch.error ?? "Search failed.")
      : null;
  dailyRunStore.updateCycle(run.cycleId, {
    searchId: finalSearch?.id ?? progress.searchId,
    foundCount,
  });
  emitState();
  // If the person explicitly clicked Stop on the Search owned by this
  // Daily run (not a scheduler pause), stop the cycle cleanly instead of
  // silently advancing into scoring/shortlisting/applying.
  if (finalSearch?.state === "stopped") {
    run.stopRequested = true;
    return;
  }
  if (searchError) throw new Error(searchError);
}
