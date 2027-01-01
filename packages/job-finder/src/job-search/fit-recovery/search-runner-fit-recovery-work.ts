import type { ActiveSearch, FitQueue } from "../run/search-run-state";
import { traceEvent } from "@nestor/core/run-trace";
import { abortable, concurrency } from "../discovery/search-concurrency";
import type { createFitApplyCoordinator } from "../fit-queue/fit-apply-coordinator";
import type {
  FitContextEffects,
  FitRecoveryState,
  FitScheduleEffects,
  RunnerFitLifetime,
  RunnerFitState,
  RunnerSession,
  ScoreUnscored,
} from "../run/search-runner-context";
import type {
  JobSearchContext,
  JobSearchRunnerDeps,
} from "../discovery/job-search-runner-contracts";

import type {
  createRecoveryQueueFactory,
  FitRecoveryPass,
  FitRecoverySweep,
} from "./search-runner-fit-recovery-queue";
import { FIT_RETRY_INITIAL_MS } from "./search-runner-fit-schedule";

export function createFitRecoveryWork(
  deps: JobSearchRunnerDeps,
  state: {
    session: RunnerSession;
    fit: RunnerFitState;
    recoveryState: FitRecoveryState;
    sentFits: RunnerFitLifetime["sentFits"];
  },
  coordination: {
    applyCoordinator: ReturnType<typeof createFitApplyCoordinator>;
    createQueue: ReturnType<typeof createRecoveryQueueFactory>;
  },
  effects: FitContextEffects & Pick<FitScheduleEffects, "scheduleFit">,
) {
  const { session, fit, recoveryState, sentFits } = state;
  const { applyCoordinator, createQueue } = coordination;
  const {
    readFitContext,
    syncFitContextForView,
    enqueueSavedFits,
    scheduleFit,
  } = effects;
  return (
      controller: AbortController,
      trigger: boolean | "accessRecheck",
      readyIds: () => number[],
    ) =>
    async () => {
      const run = session.active;
      if (run && !run.record) await run.starting;
      const liveFits = run
        ? await abortable(run.ready, controller.signal)
        : null;
      let context: JobSearchContext;
      do {
        while (sentFits.paused)
          await abortable(sentFits.paused, controller.signal);
        context = await readFitContext(controller.signal);
      } while (sentFits.paused);
      const contextChanged = syncFitContextForView(context);
      applyCoordinator.clearContextSync();
      // Use the live queue, so recovery and discovery cannot score a job twice.
      if (canUseLiveFit(run, liveFits)) {
        const before = liveFits.scored;
        refreshLiveFit(
          liveFits,
          readyIds,
          { contextChanged, fit, recoveryState },
          enqueueSavedFits,
        );
        await liveFits.drain();
        return completeLiveFit(liveFits, before, controller);
      }
      const queueInput = recoveryQueueInput(deps, session, {
        controller,
        context,
      });
      const sweep: FitRecoverySweep = {
        totalScored: 0,
        needsAnotherPass: false,
        hadUnansweredJobs: false,
      };
      // Search takes over dispatch at begin(). Startup and viewport-triggered
      // passes only drain READY_FOR_FIT rows, never waking a full-DB
      // background sweep, and yield completely while Apply workers are active.
      while (canContinueFit(controller, fit)) {
        const ids = readyIds();
        if (!ids.length) break;
        if (applyCoordinator.isApplyActive()) {
          applyCoordinator.defer({ remainingCount: ids.length });
          break;
        }
        const cooldownMs = applyCoordinator.remainingRateLimitDelayMs();
        if (shouldWaitForCooldown(trigger, cooldownMs)) {
          await applyCoordinator.waitRateLimitBackoff(
            cooldownMs,
            controller.signal,
          );
          if (stopAfterCooldown(controller, readyIds, applyCoordinator)) break;
          continue;
        }

        const pass: FitRecoveryPass = { rateLimited: null, hardFailed: false };
        const { fits, cleanup } = createQueue(queueInput, sweep, pass);
        try {
          fits.refresh(ids, fit.visibleIds, false);
          await fits.drain();
        } finally {
          cleanup();
        }
        if (accountPass(fits, sweep, pass, { controller, fit })) break;
        if (pass.rateLimited !== null) {
          const retry = reportRecoveryBackoff(
            pass.rateLimited,
            readyIds,
            applyCoordinator,
          );
          if (!retry) break;
          const { delayMs, retryAt } = retry;
          await applyCoordinator.waitRateLimitBackoff(
            delayMs,
            controller.signal,
          );
          if (
            stopAfterBackoff(controller, readyIds, {
              applyCoordinator,
              retryAt,
            })
          )
            break;
          continue;
        }
        if (fits.yielded) {
          deferYieldedFit(fits, readyIds, applyCoordinator);
          break;
        }
        if (recoveryState.recoveryRefreshRequested) {
          recoveryState.recoveryRefreshRequested = false;
          continue;
        }
        break;
      }
      continueAfterSweep(sweep, controller);
      return sweep.totalScored;
    };

  function completeLiveFit(
    liveFits: FitQueue,
    before: number,
    controller: AbortController,
  ) {
    if (liveFits.needsAnotherPass && !controller.signal.aborted)
      scheduleFit(
        FIT_RETRY_INITIAL_MS,
        liveFits.hadUnansweredJobs && liveFits.scored === before,
        recoveryState.recovery?.selected,
      );
    return liveFits.scored - before;
  }

  function continueAfterSweep(
    sweep: FitRecoverySweep,
    controller: AbortController,
  ) {
    if (
      sweep.needsAnotherPass &&
      !controller.signal.aborted &&
      !applyCoordinator.deferred
    )
      scheduleFit(
        FIT_RETRY_INITIAL_MS,
        sweep.hadUnansweredJobs && sweep.totalScored === 0,
        recoveryState.recovery?.selected,
      );
  }
}

