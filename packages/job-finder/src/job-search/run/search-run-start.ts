import { withModelUsageContext } from "@nestor/ai-providers";
import type { JobDiscoveryTarget, JobSearchRecord } from "@nestor/contracts";
import { JobSearchSettingsSchema } from "@nestor/contracts";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { errorMessage } from "../discovery/search-concurrency";
import type { createSearchPlanning } from "./search-run-planning";
import type { ActiveSearch, FitQueue } from "./search-run-state";
import type {
  BeginSearch,
  ExecuteSearch,
  FitContextEffects,
  FitRecoveryState,
  ForcedSearch,
  RunnerFitLifetime,
  RunnerFitState,
  RunnerSession,
  SearchStatusEffects,
} from "./search-runner-context";
import type {
  JobSearchContext,
  JobSearchRunnerDeps,
} from "../discovery/job-search-runner-contracts";

/**
 * Forced sites run alone, ahead of any pending sign-in. Full reads them
 * whole. The record keeps the input as the choices for the next search.
 */
export function createSearchStart(
  deps: JobSearchRunnerDeps,
  state: {
    session: RunnerSession;
    fit: Pick<RunnerFitState, "viewScoringStopped">;
    recoveryState: Pick<FitRecoveryState, "recovery">;
    sentFits: RunnerFitLifetime["sentFits"];
  },
  planning: {
    prepareTargets: ReturnType<typeof createSearchPlanning>;
    clearDefer: () => void;
    execute: ExecuteSearch;
  },
  effects: SearchStatusEffects &
    Pick<FitContextEffects, "readFitContext" | "syncFitContextForView"> & {
      parkRejectedRequest: () => void;
      wakeDeferralWaiters: () => void;
    },
): BeginSearch {
  const { session, fit, recoveryState, sentFits } = state;
  const { prepareTargets, clearDefer, execute } = planning;
  const {
    readFitContext,
    syncFitContextForView,
    withProviderProgress,
    parkRejectedRequest,
    finish,
    notify,
    wakeDeferralWaiters,
  } = effects;
  const begin: BeginSearch = (input, forced, resume) => {
    if (session.active)
      return session.active.record
        ? Promise.resolve(structuredClone(session.active.record))
        : session.active.starting!;
    const settings = JobSearchSettingsSchema.parse(input);
    clearDefer();
    fit.viewScoringStopped = false;
    recoveryState.recovery?.controller.abort();
    let setReady!: (fits: FitQueue | null) => void;
    const ready = new Promise<FitQueue | null>((resolve) => {
      setReady = resolve;
    });
    const run: ActiveSearch = {
      controller: new AbortController(),
      record: resume ?? null,
      fits: null,
      starting: null,
      ready,
      setReady,
    };
    session.active = run;
    run.starting = Promise.resolve()
      .then(async () => {
        const context = await readFitContext(run.controller.signal);
        run.controller.signal.throwIfAborted();
        // A search's note shapes the fit of the jobs it finds; it is not a
        // reason to judge every saved job again.
        if (!sentFits.paused) syncFitContextForView(context);
        deps.store.restoreAgeHidden(
          settings.postedWithin === "any"
            ? null
            : Date.now() -
                (settings.postedWithin === "week" ? 7 : 30) * 86_400_000,
        );
        await yieldTurn();
        run.controller.signal.throwIfAborted();

        const { targets, fullIds } = prepareTargets(run, settings, context, {
          forced,
          resume,
        });
        session.search = run.record;
        session.revision++;
        const started = structuredClone(run.record!);
        launchSearch(run, context, targets, { forced, resume, fullIds });
        notify(true);
        return started;
      })
      .catch((error: unknown) => {
        run.setReady(null);
        if (session.active === run) session.active = null;
        wakeDeferralWaiters();
        throw error;
      });
    return run.starting;
  };

  return begin;

  function launchSearch(
    run: ActiveSearch,
    context: JobSearchContext,
    targets: JobDiscoveryTarget[],
    execution: {
      forced: ForcedSearch | undefined;
      resume: JobSearchRecord | undefined;
      fullIds: Set<string> | undefined;
    },
  ) {
    const { forced, resume, fullIds } = execution;
    void yieldTurn()
      .then(() =>
        withProviderProgress(
          () =>
            withModelUsageContext({ searchId: run.record!.id }, () =>
              execute(run, context, targets, {
                ids: new Set(forced?.targets.map((target) => target.id)),
                full: forced?.full ?? false,
                freshStart: !resume,
                ...(fullIds ? { fullIds } : {}),
                ...(forced?.rateLimitContinuation
                  ? { rateLimitContinuation: forced.rateLimitContinuation }
                  : {}),
              }),
            ),
          () => {
            if (session.active === run && !run.controller.signal.aborted)
              parkRejectedRequest();
          },
        ),
      )
      .catch((error: unknown) => {
        finish(
          run,
          run.controller.signal.aborted ? "stopped" : "failed",
          errorMessage(error),
        );
        run.setReady(null);
      });
  }
}
