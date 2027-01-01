import { abortable } from "../discovery/search-concurrency";
import { normalizeEmployerKey } from "@nestor/contracts";
import { yieldToEventLoop } from "@nestor/core";
import { readFitCompanyApplicationHistory } from "@nestor/db/applications";
import {
  LISTING_FIT_SCORER_VERSION,
  fitContextFingerprint,
  fitInputFingerprint,
} from "./fit-input";
import {
  type JobSearchContext,
  type JobSearchRunnerDeps,
} from "../discovery/job-search-runner-contracts";
import { type FitQueueConfig } from "./fit-queue-contract";
import { type FitBacklog } from "./fit-backlog";
import { type FitOutcome } from "./fit-queue-state";
import { type FitQueueContext } from "./fit-queue-context";
import { type PreparedFitBatch } from "./fit-batch-inputs";

type FitUpdate = Awaited<
  ReturnType<JobSearchRunnerDeps["engine"]["fitJobs"]>
>[number];

export function bindFitPersistence(
  {
    deps,
    settings,
    requests,
    onScored,
  }: Pick<FitQueueConfig, "deps" | "settings" | "requests" | "onScored">,
  { liveContext, eligible }: Pick<FitQueueContext, "liveContext" | "eligible">,
  { outcome, backlog }: { outcome: FitOutcome; backlog: FitBacklog },
  {
    answered,
    fingerprints,
    forcedAtDispatch,
    assessmentDate,
  }: Pick<
    PreparedFitBatch,
    "answered" | "fingerprints" | "forcedAtDispatch" | "assessmentDate"
  >,
) {
  const { addPending } = backlog;
  const persist = async (updates: FitUpdate[]) => {
    requests.signal.throwIfAborted();
    const newUpdates = updates.filter(({ id }) => !answered.has(id));
    if (!newUpdates.length) return;
    // Saving is a turn of its own too, before the context is read, so
    // nothing changes between that read and the write.
    await yieldToEventLoop();
    // Keep a paid answer until the edits settle. If the final inputs
    // match, including after a reverted edit, it can still be reused.
    let latest: JobSearchContext;
    do {
      while (requests.paused) await abortable(requests.paused, requests.signal);
      ({ current: latest } = await liveContext());
    } while (requests.paused);
    requests.signal.throwIfAborted();
    const latestKey = fitContextFingerprint(latest, settings?.note);
    const currentJobs = newUpdates.map((update) => ({
      update,
      job: deps.store.getJobForFit(update.id),
    }));
    const latestHistory = readFitCompanyApplicationHistory(
      deps.store,
      currentJobs.flatMap(({ job }) => (job ? [job.company] : [])),
    );
    const valid = currentJobs.flatMap(({ update, job }) => {
      if (answered.has(update.id)) return [];
      // If the user explicitly queued a forced re-score while this
      // non-forced automatic request was in flight, never let the stale
      // response clear fit_stale=5; re-queue so the scorer runs fresh.
      if (job?.fitForceRescore && !forcedAtDispatch.has(update.id)) {
        outcome.deferred = true;
        addPending(update.id);
        return [];
      }
      // If the job was shortlisted, closed, applied, or otherwise left
      // fit eligibility while the model call was in flight, drop the
      // stale reply without overwriting it or re-queuing another pass.
      if (!job || !eligible(job)) {
        answered.add(update.id);
        return [];
      }
      const fingerprint = fingerprints.get(update.id);
      if (
        !fingerprint ||
        fingerprint !==
          fitInputFingerprint(
            latestKey,
            job,
            latestHistory.get(normalizeEmployerKey(job.company)),
            assessmentDate,
          )
      ) {
        outcome.deferred = true;
        return [];
      }
      answered.add(update.id);
      return [
        {
          ...update,
          inputFingerprint: fingerprint,
          contextFingerprint: latestKey,
          scorerVersion: LISTING_FIT_SCORER_VERSION,
        },
      ];
    });
    deps.store.setFit(valid);
    outcome.scored += valid.length;
    onScored(valid.length);
  };
  return persist;
}

export type PersistFitBatch = ReturnType<typeof bindFitPersistence>;
