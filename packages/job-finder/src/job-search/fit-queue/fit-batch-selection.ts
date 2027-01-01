import { type JobDetail } from "@nestor/contracts";
import {
  type FitLane,
  type FitBatch,
  type FitQueueConfig,
} from "./fit-queue-contract";
import { reportFitLimit } from "./fit-queue-limits";
import { type FitBacklog } from "./fit-backlog";
import { type FitPartialBatchTimer } from "./fit-partial-batch-timer";
import { type FitQueueContext } from "./fit-queue-context";
import type { bindWaitingListings } from "./fit-waiting-listings";

/**
 * One fit request: the person's evidence plus listings up to this estimate.
 * The budget bounds each batch, not the pass: a pass-wide budget let one
 * batch spend it, so a 1,800-job backlog went one request at a time with a
 * pause between passes while the other request slots sat idle.
 */
const BATCH_TOKENS = 50_000;
export const BATCH_JOBS = 48;
/** Small first batch for fresh search discoveries so scoring finishes fast and warms the shared prompt prefix. */
const FIT_LEAD_BATCH_JOBS = 2;

type TakeBatchState = { backlog: FitBacklog; timer: FitPartialBatchTimer };
type TakeBatchServices = Pick<
  FitQueueContext,
  "eligible" | "overhead" | "estimate"
> & {
  awaitFlight: ReturnType<typeof bindWaitingListings>;
};

export function bindTakeFitBatch(
  {
    deps,
    limit,
    options,
    requests,
  }: Pick<FitQueueConfig, "deps" | "limit" | "options" | "requests">,
  { backlog, timer }: TakeBatchState,
  { eligible, overhead, estimate, awaitFlight }: TakeBatchServices,
) {
  const { laneFor, hasPendingFresh, orderedPending } = backlog;
  /**
   * The next batch from the front of the queue. The first fresh discovery batch
   * flushes promptly at up to FIT_LEAD_BATCH_JOBS so inference finishes fast
   * and warms the shared prompt prefix. Subsequent short batches wait briefly
   * for more listings unless the queue is draining, a listing is visible, or
   * new employer history invalidated its score.
   * An unusually long listing goes alone with its full evidence.
   */
  const takeBatch = (
    draining: boolean,
    flushPartial: boolean,
  ): FitBatch | { blockedAt: number } | { yielded: true } | null => {
    const entries: FitBatch["entries"] = [];
    let lane: FitLane | undefined;
    let concurrencyLimit = limit;
    let tokens = overhead,
      full = false,
      employerChanged = false,
      lead = false;
    const allowLeadBatch =
      !timer.freshLeadDispatched && !draining && hasPendingFresh();
    for (const id of orderedPending()) {
      const jobLane = laneFor(id);
      if (lane && (lane === "background") !== (jobLane === "background")) {
        // Urgent work may flush a short batch without spending its slots on
        // unrelated background rows.
        full = true;
        break;
      }
      const queuedAt = backlog.pending.get(id)!;
      const wasFresh = backlog.freshIds.has(id);
      const flight = requests.inFlight.get(id);
      const job = flight ? null : deps.store.getJobForFit(id);
      if (flight) awaitFlight(id, queuedAt, wasFresh, flight);
      if (!eligible(job)) {
        backlog.pending.delete(id);
        backlog.freshIds.delete(id);
        continue;
      }
      if (!lane) {
        lane = jobLane;
        concurrencyLimit = Math.min(limit, options?.laneLimit?.(lane) ?? limit);
        if (concurrencyLimit <= 0) return { yielded: true };
        if (requests.sent.size >= concurrencyLimit)
          return { blockedAt: concurrencyLimit };
        lead =
          allowLeadBatch && lane === "priority" && backlog.freshIds.has(id);
      }
      const cost = estimate(job);
      if (exceedsBatchTokens(entries, job, tokens, cost)) {
        full = true;
        break;
      }
      entries.push({ job, queuedAt });
      employerChanged ||= backlog.employerPriority.has(id);
      tokens += cost;
      if (fitBatchIsFull(entries, lead, backlog)) {
        full = true;
        break;
      }
    }
    return finishFitBatch(
      { entries, lane, full, employerChanged, lead, concurrencyLimit },
      { draining, flushPartial },
      backlog,
    );
  };
  return takeBatch;
}

export type TakeFitBatch = ReturnType<typeof bindTakeFitBatch>;

function exceedsBatchTokens(
  entries: FitBatch["entries"],
  job: JobDetail,
  tokens: number,
  cost: number,
): boolean {
  if (entries.length && tokens + cost > BATCH_TOKENS) {
    reportFitLimit([...entries.map((entry) => entry.job), job], {
      limit: "fit_batch_tokens",
      kind: "input",
      value: BATCH_TOKENS,
      where: "job-finder/fitQueue/takeBatch",
    });
    return true;
  }
  return false;
}

function fitBatchIsFull(
  entries: FitBatch["entries"],
  lead: boolean,
  backlog: FitBacklog,
): boolean {
  if (lead && entries.length === FIT_LEAD_BATCH_JOBS) {
    return true;
  }
  if (entries.length === BATCH_JOBS) {
    if (entries.length < backlog.pending.size)
      reportFitLimit(
        entries.map(({ job }) => job),
        {
          limit: "fit_batch_jobs",
          kind: "jobs",
          value: BATCH_JOBS,
          where: "job-finder/fitQueue/takeBatch",
        },
      );
    return true;
  }
  return false;
}

function finishFitBatch(
  {
    entries,
    lane,
    full,
    employerChanged,
    lead,
    concurrencyLimit,
  }: {
    entries: FitBatch["entries"];
    lane: FitLane | undefined;
    full: boolean;
    employerChanged: boolean;
    lead: boolean;
    concurrencyLimit: number;
  },
  { draining, flushPartial }: { draining: boolean; flushPartial: boolean },
  backlog: FitBacklog,
): FitBatch | null {
  if (
    !lane ||
    (!full &&
      !draining &&
      !flushPartial &&
      lane !== "visible" &&
      !employerChanged)
  )
    return null;
  const batchFreshIds = new Set<number>();
  for (const { job } of entries) {
    backlog.pending.delete(job.id);
    if (backlog.freshIds.delete(job.id)) batchFreshIds.add(job.id);
  }
  return {
    entries,
    lane,
    concurrencyLimit,
    ...(lead ? { lead: true } : {}),
    ...(batchFreshIds.size > 0 ? { freshIds: batchFreshIds } : {}),
  };
}
