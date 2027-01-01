import type {
  FitCompanyApplicationHistory,
  JobDetail,
} from "@nestor/contracts";
import {
  expiredPostingDeadlineDate,
  fitInputFingerprint,
} from "../../job-search/fit-queue/fit-fingerprint";

// Prefer the exact model inputs. Legacy scores may only carry dates.
export function isFactuallyStaleDailyCandidate(
  job: JobDetail,
  fitContextKey: string | null,
  companyHistory: FitCompanyApplicationHistory | undefined,
  assessmentDate: string,
): boolean {
  if (fitContextKey && job.fit?.inputFingerprint) {
    const expectedFingerprint = fitInputFingerprint(
      fitContextKey,
      job,
      companyHistory,
      assessmentDate,
    );
    // When the job carries a stored inputFingerprint and we have the live
    // fit_context key, fingerprint equality already covers scorer version,
    // timeZone, deadline expiry, and non-timestamp availability/feed facts.
    return job.fit.inputFingerprint !== expectedFingerprint;
  }
  const expiredDeadline = expiredPostingDeadlineDate(job, assessmentDate);
  if (expiredDeadline) {
    const scoredDate = job.fit?.scoredAt?.slice(0, 10) ?? null;
    if (!scoredDate || scoredDate <= expiredDeadline) return true;
  }
  return hasNewerAvailabilityEvidence(job);
}

function hasNewerAvailabilityEvidence(job: JobDetail): boolean {
  const scoredAtMs = job.fit?.scoredAt ? Date.parse(job.fit.scoredAt) : NaN;
  const availabilityTimestamps = [
    job.facts.atsAvailabilityEvidence?.observedAt,
    job.facts.applyLinkRedirectEvidence?.genericOrNonPosting
      ? job.facts.applyLinkRedirectEvidence.observedAt
      : null,
    job.facts.activeFeedEvidence?.absentFromLatestCompleteRead
      ? job.facts.activeFeedEvidence.lastCompleteReadAt
      : null,
  ];
  for (const observedAt of availabilityTimestamps) {
    if (!observedAt) continue;
    const observedMs = Date.parse(observedAt);
    if (
      !Number.isFinite(scoredAtMs) ||
      (Number.isFinite(observedMs) && observedMs > scoredAtMs)
    ) {
      return true;
    }
  }
  return false;
}
