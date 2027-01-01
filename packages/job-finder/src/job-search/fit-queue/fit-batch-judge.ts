import type { JobSearchRunnerDeps } from "../discovery/job-search-runner-contracts";
import {
  getModelRequestYield,
  type ModelRequestYieldControl,
} from "@nestor/ai-providers";
import { yieldToEventLoop } from "@nestor/core";
import { type JobDetail } from "@nestor/contracts";
import {
  type FitBatch,
  type FitQueueOptions,
  type FitQueueConfig,
} from "./fit-queue-contract";
import type { FitPrefix, FitRequests } from "./fit-requests";
import { type FitBacklog } from "./fit-backlog";
import {
  type FitPrefixState,
  type FitWork,
  type FitOutcome,
} from "./fit-queue-state";
import { type FitPartialBatchTimer } from "./fit-partial-batch-timer";
import { type FitQueueContext } from "./fit-queue-context";
import { bindFitPersistence } from "./fit-batch-persistence";
import { prepareFitBatch } from "./fit-batch-inputs";
import { claimFitPrefix } from "./claim-fit-prefix";
import {
  createFitTrace,
  startFitRequest,
  traceCompletedFitBatch,
} from "./fit-batch-request";

interface FitJudgeState {
  backlog: FitBacklog;
  work: FitWork;
  outcome: FitOutcome;
  timer: FitPartialBatchTimer;
  prefixState: FitPrefixState;
}

export function bindFitBatchJudge(
  config: FitQueueConfig,
  state: FitJudgeState,
  { liveContext, eligible }: Pick<FitQueueContext, "liveContext" | "eligible">,
  {
    pump,
    effectiveYieldControl,
  }: { pump: () => void; effectiveYieldControl: ModelRequestYieldControl },
) {
  const { signal, onError, onProgress, requests } = config;
  const { backlog, work, outcome, timer, prefixState } = state;

  const deferUnanswered = (jobs: JobDetail[], error: unknown) => {
    if (signal.aborted) return;
    onError(error);
    // An account refusal, rate limit or Stop may have parked this queue.
    if (signal.aborted || !jobs.length) return;
    for (const { id } of jobs) backlog.seen.delete(id);
    outcome.unanswered = true;
  };
  return async (batch: FitBatch, prefixWasWarm: boolean) => {
    const jobs = batch.entries.map(({ job }) => job);

    let release!: () => void;
    const flight = new Promise<void>((resolve) => {
      release = resolve;
    });
    for (const job of jobs) {
      work.inFlight.add(job.id);
      requests.inFlight.set(job.id, flight);
    }
    requests.sent.add(flight);
    work.judging += jobs.length;
    work.readingContext++;
    onProgress();
    let activePrefix: FitPrefix | undefined;
    try {
      // Answers that land together start as many batches together. Each one's
      // reads take a turn of their own, so the window can respond in between.
      const { current, revision } = await yieldToEventLoop()
        .then(liveContext)
        .finally(() => {
          work.readingContext--;
        });
      if (signal.aborted) return;
      if (holdFitBatch(batch, config, { backlog, outcome, timer })) return;
      const prepared = prepareFitBatch(
        config,
        { current, revision, jobs },
        eligible,
        prefixState,
      );
      if (!prepared?.asked.length) return;
      const claim = claimFitPrefix(requests, prepared, batch, {
        backlog,
        timer,
      });
      if (!claim) return;
      const { batchPrefix, prefixWarm, asked } = claim;
      const { answered, companyHistory, assessmentDate, prefixKey } = prepared;
      activePrefix = batchPrefix;
      batchPrefix.active++;
      requests.prefixes.set(prefixKey, batchPrefix);
      requests.lastDispatchedPrefix = prefixKey;
      const persist = bindFitPersistence(
        config,
        { eligible, liveContext },
        { backlog, outcome },
        prepared,
      );
      const trace = createFitTrace(batch, prepared, requests);
      let updates: Awaited<
        ReturnType<JobSearchRunnerDeps["engine"]["fitJobs"]>
      >;
      try {
        const request = startFitRequest(
          config,
          { asked, companyHistory, current, prefixWarm, assessmentDate },
          trace,
          { effectiveYieldControl, persist },
        );
        // A new queue can reuse a prefix warmed by an earlier queue.
        if (!prefixWasWarm && prefixWarm) pump();
        updates = await request;
      } catch (error) {
        requests.signal.throwIfAborted();
        const yieldHit = getModelRequestYield(error);
        if (yieldHit) {
          recordFitYield(
            yieldHit,
            { signal, outcome },
            { asked, answered, backlog },
          );
          return;
        }
        // Keep streamed answers. The runner retries the rest in its delayed pass.
        deferUnanswered(
          asked.filter((job) => !answered.has(job.id)),
          error,
        );
        return;
      }
      requests.signal.throwIfAborted();
      await persist(updates);
      completeFitResponse(
        batch,
        { asked, answered, batchPrefix, prefixWarm, updates, trace },
        requests,
        deferUnanswered,
      );
    } catch (error) {
      if (!signal.aborted) onError(error);
    } finally {
      releaseFitBatch(
        { activePrefix, jobs, flight, release },
        { work, requests, onProgress },
      );
    }
  };
}

