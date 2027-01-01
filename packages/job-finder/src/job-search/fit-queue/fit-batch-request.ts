import { abortable } from "../discovery/search-concurrency";
import {
  withModelRequestYield,
  withoutModelRequestYield,
  type ModelRequestYieldControl,
} from "@nestor/ai-providers";
import { normalizeEmployerKey, type JobDetail } from "@nestor/contracts";
import { runTraceEnabled, traceEvent } from "@nestor/core/run-trace";
import { type JobSearchContext } from "../discovery/job-search-runner-contracts";
import { type FitBatch, type FitQueueConfig } from "./fit-queue-contract";
import { type FitRequests } from "./fit-requests";
import { type PersistFitBatch } from "./fit-batch-persistence";
import { type PreparedFitBatch } from "./fit-batch-inputs";

type FitBatchWireInput = Pick<
  PreparedFitBatch,
  "companyHistory" | "assessmentDate" | "asked"
> & {
  current: JobSearchContext;
  prefixWarm: boolean;
};

export function createFitTrace(
  batch: FitBatch,
  { answered }: PreparedFitBatch,
  requests: FitRequests,
) {
  const tracing = runTraceEnabled();
  const startedAt = requests.now();
  const oldest = tracing
    ? Math.min(
        ...batch.entries.flatMap(({ job, queuedAt }) =>
          answered.has(job.id) ? [] : [queuedAt],
        ),
      )
    : startedAt;

  const usage: {
    inputTokens: number | null;
    cachedInputTokens: number | null;
    reasoningTokens: number | null;
  } = {
    inputTokens: null,
    cachedInputTokens: null,
    reasoningTokens: null,
  };
  return { tracing, startedAt, oldest, usage };
}

export function startFitRequest(
  {
    deps,
    settings,
    requests,
  }: Pick<FitQueueConfig, "deps" | "settings" | "requests">,
  {
    asked,
    companyHistory,
    current,
    prefixWarm,
    assessmentDate,
  }: FitBatchWireInput,
  { tracing, usage: tokenUsage }: ReturnType<typeof createFitTrace>,
  {
    effectiveYieldControl,
    persist,
  }: {
    effectiveYieldControl: ModelRequestYieldControl;
    persist: PersistFitBatch;
  },
) {
  return abortable(
    withModelRequestYield(effectiveYieldControl, () =>
      deps.engine.fitJobs({
        jobs: asked.map((job) => {
          const facts = companyHistory.get(normalizeEmployerKey(job.company));
          return {
            ...job,
            fit: null,
            ...(facts ? { companyApplicationHistory: facts } : {}),
          };
        }),
        context: current,
        signal: requests.signal,
        prefixWarm,
        assessmentDate,
        onBatch: (fits) => withoutModelRequestYield(() => persist([...fits])),
        ...(tracing
          ? {
              onUsage: (usage) => {
                tokenUsage.inputTokens =
                  (tokenUsage.inputTokens ?? 0) + usage.inputTokens;
                tokenUsage.cachedInputTokens =
                  (tokenUsage.cachedInputTokens ?? 0) + usage.cachedInputTokens;
                tokenUsage.reasoningTokens =
                  (tokenUsage.reasoningTokens ?? 0) + usage.reasoningTokens;
              },
            }
          : {}),
        ...(settings?.note ? { request: settings.note } : {}),
        ...(settings?.postedWithin
          ? { postedWithin: settings.postedWithin }
          : {}),
      }),
    ),
    requests.signal,
  );
}

export function traceCompletedFitBatch(
  batch: FitBatch,
  {
    asked,
    prefixWarm,
    completedAt,
  }: { asked: JobDetail[]; prefixWarm: boolean; completedAt: number },
  { tracing, oldest, startedAt, usage }: ReturnType<typeof createFitTrace>,
) {
  const { inputTokens, cachedInputTokens, reasoningTokens } = usage;
  if (tracing) {
    traceEvent("fit_batch_completed", {
      batchSize: asked.length,
      lane: batch.lane,
      queueWaitMs: Math.max(0, startedAt - oldest),
      concurrencyLimit: prefixWarm ? batch.concurrencyLimit : 1,
      prefixWarm,
      inputTokens,
      cachedInputTokens,
      cachedInputSharePct:
        inputTokens && cachedInputTokens !== null
          ? (100 * cachedInputTokens) / inputTokens
          : null,
      reasoningTokens,
      durationMs: Math.max(0, completedAt - startedAt),
    });
  }
}
