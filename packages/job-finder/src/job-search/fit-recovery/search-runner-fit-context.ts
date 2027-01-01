import { abortable } from "../discovery/search-concurrency";
import { fitContextFingerprints } from "../fit-queue/fit-input";
import type { FitQueue } from "../run/search-run-state";
import type {
  FitContextEffects,
  FitRecoveryState,
  RunnerFitLifetime,
  RunnerFitState,
  RunnerSession,
  ScoreUnscored,
  SearchProgressEffects,
} from "../run/search-runner-context";
import type {
  JobSearchContext,
  JobSearchRunnerDeps,
} from "../discovery/job-search-runner-contracts";
const PROFILE_FIT_QUIET_MS = 10_000;

/** Puts the jobs on screen that have an earlier score in the fit queue. */
export function requestVisibleFits(
  store: Pick<JobSearchRunnerDeps["store"], "requestDeferredFits">,
  fit: Pick<RunnerFitState, "visibleIds" | "viewScoringStopped">,
): number[] {
  if (fit.viewScoringStopped || !fit.visibleIds.length) return [];
  return store.requestDeferredFits(fit.visibleIds);
}

export function createSearchFitContext(
  deps: JobSearchRunnerDeps,
  fit: Pick<RunnerFitState, "visibleIds" | "viewScoringStopped">,
): FitContextEffects {
  const syncFitContextForView = (context: JobSearchContext) => {
    const { fingerprint, scoringFingerprint, legacyContext } =
      fitContextFingerprints(context);
    const changed = deps.store.syncFitContext(
      fingerprint,
      scoringFingerprint,
      legacyContext,
    );
    requestVisibleFits(deps.store, fit);
    return changed;
  };
  const enqueueSavedFits = (
    fits: FitQueue,
    contextChanged = false,
    excludeBackground = false,
  ) => {
    const background = excludeBackground
      ? new Set(deps.store.backgroundFitJobIds(Number.MAX_SAFE_INTEGER))
      : null;
    const ids = background?.size
      ? deps.store
          .unscoredJobIds(Number.MAX_SAFE_INTEGER)
          .filter((id) => !background.has(id))
      : deps.store.unscoredJobIds(Number.MAX_SAFE_INTEGER);
    fits.refresh(ids, fit.visibleIds, contextChanged);
  };
  // Only quitting cancels a fit request already sent; Stop and a new search
  // end what each queue takes next.
  const readFitContext = async (signal: AbortSignal) => {
    for (;;) {
      signal.throwIfAborted();
      const revision = deps.store.fitRevision();
      const context = await abortable(deps.readContext(), signal);
      if (revision !== deps.store.fitRevision()) continue;
      return {
        ...context,
        remoteCountsAsAnyLocation:
          deps.readRemoteCountsAsAnyLocation?.() ??
          context.remoteCountsAsAnyLocation ??
          true,
      };
    }
  };

  return { syncFitContextForView, enqueueSavedFits, readFitContext };
}

export function createProfileFitRefresh(
  state: {
    session: Pick<RunnerSession, "active">;
    recoveryState: FitRecoveryState;
  },
  lifetime: RunnerFitLifetime,
  context: FitContextEffects,
  effects: {
    notify: SearchProgressEffects["notify"];
    scoreUnscored: ScoreUnscored;
  },
) {
  const { session, recoveryState } = state;
  const { fitLifetime, sentFits } = lifetime;
  const { readFitContext, syncFitContextForView, enqueueSavedFits } = context;
  const { notify, scoreUnscored } = effects;
  let profileFitTimer: ReturnType<typeof setTimeout> | null = null;
  let releaseFitPause: (() => void) | null = null;
  const clearProfileFitRefresh = () => {
    if (profileFitTimer) clearTimeout(profileFitTimer);
    profileFitTimer = null;
    sentFits.paused = null;
    releaseFitPause?.();
    releaseFitPause = null;
  };
  const refreshProfileFits = async (timer: ReturnType<typeof setTimeout>) => {
    let refreshed = false;
    try {
      const context = await readFitContext(fitLifetime.signal);
      if (profileFitTimer !== timer) return;
      const contextChanged = syncFitContextForView(context);
      refreshed = true;
      if (contextChanged) notify();
      const fits = session.active?.fits ?? recoveryState.recoveryQueue;
      if (fits) {
        enqueueSavedFits(fits, contextChanged, fits === session.active?.fits);
      }
    } catch {
      if (profileFitTimer === timer) {
        recoveryState.recoveryError =
          "Fit scoring did not finish. Your progress is kept; retry fit to continue.";
        notify();
      }
    } finally {
      if (profileFitTimer === timer) {
        clearProfileFitRefresh();
        const fits = session.active?.fits ?? recoveryState.recoveryQueue;
        if (fits) fits.resume();
        else if (refreshed && !recoveryState.recovery && !session.active)
          void scoreUnscored().catch(() => undefined);
      }
    }
  };
  const scheduleProfileFit = () => {
    if (fitLifetime.signal.aborted) return;
    if (profileFitTimer) clearTimeout(profileFitTimer);
    sentFits.paused ??= new Promise<void>((resolve) => {
      releaseFitPause = resolve;
    });
    const timer = setTimeout(
      () => void refreshProfileFits(timer),
      PROFILE_FIT_QUIET_MS,
    );
    profileFitTimer = timer;
    timer.unref();
  };

  return { clearProfileFitRefresh, scheduleProfileFit };
}