function restoreWaitingBatch(batch: FitBatch, backlog: FitBacklog): void {
  const { addPending } = backlog;
  for (const { job, queuedAt } of batch.entries) {
    addPending(job.id, queuedAt);
    if (batch.freshIds?.has(job.id)) backlog.freshIds.add(job.id);
  }
}

export function fitRequestYieldControl(
  signal: AbortSignal,
  options: FitQueueOptions | undefined,
): ModelRequestYieldControl {
  return {
    shouldYield: () =>
      signal.aborted || Boolean(options?.yieldControl?.shouldYield()),
    onYield: (wake) => {
      const unsubOuter = options?.yieldControl?.onYield?.(wake);
      if (signal.aborted) {
        wake();
        return () => {
          unsubOuter?.();
        };
      }
      signal.addEventListener("abort", wake, { once: true });
      return () => {
        signal.removeEventListener("abort", wake);
        unsubOuter?.();
      };
    },
    ...(options?.yieldControl?.initialAttempt !== undefined
      ? { initialAttempt: options.yieldControl.initialAttempt }
      : {}),
  };
}

function recordFitYield(
  yieldHit: NonNullable<ReturnType<typeof getModelRequestYield>>,
  { signal, outcome }: { signal: AbortSignal; outcome: FitOutcome },
  {
    asked,
    answered,
    backlog,
  }: { asked: JobDetail[]; answered: Set<number>; backlog: FitBacklog },
) {
  if (!signal.aborted) {
    outcome.transportYielded = true;
    outcome.yieldRetryAt = Math.max(outcome.yieldRetryAt, yieldHit.retryAt);
    outcome.yieldNextAttempt = Math.max(
      outcome.yieldNextAttempt,
      yieldHit.nextAttempt,
    );
    if (yieldHit.rateLimited) outcome.yieldRateLimited = true;
  }
  for (const job of asked) {
    if (!answered.has(job.id)) {
      backlog.seen.delete(job.id);
    }
  }
}

function completeFitResponse(
  batch: FitBatch,
  {
    asked,
    answered,
    batchPrefix,
    prefixWarm,
    updates,
    trace,
  }: {
    asked: JobDetail[];
    answered: Set<number>;
    batchPrefix: FitPrefix;
    prefixWarm: boolean;
    updates: Awaited<ReturnType<JobSearchRunnerDeps["engine"]["fitJobs"]>>;
    trace: ReturnType<typeof createFitTrace>;
  },
  requests: FitRequests,
  deferUnanswered: (jobs: JobDetail[], error: unknown) => void,
) {
  // A completed provider response that returned at least one fit has
  // already written the shared prompt prefix to cache; one omitted job ID
  // should not re-cool the prefix and serialize subsequent batches.
  const completedAt = requests.now();
  if (updates.length > 0) {
    batchPrefix.warmedAt = completedAt;
    batchPrefix.warmWithSingleJob = false;
  }
  // Superseded returned judgments are not technical omissions.
  for (const update of updates) answered.add(update.id);
  const missing = asked.filter((job) => !answered.has(job.id));
  if (missing.length) {
    deferUnanswered(
      missing,
      new Error(
        `Fit response omitted job ids: ${missing.map((job) => job.id).join(", ")}. Their listings remain saved and unscored.`,
      ),
    );
    return;
  }
  // A stream delta reports progress, not a completed cache write. Keep
  // the first batch alone until its request has completed successfully.
  batchPrefix.warmedAt = completedAt;
  batchPrefix.warmWithSingleJob = false;
  traceCompletedFitBatch(batch, { asked, prefixWarm, completedAt }, trace);
}

export type FitBatchJudge = ReturnType<typeof bindFitBatchJudge>;

function releaseFitBatch(
  {
    activePrefix,
    jobs,
    flight,
    release,
  }: {
    activePrefix: FitPrefix | undefined;
    jobs: JobDetail[];
    flight: Promise<void>;
    release: () => void;
  },
  {
    work,
    requests,
    onProgress,
  }: { work: FitWork; requests: FitRequests; onProgress: () => void },
) {
  if (activePrefix) activePrefix.active--;
  for (const job of jobs) {
    work.inFlight.delete(job.id);
    if (requests.inFlight.get(job.id) === flight)
      requests.inFlight.delete(job.id);
  }
  requests.sent.delete(flight);
  release();
  work.judging -= jobs.length;
  onProgress();
  for (const wake of [...requests.wake]) wake();
}

function holdFitBatch(
  batch: FitBatch,
  {
    limit,
    options,
    requests,
  }: Pick<FitQueueConfig, "limit" | "options" | "requests">,
  {
    backlog,
    outcome,
    timer,
  }: Pick<FitJudgeState, "backlog" | "outcome" | "timer">,
): boolean {
  // An edit or active Apply wave can arrive while this batch is reading its
  // inputs, before the request is sent. Return its IDs to the queue without
  // hitting the provider.
  const currentLimit = Math.min(
    limit,
    options?.laneLimit?.(batch.lane) ?? limit,
  );
  if (requests.paused || currentLimit <= 0) {
    if (currentLimit <= 0) outcome.laneYielded = true;
    restoreWaitingBatch(batch, backlog);
    if (batch.lead) timer.freshLeadDispatched = false;
    return true;
  }
  return false;
}
