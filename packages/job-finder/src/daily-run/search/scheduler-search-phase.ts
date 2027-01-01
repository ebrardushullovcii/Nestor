import {
  type JobSearchStatus,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  resolveDailyRunMinFit,
  dailyRunPickyForMinFit,
  JobSearchSettingsSchema,
} from "@nestor/contracts";
import {
  type SchedulerOperations,
  type ActiveRun,
  dailyWorkStopped,
} from "../lifecycle/scheduler-state";
import {
  type SearchPhasePorts,
  type SearchProgressState,
  restoreOwnedSearch,
  rememberStartedSearch,
  watchOwnedSearch,
  resumeAfterSearchPause,
  finalizeOwnedSearch,
} from "./scheduler-owned-search";
import {
  readPriorSearch,
  adoptMatchingSearch,
  shouldWaitForOtherSearch,
  watchOtherSearch,
  resumeOwnedSearchAfterWaiting,
  shouldInspectBrowserState,
  coldPriorSearchId,
  resumedUnrelatedSearch,
} from "./scheduler-manual-search";
import type {
  SchedulerResources,
  SchedulerBindings,
} from "../lifecycle/scheduler-bindings";
import { bindSchedulerOperation } from "../cycle/scheduler-operation";

function rejectedSearch(status: JobSearchStatus): boolean {
  return (
    status.parked?.requestRejected === true ||
    (status.search?.state === "running" &&
      status.search.error === NESTOR_REQUEST_REJECTED_MESSAGE)
  );
}

function isColdPersistedRunningSearch(
  { rejectedSearch }: { rejectedSearch: SchedulerOperations["rejectedSearch"] },
  status: JobSearchStatus,
): boolean {
  return (
    status.search?.state === "running" &&
    status.fitRunning === false &&
    !status.parked &&
    status.sourceRevision === 0 &&
    !rejectedSearch(status)
  );
}

async function runSearchPhase(
  ports: SearchPhasePorts,
  run: ActiveRun,
): Promise<void> {
  const {
    sitesStore,
    dailyRunStore,
    readSettings,
    emitState,
    waitWhilePaused,
    life,
    deps,
    setPhase,
    isColdPersistedRunningSearch,
    waitForCondition,
  } = ports;
  const enabledSites = sitesStore.list({ filter: "enabled", limit: 1 });
  const schedule = dailyRunStore.readSchedule();
  const settings = await readSettings();
  const minFit = resolveDailyRunMinFit(
    schedule.minFit,
    settings.aiBehavior?.jobSearch?.selectivity,
  );
  const picky = dailyRunPickyForMinFit(minFit);
  if (enabledSites.enabledTotal === 0) {
    dailyRunStore.updateCycle(run.cycleId, {
      foundCount: 0,
      error: "No job sites are enabled in Find jobs.",
    });
    emitState();
    return;
  }

  const searchSettings = JobSearchSettingsSchema.parse({
    depth: "quick",
    postedWithin: schedule.postedWithin,
    sites: { all: true, except: [] },
    picky,
    note: "",
  });

  const ownership: SearchProgressState["ownership"] = { cycleSearchId: null };

  for (;;) {
    await waitWhilePaused(run);
    if (dailyWorkStopped(run, life)) return;

    const progress: SearchProgressState = {
      ownership,
      searchId: null,
      lastReportedSearchId: null,
      lastReportedFoundCount: 0,
      pausedDuringSearch: false,
      rejected: false,
    };

    if (restoreOwnedSearch(ports, run, progress)) return;

    if (progress.searchId === null) {
      const prior = readPriorSearch(ports);

      const needsSearch = !adoptMatchingSearch(ports, run, progress, {
        prior,
        searchSettings,
      });
      if (needsSearch && shouldWaitForOtherSearch(prior, searchSettings)) {
        const wait = watchOtherSearch(ports, run, searchSettings);
        await waitForCondition(run, wait.condition, wait.subscribe);
        if (dailyWorkStopped(run, life)) return;
        if (resumeOwnedSearchAfterWaiting(ports, run, wait)) continue;
      }
      if (needsSearch) {
        if (
          shouldInspectBrowserState(deps, run) &&
          (await Promise.resolve(deps.isBrowserClosedByPerson!()).catch(
            () => false,
          ))
        ) {
          run.stopRequested = true;
          return;
        }

        setPhase(run, "searching");
        run.searchStoppedByPause = false;
        const priorColdSearchId = coldPriorSearchId(prior);
        const startedStatus = await deps.search.start(searchSettings);
        if (
          resumedUnrelatedSearch({
            startedStatus,
            priorColdSearchId,
            searchSettings,
            isColdPersistedRunningSearch,
          })
        )
          continue;
        rememberStartedSearch(ports, run, progress, startedStatus);
      }
    }

    const watch = watchOwnedSearch(ports, run, progress);
    await waitForCondition(run, watch.condition, watch.subscribe);

    if (dailyWorkStopped(run, life)) return;
    if (resumeAfterSearchPause(run, progress)) continue;

    finalizeOwnedSearch(ports, run, progress);
    return;
  }
}

export function bindSearchPhaseOperations(
  resources: Pick<
    SchedulerResources,
    "sitesStore" | "dailyRunStore" | "life" | "deps" | "store"
  >,
  operations: () => Pick<
    SchedulerBindings,
    | "readSettings"
    | "emitState"
    | "waitWhilePaused"
    | "setPhase"
    | "isColdPersistedRunningSearch"
    | "waitForCondition"
  >,
) {
  return {
    isColdPersistedRunningSearch: bindSchedulerOperation(
      isColdPersistedRunningSearch,
      () => ({
        rejectedSearch,
      }),
    ),
    runSearchPhase: bindSchedulerOperation(runSearchPhase, () => ({
      sitesStore: resources.sitesStore,
      dailyRunStore: resources.dailyRunStore,
      readSettings: operations().readSettings,
      emitState: operations().emitState,
      waitWhilePaused: operations().waitWhilePaused,
      life: resources.life,
      deps: resources.deps,
      store: resources.store,
      setPhase: operations().setPhase,
      isColdPersistedRunningSearch: operations().isColdPersistedRunningSearch,
      rejectedSearch,
      waitForCondition: operations().waitForCondition,
    })),
  };
}
