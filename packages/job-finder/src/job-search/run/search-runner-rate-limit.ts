import {
  isRunnableJobDiscoveryTarget,
  jobSiteTarget,
  type JobDiscoveryTarget,
} from "@nestor/contracts";
import { traceEvent } from "@nestor/core/run-trace";
import type { PipelineInput } from "../discovery/pipeline-context";
import type {
  ActiveSearch,
  PendingRateLimitContinuation,
} from "./search-run-state";
import type {
  BeginSearch,
  RunnerFitState,
  RunnerSession,
  RunnerStores,
  SearchExecution,
  SearchRateLimitEffects,
} from "./search-runner-context";
import { type SourceWork } from "./source-work";
import type { JobSearchRunnerDeps } from "../discovery/job-search-runner-contracts";

const MAX_TIMEOUT_MS = 2_147_483_647;

export function createSearchRateLimitContinuation(
  deps: JobSearchRunnerDeps,
  stores: Pick<RunnerStores, "siteRows" | "resultRows">,
  state: {
    session: RunnerSession;
    fit: Pick<RunnerFitState, "fitRequestRejected">;
    fitLifetime: AbortController;
  },
  begin: BeginSearch,
): SearchRateLimitEffects {
  const { siteRows, resultRows } = stores;
  const { session, fit, fitLifetime } = state;
  const clearRateLimitContinuationTimer = () => {
    if (session.rateLimitContinuation)
      clearTimeout(session.rateLimitContinuation);
    session.rateLimitContinuation = null;
  };
  const continueRateLimitedSources = async () => {
    if (fitLifetime.signal.aborted || session.parked || fit.fitRequestRejected)
      return;
    const pending = resultRows.pendingRateLimitContinuations();
    if (!pending.length) return;
    const now = Date.now();
    const due = pending.filter((entry) => entry.retryAt <= now);
    if (!due.length) {
      scheduleRateLimitContinuation();
      return;
    }
    if (session.active) return;
    const batchSearchId = due[0]!.searchId;
    const batch: PendingRateLimitContinuation[] = [];
    const targets: JobDiscoveryTarget[] = [];
    for (const entry of due) {
      if (entry.searchId !== batchSearchId) continue;
      const numericId = Number(entry.sourceId);
      const site = Number.isInteger(numericId) ? siteRows.get(numericId) : null;
      const target = Number.isInteger(numericId)
        ? site && jobSiteTarget(site)
        : entry.target;
      if (
        !target ||
        !isRunnableJobDiscoveryTarget(target) ||
        target.startingUrl !== entry.target.startingUrl
      ) {
        // Retire only the timer. Work belongs to the old address and may
        // still be resumed if the person restores or re-enables it.
        resultRows.clearRateLimitContinuation(entry.searchId, entry.sourceId);
        continue;
      }
      batch.push(entry);
      targets.push(target);
    }
    if (!targets.length) {
      scheduleRateLimitContinuation();
      return;
    }
    const originalSettings =
      deps.store.searches.get(batchSearchId)?.settings ??
      session.search?.settings ??
      {};
    await begin(originalSettings, {
      targets,
      full: true,
      continueFrom: batchSearchId,
      rateLimitContinuation: {
        resumedAt: now,
        entries: batch,
      },
    });
  };
  const scheduleRateLimitContinuation = () => {
    clearRateLimitContinuationTimer();
    if (fitLifetime.signal.aborted || session.parked || fit.fitRequestRejected)
      return;
    const pending = resultRows.pendingRateLimitContinuations();
    if (!pending.length) return;
    const delay = Math.max(0, pending[0]!.retryAt - Date.now());
    session.rateLimitContinuation = setTimeout(
      () => {
        session.rateLimitContinuation = null;
        void continueRateLimitedSources().catch(() => undefined);
      },
      Math.min(delay, MAX_TIMEOUT_MS),
    );
    session.rateLimitContinuation.unref();
  };

  return { clearRateLimitContinuationTimer, scheduleRateLimitContinuation };
}

export function createRunRateLimitProgress(
  run: ActiveSearch,
  states: Map<string, SourceWork>,
  resultRows: RunnerStores["resultRows"],
  forced: SearchExecution,
) {
  const scheduledRateLimits = new Map<
    string,
    { pacingHost: string; retryAt: number; remainingCount: number }
  >();
  const resumedRateLimits = new Map(
    (forced.rateLimitContinuation?.entries ?? []).map((entry) => [
      entry.sourceId,
      {
        continuedFromSearchId: entry.searchId,
        host: entry.pacingHost,
        retryAt: entry.retryAt,
        resumedAt: forced.rateLimitContinuation!.resumedAt,
        initialRemainingCount: entry.urls.length,
      },
    ]),
  );
  const emitScheduledRateLimit = (sourceId: string) => {
    const scheduled = scheduledRateLimits.get(sourceId);
    if (!scheduled) return;
    scheduledRateLimits.delete(sourceId);
    traceEvent("search_rate_limit_continuation_scheduled", {
      kind: "site_http_429",
      searchId: run.record!.id,
      sourceId,
      host: scheduled.pacingHost,
      retryAt: scheduled.retryAt,
      retryAtIso: new Date(scheduled.retryAt).toISOString(),
      remainingCount: scheduled.remainingCount,
    });
  };
  const emitResumedRateLimit = (
    sourceId: string,
    state: SourceWork["row"]["state"],
  ) => {
    const resumed = resumedRateLimits.get(sourceId);
    if (!resumed) return;
    resumedRateLimits.delete(sourceId);
    const remainingCount = resultRows.cardUrls(run.record!.id, sourceId).length;
    const settledCount = Math.max(
      0,
      resumed.initialRemainingCount - remainingCount,
    );
    traceEvent("search_rate_limit_continuation_resumed", {
      kind: "site_http_429",
      searchId: run.record!.id,
      continuedFromSearchId: resumed.continuedFromSearchId,
      sourceId,
      host: resumed.host,
      retryAt: resumed.retryAt,
      resumedAt: resumed.resumedAt,
      resumedAtIso: new Date(resumed.resumedAt).toISOString(),
      remainingCount,
      settledCount,
      state,
    });
  };

  const onPersistentRateLimit: NonNullable<
    PipelineInput["onPersistentRateLimit"]
  > = ({ source, url, pacingHost, retryAt }) => {
    const persisted = resultRows.scheduleRateLimitContinuation({
      searchId: run.record!.id,
      sourceId: source.target.id,
      pacingHost,
      retryAt,
      urls: [url],
    });
    if (persisted) scheduledRateLimits.set(source.target.id, persisted);
  };

  const finishRateLimitProgress = () => {
    for (const sourceId of [...resumedRateLimits.keys()]) {
      const state = states.get(sourceId)?.row.state ?? "partial";
      emitResumedRateLimit(sourceId, state);
    }
    for (const sourceId of [...scheduledRateLimits.keys()]) {
      emitScheduledRateLimit(sourceId);
    }
  };
  return {
    emitScheduledRateLimit,
    emitResumedRateLimit,
    onPersistentRateLimit,
    finishRateLimitProgress,
  };
}
