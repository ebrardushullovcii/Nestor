import type { ResumeServiceDeps } from "./resume-service-deps";
import type {
  JobStore,
  ResumeStore,
  ResumeWriteLease,
} from "@nestor/db/job-store";
import type { createResumeBookkeeping } from "./writing/resume-writer-state";
import { GateDeferredError } from "./writing/resume-writer-state";
import {
  createResumeListingReader,
  hasPostingText,
} from "./read-resume-listing";
import { createBrowserPostingReader } from "../job-search/posting-reads/browser-posting-reader";
import {
  readFitCompanyApplicationHistory,
  readSameUrlSendLedgerMatches,
  readSavedFitAnswers,
  readSavedCountryOptionFallbacks,
} from "@nestor/db/applications";
import {
  normalizeEmployerKey,
  AiBehaviorPreferenceSchema,
} from "@nestor/contracts";
import { requireJob } from "./writing/resume-write-job";
import { hasExpiredPostingDeadline } from "../job-search/fit-queue/fit-input";
import { withModelUsageContext, parseUsageSiteId } from "@nestor/ai-providers";

export function createResumeListingVerification({
  deps,
  store,
  resumes,
  bookkeeping,
}: {
  deps: ResumeServiceDeps;
  store: JobStore;
  resumes: ResumeStore;
  bookkeeping: ReturnType<typeof createResumeBookkeeping>;
}) {
  const withListing = createResumeListingReader({
    store,
    resumes,
    ...(deps.browserRuntime
      ? {
          readPosting: createBrowserPostingReader({
            browserRuntime: deps.browserRuntime,
            aiClient: deps.aiClient,
            readInputs: () => deps.readInputs(),
            ...(deps.readHttpPage ? { readHttpPage: deps.readHttpPage } : {}),
            ...(deps.waitForBrowserReady
              ? { waitForBrowserReady: deps.waitForBrowserReady }
              : {}),
            readCompanyHistory: (company) =>
              readFitCompanyApplicationHistory(store, [company]).get(
                normalizeEmployerKey(company),
              ),
            readSameUrlSendLedgerMatches: (urls) =>
              readSameUrlSendLedgerMatches(store, { urls }),
            readSavedAnswers: () => readSavedFitAnswers(store),
            readCountryOptionFallbacks: (currentCountry) =>
              readSavedCountryOptionFallbacks(store, currentCountry),
            resolveEligibilityConflictPolicy: (job, settings) => {
              const isDailyRun = Boolean(
                store
                  .sql(
                    "SELECT 1 FROM daily_run_shortlist WHERE job_id = ? AND cycle_id IS NOT NULL",
                  )
                  .get(job.id),
              );
              if (isDailyRun) return "skip";
              const confirmed = Boolean(
                store
                  .sql(
                    "SELECT 1 FROM applications WHERE job_id = ? AND eligibility_conflict_confirmed = 1",
                  )
                  .get(job.id),
              );
              if (confirmed) return "always_apply";
              // A shortlisted job is the person's own selection. Under
              // "ask_once" Apply asks about a conflict on the form, so the
              // writer must not settle it as a skip first.
              return AiBehaviorPreferenceSchema.parse(settings.aiBehavior ?? {})
                .applying.eligibilityConflictBehavior;
            },
            readPriorApplication: (jobId) => {
              const prior = store
                .sql(
                  `SELECT state, posting_closed, disposition, error FROM applications
                   WHERE job_id = ? ORDER BY id DESC LIMIT 1`,
                )
                .get(jobId) as
                | {
                    state: string;
                    posting_closed: number;
                    disposition: string | null;
                    error: string | null;
                  }
                | undefined;
              return prior
                ? {
                    state: prior.state,
                    postingClosed: prior.posting_closed === 1,
                    disposition: prior.disposition,
                    error: prior.error,
                  }
                : undefined;
            },
          }),
        }
      : {}),
  });

  function canReuseListing(
    job: ReturnType<typeof requireJob>,
    listingVerified: boolean,
  ) {
    const hasStaleAvailabilitySignal =
      Boolean(job.facts.atsAvailabilityEvidence) ||
      Boolean(job.facts.applyLinkRedirectEvidence?.genericOrNonPosting) ||
      Boolean(job.facts.activeFeedEvidence?.absentFromLatestCompleteRead) ||
      hasExpiredPostingDeadline(job);
    return (
      listingVerified &&
      hasPostingText(job, job.description) &&
      !job.stageNote?.startsWith("Closed:") &&
      !hasStaleAvailabilitySignal
    );
  }

  function verifyListingForLease(
    jobId: number,
    signal: AbortSignal,
    lease: ResumeWriteLease,
  ) {
    const currentJob = requireJob(store, jobId);
    return withModelUsageContext(
      {
        jobId,
        siteId: parseUsageSiteId(currentJob.sightings[0]?.sourceId),
        applicationId: null,
      },
      () =>
        withListing(currentJob, signal, {
          assertCurrent() {
            const row = resumes.get(jobId);
            if (
              bookkeeping.runningLeases.get(jobId) !== lease ||
              row?.state !== "writing" ||
              row.level !== lease.level ||
              row.updatedAt !== lease.updatedAt ||
              store.getJob(jobId)?.stage !== "shortlisted"
            )
              throw new GateDeferredError();
          },
        }),
    );
  }

  return { canReuseListing, verifyListingForLease };
}
