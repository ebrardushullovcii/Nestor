import { isModelOutputLimit, isModelInputLimit } from "@nestor/agent-runtime";
import { candidateZoneOffsets } from "../../shared-eligibility";
import { z } from "zod";
import type { JobFitUpdate } from "@nestor/contracts";
import { fitSchema, fitResponseSchema } from "../listing-fit-response";
import {
  shareDescriptionBlocks,
  shareDescriptionEndings,
} from "../prompt-material";
import { mapConcurrent, batches, ask } from "../model/ask-model";
import {
  FIT_INSTRUCTION,
  type ListingFitJob,
  fitListing,
  toFitUpdate,
  type FitJobsInput,
  FitRun,
} from "./fit-request";

/** Asks about one batch. Returns the jobs that still need an answer. */
async function judgeFits(
  run: FitRun,
  batch: ListingFitJob[],
): Promise<ListingFitJob[]> {
  const { descriptionEndings, listings: withSharedEndings } =
    shareDescriptionEndings(batch.map((job) => fitListing(run, job)));
  const { descriptionBlocks, listings } =
    shareDescriptionBlocks(withSharedEndings);
  const answer = await ask(run.input, {
    instruction: FIT_INSTRUCTION,
    data: {
      ...run.stableContext,
      ...(run.input.request ? { request: run.input.request } : {}),
      assessmentDate: run.assessmentDate,
      ...candidateZoneOffsets(run.input.profile.timeZone, run.assessmentDate),
      ...(run.input.postedWithin
        ? { postedWithin: run.input.postedWithin }
        : {}),
      ...(descriptionBlocks ? { descriptionBlocks } : {}),
      ...(descriptionEndings.length ? { descriptionEndings } : {}),
      listings,
      ...(batch.some((job) => run.repairIssues.has(job.id))
        ? {
            repair: batch.map((job) => ({
              id: job.id,
              issues: run.repairIssues.get(job.id) ?? ["missing_judgment"],
            })),
          }
        : {}),
    },

    // Validate rows independently: one malformed judgment must not
    // discard other complete judgments from the same response.
    schema: z.object({ fits: z.array(z.unknown()) }),

    reasoningTask: "fit_batch",
    jsonSchema: fitResponseSchema(),
    leadText: run.lead,
    leadEnd: run.leadEnd,
    fitBatch: {
      canSplit: batch.length > 1,
      prefixWarm: run.input.prefixWarm === true,
    },
  }).catch((error: unknown) => {
    run.input.signal?.throwIfAborted();
    if (!(error instanceof SyntaxError) && !(error instanceof z.ZodError))
      throw error;
    for (const job of batch) run.repairIssues.set(job.id, [error.message]);
    return null;
  });
  if (!answer) return batch;
  const ids = new Set(batch.map((job) => String(job.id)));
  const rows = answer.fits.flatMap((row) => {
    const parsed = fitSchema.safeParse(row);
    const rowId = z.object({ id: z.number() }).safeParse(row);
    const job = rowId.success
      ? batch.find((job) => job.id === rowId.data.id)
      : undefined;
    const valid = parsed.success && ids.has(String(parsed.data.id));
    if (job && !parsed.success)
      run.repairIssues.set(
        job.id,
        parsed.error.issues.map(
          (issue) => `invalid_field:${issue.path.join(".")}:${issue.code}`,
        ),
      );
    return valid && parsed.success ? [parsed.data] : [];
  });
  const counts = new Map<number, number>();
  for (const row of answer.fits) {
    // Count even malformed duplicates so a valid-looking duplicate
    // never chooses between conflicting judgments for one job.
    const id = z.object({ id: z.number() }).safeParse(row);
    if (id.success) counts.set(id.data.id, (counts.get(id.data.id) ?? 0) + 1);
  }
  const fits = rows.filter((fit) => counts.get(fit.id) === 1).map(toFitUpdate);
  run.output.push(...fits);
  await run.input.onBatch?.(fits);
  const judged = new Set(fits.map((fit) => fit.id));
  for (const job of batch)
    if (judged.has(job.id)) run.repairIssues.delete(job.id);
    else if (!run.repairIssues.has(job.id))
      run.repairIssues.set(job.id, ["missing_invalid_or_duplicate_judgment"]);
  return batch.filter((job) => !judged.has(job.id));
}

/** Asks about a group and again, in smaller groups, for what is missing. Returns the failures. */
async function recoverFits(
  run: FitRun,
  group: ListingFitJob[],
): Promise<unknown[]> {
  run.input.signal?.throwIfAborted();
  const previousIssues = JSON.stringify(
    group.map((job) => run.repairIssues.get(job.id)),
  );
  let missing: ListingFitJob[];
  try {
    missing = await judgeFits(run, group);
  } catch (error) {
    run.input.signal?.throwIfAborted();
    const outputLimit = isModelOutputLimit(error);
    if (group.length === 1 || (!outputLimit && !isModelInputLimit(error)))
      return [error];
    if (outputLimit)
      for (const job of group)
        run.repairIssues.set(job.id, [
          "The previous batch reply hit the route's output maximum and was discarded. Return a shorter judgment for each requested id.",
        ]);
    const failures: unknown[] = [];
    for (const smaller of batches(
      group,
      Math.max(1, Math.floor(group.length / 2)),
    ))
      failures.push(...(await recoverFits(run, smaller)));
    return failures;
  }
  if (!missing.length) return [];
  const issues = JSON.stringify(
    group.map((job) => run.repairIssues.get(job.id)),
  );
  if (group.length === 1 && issues === previousIssues)
    return group.map(
      (job) =>
        new Error(
          `Fit response still omitted or invalid for job ${job.id}: ${run.repairIssues.get(job.id)?.join("; ")}`,
        ),
    );
  const failures: unknown[] = [];
  for (const smaller of batches(
    missing,
    Math.max(1, Math.floor(group.length / 2)),
  ))
    failures.push(...(await recoverFits(run, smaller)));
  return failures;
}

/** Caller passes merged rows with no fit. One complete judgment, reused by shortlist and resume writing. */
export async function fitJobs(input: FitJobsInput): Promise<JobFitUpdate[]> {
  const run = new FitRun(input);
  await mapConcurrent(
    batches(
      input.jobs.filter((job) => job.fit === null || job.fitStale),
      48,
      (job) => job.description.length,
      360000,
    ),
    6,
    async (batch) => {
      const failures = await recoverFits(run, batch);
      if (failures.length)
        throw new AggregateError(
          failures,
          failures
            .map((error) =>
              error instanceof Error ? error.message : String(error),
            )
            .join("; "),
        );
    },
  );
  return run.output;
}