function reportRecoveryBackoff(
  hit: NonNullable<FitRecoveryPass["rateLimited"]>,
  readyIds: () => number[],
  applyCoordinator: ReturnType<typeof createFitApplyCoordinator>,
) {
  const remainingCount = readyIds().length;
  if (remainingCount === 0) return null;
  const { attempt, delayMs, retryAt } = applyCoordinator.noteRateLimit(hit);
  if (applyCoordinator.isApplyActive()) {
    applyCoordinator.defer({
      remainingCount,
      retryAt,
      rateLimited: true,
    });
    return null;
  }
  traceEvent("fit_background_rate_limit_backoff", {
    kind: "provider_http_429",
    attempt,
    delayMs,
    retryAfterMs: hit.retryAfterMs,
    remainingCount,
    reason: hit.message,
  });

  return { delayMs, retryAt };
}

function canUseLiveFit(
  run: ActiveSearch | null,
  liveFits: FitQueue | null,
): liveFits is FitQueue {
  return Boolean(run && !run.controller.signal.aborted && liveFits);
}

function canContinueFit(
  controller: AbortController,
  fit: Pick<RunnerFitState, "fitRequestRejected" | "fitRefused">,
) {
  return (
    !controller.signal.aborted && !fit.fitRequestRejected && !fit.fitRefused
  );
}

function shouldWaitForCooldown(
  trigger: NonNullable<Parameters<ScoreUnscored>[0]>,
  cooldownMs: number,
) {
  return trigger === false && cooldownMs > 0;
}

function recoveryQueueInput(
  deps: JobSearchRunnerDeps,
  session: Pick<RunnerSession, "search">,
  input: { controller: AbortController; context: JobSearchContext },
) {
  // The last search's note was for that search only.
  const fitSettings = session.search
    ? { ...session.search.settings, note: "" }
    : undefined;
  const normalConcurrency = concurrency(
    deps.concurrency?.fit ?? deps.fitRequests?.(),
    6,
  );

  return { ...input, normalConcurrency, fitSettings };
}

type ApplyCoordinator = ReturnType<typeof createFitApplyCoordinator>;
function stopAfterCooldown(
  controller: AbortController,
  readyIds: () => number[],
  applyCoordinator: ApplyCoordinator,
) {
  if (controller.signal.aborted) return true;
  if (applyCoordinator.isApplyActive()) {
    const remainingAfterCooldown = readyIds().length;
    if (remainingAfterCooldown > 0)
      applyCoordinator.defer({
        remainingCount: remainingAfterCooldown,
      });
    return true;
  }
  return false;
}

function stopAfterBackoff(
  controller: AbortController,
  readyIds: () => number[],
  wait: { applyCoordinator: ApplyCoordinator; retryAt: number },
) {
  const { applyCoordinator, retryAt } = wait;
  if (controller.signal.aborted) return true;
  if (applyCoordinator.isApplyActive()) {
    const remainingAfterWait = readyIds().length;
    if (remainingAfterWait > 0)
      applyCoordinator.defer({
        remainingCount: remainingAfterWait,
        retryAt,
        rateLimited: true,
      });
    return true;
  }
  return false;
}

function accountPass(
  fits: FitQueue,
  sweep: FitRecoverySweep,
  pass: FitRecoveryPass,
  state: {
    controller: AbortController;
    fit: Pick<RunnerFitState, "fitRequestRejected" | "fitRefused">;
  },
) {
  const { controller, fit } = state;
  if (fits.needsAnotherPass) sweep.needsAnotherPass = true;
  if (fits.hadUnansweredJobs) sweep.hadUnansweredJobs = true;
  return (
    controller.signal.aborted ||
    pass.hardFailed ||
    fit.fitRequestRejected ||
    fit.fitRefused
  );
}

function deferYieldedFit(
  fits: FitQueue,
  readyIds: () => number[],
  applyCoordinator: ApplyCoordinator,
) {
  const remaining = readyIds().length;
  if (remaining > 0)
    applyCoordinator.defer({
      remainingCount: remaining,
      retryAt: fits.yieldRetryAt,
      rateLimited: fits.yieldRateLimited,
      nextAttempt: fits.yieldNextAttempt,
    });
}

function refreshLiveFit(
  liveFits: FitQueue,
  readyIds: () => number[],
  state: {
    contextChanged: boolean;
    fit: Pick<RunnerFitState, "visibleIds">;
    recoveryState: Pick<FitRecoveryState, "recovery">;
  },
  enqueueSavedFits: FitContextEffects["enqueueSavedFits"],
) {
  const { fit, recoveryState, contextChanged } = state;
  if (recoveryState.recovery?.selected)
    liveFits.refresh(readyIds(), fit.visibleIds, true);
  else enqueueSavedFits(liveFits, contextChanged, true);
}
