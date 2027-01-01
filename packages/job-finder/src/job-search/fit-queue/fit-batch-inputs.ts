import { listingFitPrefixFingerprint } from "@nestor/browser-agent";
import { normalizeEmployerKey, type JobDetail } from "@nestor/contracts";
import { readFitCompanyApplicationHistory } from "@nestor/db/applications";
import {
  LISTING_FIT_SCORER_VERSION,
  fitContextFingerprint,
  fitInputFingerprint,
  fitWireContext,
} from "./fit-input";
import { type JobSearchContext } from "../discovery/job-search-runner-contracts";
import { type FitQueueConfig } from "./fit-queue-contract";
import { type FitPrefixState } from "./fit-queue-state";
import { type FitQueueContext } from "./fit-queue-context";

export function prepareFitBatch(
  {
    deps,
    settings,
    requests,
  }: Pick<FitQueueConfig, "deps" | "settings" | "requests">,
  {
    current,
    revision,
    jobs,
  }: { current: JobSearchContext; revision: string; jobs: JobDetail[] },
  eligible: FitQueueContext["eligible"],
  prefixState: FitPrefixState,
) {
  // Drop any job that was shortlisted, moved, or queued for Apply while
  // liveContext() was awaiting so we never dispatch wasted fit_batch calls.
  const stillEligibleJobs = jobs.flatMap(({ id }) => {
    const job = deps.store.getJobForFit(id);
    return eligible(job) ? [job] : [];
  });
  if (!stillEligibleJobs.length) return;
  const forcedAtDispatch = new Set(
    stillEligibleJobs.filter((job) => job.fitForceRescore).map((job) => job.id),
  );
  const contextKey = fitContextFingerprint(current, settings?.note);
  const prefixKey = `${revision}:${listingFitPrefixFingerprint(fitWireContext(current))}`;
  prefixState.lastPrefix = { revision, key: prefixKey };
  const companyHistory = readFitCompanyApplicationHistory(
    deps.store,
    stillEligibleJobs.map(({ company }) => company),
  );
  const assessmentDate = new Date(requests.now()).toISOString().slice(0, 10);
  const fingerprints = new Map(
    stillEligibleJobs.map((job) => [
      job.id,
      fitInputFingerprint(
        contextKey,
        job,
        companyHistory.get(normalizeEmployerKey(job.company)),
        assessmentDate,
      ),
    ]),
  );
  const answered = new Set<number>();
  // A stored answer for these exact inputs is the judgment; a stale flag
  // from a change that left them as they were is not a reason to pay again.
  // Explicit user-requested re-scores (`fitForceRescore`) intentionally
  // bypass fingerprint reuse once so the model issues a fresh judgment.
  // The fingerprint covers the rubric version, so a match also says which
  // rubric made a judgment saved before the version was kept with it.
  const kept = stillEligibleJobs.flatMap((job) =>
    !job.fitForceRescore &&
    job.fit &&
    job.fitScore !== null &&
    job.fit.inputFingerprint === fingerprints.get(job.id)
      ? [
          {
            ...job.fit,
            contextFingerprint: contextKey,
            scorerVersion: LISTING_FIT_SCORER_VERSION,
            id: job.id,
          },
        ]
      : [],
  );
  if (kept.length) {
    // Re-check DB force flag and fit eligibility before reusing a prior fingerprint
    // in case an explicit user re-score, shortlist, or closure arrived while liveContext() awaited.
    const reusable: typeof kept = [];
    for (const fit of kept) {
      const currentRow = deps.store.getJobForFit(fit.id);
      if (!currentRow || !eligible(currentRow)) {
        answered.add(fit.id);
        continue;
      }
      if (!currentRow.fitForceRescore) reusable.push(fit);
    }
    if (reusable.length) {
      deps.store.setFit(reusable);
      for (const fit of reusable) answered.add(fit.id);
    }
  }
  const asked = stillEligibleJobs.filter((job) => !answered.has(job.id));
  return {
    forcedAtDispatch,
    prefixKey,
    companyHistory,
    assessmentDate,
    fingerprints,
    answered,
    asked,
  };
}

export type PreparedFitBatch = NonNullable<ReturnType<typeof prepareFitBatch>>;
