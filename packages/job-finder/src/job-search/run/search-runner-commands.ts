import { jobSiteTarget, type JobSearchRecord } from "@nestor/contracts";
import type { createFitApplyCoordinator } from "../fit-queue/fit-apply-coordinator";
import type {
  BeginSearch,
  FitRecoveryState,
  FitScheduleEffects,
  RunnerFitState,
  RunnerSession,
  RunnerStores,
  SearchProgressEffects,
  SearchRateLimitEffects,
} from "./search-runner-context";
import { markStoppedSearchSources } from "./stop-persisted-search";
import type {
  JobSearchRunner,
  JobSearchRunnerDeps,
} from "../discovery/job-search-runner-contracts";

export function createSearchCommands(
  deps: JobSearchRunnerDeps,
  stores: Pick<RunnerStores, "siteRows" | "resultRows">,
  session: Pick<RunnerSession, "search" | "active">,
  effects: {
    begin: BeginSearch;
    resumeForPerson: () => Promise<JobSearchRecord> | null;
    notify: SearchProgressEffects["notify"];
  },
): Pick<JobSearchRunner, "start" | "retrySource" | "keepReading"> {
  const { siteRows, resultRows } = stores;
  const { begin, resumeForPerson, notify } = effects;
  return {
    start: async (input) => {
      deps.onExplicitStart?.();
      // Search again on a parked search continues it first.
      await resumeForPerson();
      return begin(input);
    },
    async retrySource(id) {
      deps.onExplicitStart?.();
      await resumeForPerson();
      const site = siteRows.get(id);
      if (!site) throw new Error("This source is no longer in your list.");
      const target = { ...jobSiteTarget(site), enabled: true };
      const run = session.active;
      if (run) {
        await run.starting;
        await run.ready;
        if (!run.controller.signal.aborted && run.enqueue && run.record) {
          run.enqueue(target, true);
          return structuredClone(run.record);
        }
      }
      return begin(
        { ...(session.search?.settings ?? {}), sites: { ids: [id] } },
        { targets: [target] },
      );
    },
    async keepReading(id) {
      deps.onExplicitStart?.();
      const resumed = await resumeForPerson();
      if (resumed && id === undefined) return resumed;
      const ids =
        id !== undefined
          ? [String(id)]
          : session.search
            ? resultRows.unfinishedIds(session.search.id)
            : [];
      const targets = ids.flatMap((sourceId) => {
        const site = siteRows.get(Number(sourceId));
        return site ? [{ ...jobSiteTarget(site), enabled: true }] : [];
      });
      if (targets.length === 0)
        throw new Error(
          id !== undefined
            ? "This site is no longer in your list."
            : "No site from the last search has more to read.",
        );
      const run = session.active;
      if (run) {
        await run.starting;
        await run.ready;
        if (!run.controller.signal.aborted && run.enqueue && run.record) {
          for (const target of targets) run.enqueue(target, true, true);
          run.flush?.();
          notify(true);
          return structuredClone(run.record);
        }
      }
      // A new run over just these sites, keeping the person's choices for
      // their next search as they were.
      return begin(session.search?.settings ?? {}, {
        targets,
        full: true,
        ...(session.search ? { continueFrom: session.search.id } : {}),
      });
    },
  };
}

export function createSearchStopCommands(
  deps: JobSearchRunnerDeps,
  resultRows: RunnerStores["resultRows"],
  state: {
    session: RunnerSession;
    fit: Pick<RunnerFitState, "fitRefused" | "viewScoringStopped">;
    recoveryState: Pick<FitRecoveryState, "recovery">;
    fitLifetime: AbortController;
  },
  effects: SearchProgressEffects &
    Pick<FitScheduleEffects, "clearFitContinuation"> &
    Pick<SearchRateLimitEffects, "clearRateLimitContinuationTimer"> & {
      applyCoordinator: ReturnType<typeof createFitApplyCoordinator>;
      clearProfileFitRefresh: () => void;
      clearSubscriptions: () => void;
      clearStatus: () => void;
      clearDeferralWaiters: () => void;
    },
): Pick<JobSearchRunner, "stop" | "suspend"> {
  const { session, fit, recoveryState, fitLifetime } = state;
  const {
    clearFitContinuation,
    clearProfileFitRefresh,
    applyCoordinator,
    clearRateLimitContinuationTimer,
    notify,
    finish,
    clearSubscriptions,
    clearStatus,
    clearDeferralWaiters,
  } = effects;
  return {
    stop() {
      // suspend() relinquishes the store. A later shutdown callback must
      // leave its persisted search available for the next process.
      if (fitLifetime.signal.aborted) return;
      fit.viewScoringStopped = true;
      clearFitContinuation();
      applyCoordinator.clearDefer();
      applyCoordinator.noteApplyBusy();
      clearRateLimitContinuationTimer();
      recoveryState.recovery?.controller.abort();
      clearProfileFitRefresh();
      const markStoppedSources = (searchId: string) => {
        markStoppedSearchSources(deps.store, resultRows, searchId);
        session.revision++;
      };
      if (!session.active) {
        if (session.parked || session.search?.state === "running") {
          // Stop on a parked or interrupted running search ends it as stopped,
          // preserving its saved results and durable queues.
          session.parked = null;
          fit.fitRefused = false;
          if (session.search?.state === "running") {
            markStoppedSources(session.search.id);
            session.search =
              deps.store.searches.finish(session.search.id, "stopped", null) ??
              session.search;
          }
          notify(true);
        }
        return;
      }
      const run = session.active;
      run.flush?.();
      if (run.record) {
        markStoppedSources(run.record.id);
      }
      run.controller.abort();
      run.setReady(null);
      if (run.record) {
        finish(run, "stopped");
      } else {
        if (session.active === run) session.active = null;
        notify(true);
      }
    },
    suspend() {
      fitLifetime.abort();

      clearSubscriptions();
      clearStatus();
      clearDeferralWaiters();
      clearFitContinuation();
      applyCoordinator.dispose();
      clearRateLimitContinuationTimer();
      recoveryState.recovery?.controller.abort();
      clearProfileFitRefresh();
      const run = session.active;
      if (!run) return;
      run.flush?.();
      run.suspended = true;
      run.controller.abort();
      run.setReady(null);
      session.active = null;
    },
  };
}
