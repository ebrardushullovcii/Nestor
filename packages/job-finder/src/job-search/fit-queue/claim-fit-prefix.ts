import { type JobDetail } from "@nestor/contracts";
import { type FitBatch } from "./fit-queue-contract";
import type { FitPrefix } from "./fit-requests";
import { type FitRequests, isFitPrefixWarm } from "./fit-requests";
import { type FitBacklog } from "./fit-backlog";
import { type FitPartialBatchTimer } from "./fit-partial-batch-timer";
import { type PreparedFitBatch } from "./fit-batch-inputs";

export function claimFitPrefix(
  requests: FitRequests,
  { prefixKey, answered, asked: jobs }: PreparedFitBatch,
  batch: FitBatch,
  { backlog, timer }: { backlog: FitBacklog; timer: FitPartialBatchTimer },
) {
  const { addPending } = backlog;
  const isWarm = (prefix: FitPrefix | undefined) =>
    isFitPrefixWarm(requests, prefix);
  let asked = jobs;
  // Another queue can read the same new inputs while we are preparing
  // this batch. Claim the prefix before contacting the model.
  for (const [oldKey, oldPrefix] of requests.prefixes)
    if (oldKey !== prefixKey && !oldPrefix.active && !isWarm(oldPrefix))
      requests.prefixes.delete(oldKey);
  const prefix = requests.prefixes.get(prefixKey);
  const prefixWarm = isWarm(prefix);
  if (prefix?.active && !prefixWarm) {
    restoreFitBatchEntries(batch, backlog, (job) => !answered.has(job.id));
    if (batch.lead) timer.freshLeadDispatched = false;
    return;
  }
  const batchPrefix = prefix ?? {
    active: 0,
    warmWithSingleJob:
      requests.lastDispatchedPrefix !== undefined &&
      requests.lastDispatchedPrefix !== prefixKey,
  };
  if (!prefixWarm && batchPrefix.warmWithSingleJob) {
    // A different Fit context or employer history needs a new lead
    // request before the rest of this batch can fan out.
    const [first, ...rest] = asked;
    const remaining = new Set(rest.map((job) => job.id));
    for (const { job, queuedAt } of batch.entries)
      if (remaining.has(job.id)) {
        addPending(job.id, queuedAt);
        if (batch.freshIds?.has(job.id)) backlog.freshIds.add(job.id);
      }
    asked = [first!];
  }
  return { batchPrefix, prefixWarm, asked };
}

function restoreFitBatchEntries(
  batch: FitBatch,
  backlog: FitBacklog,
  shouldRestore: (job: JobDetail) => boolean,
) {
  const { addPending } = backlog;
  for (const { job, queuedAt } of batch.entries)
    if (shouldRestore(job)) {
      addPending(job.id, queuedAt);
      if (batch.freshIds?.has(job.id)) backlog.freshIds.add(job.id);
    }
}
