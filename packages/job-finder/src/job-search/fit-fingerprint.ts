import { createHash } from "node:crypto";
import type {
  FitCompanyApplicationHistory,
  JobDetail,
} from "@nestor/contracts";

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const ISO_DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})(?:$|[T\s])/u;

export function parsePostingDeadlineDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const isoDate = ISO_DATE_PREFIX.exec(trimmed);
  if (isoDate) return isoDate[1]!;
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString().slice(0, 10);
}

/**
 * Returns the earliest explicit posting deadline (`validThrough` or
 * `applicationDeadline`) that is strictly before `assessmentDate` (UTC
 * `YYYY-MM-DD`), or `null` when absent or still open on `assessmentDate`.
 */
export function expiredPostingDeadlineDate(
  job: Pick<JobDetail, "facts">,
  assessmentDate: string = new Date().toISOString().slice(0, 10),
): string | null {
  const metadata = job.facts.employerPosting?.metadata;
  if (!metadata) return null;
  const candidates = [
    parsePostingDeadlineDate(metadata.validThrough),
    parsePostingDeadlineDate(metadata.applicationDeadline),
  ].filter((date): date is string => Boolean(date && date < assessmentDate));
  if (!candidates.length) return null;
  candidates.sort();
  return candidates[0]!;
}

export function hasExpiredPostingDeadline(
  job: Pick<JobDetail, "facts">,
  assessmentDate: string = new Date().toISOString().slice(0, 10),
): boolean {
  return expiredPostingDeadlineDate(job, assessmentDate) !== null;
}

export function fitInputFingerprint(
  contextKey: string,
  job: JobDetail,
  companyApplicationHistory?: FitCompanyApplicationHistory,
  assessmentDate?: string,
): string {
  const deadlineExpired = hasExpiredPostingDeadline(job, assessmentDate);
  return hash({
    contextKey,
    title: job.title,
    company: job.company,
    location: job.location,
    listingUrl: job.url,
    applyUrl: job.applyUrl,
    sourceLabel: job.sourceLabel,
    workModes: job.workModes,
    employmentType: job.employmentType,
    salaryText: job.salaryText,
    seniority: job.seniority,
    postedAt: job.postedAt,
    // A new observation time alone should never invalidate a saved assessment.
    cardDateLabel: job.facts.postingDateEvidence?.card?.text,
    detailDateLabel: job.facts.postingDateEvidence?.detail?.text,
    fullListingRead: job.facts.fullListingRead ?? null,
    atsProvider: job.facts.atsProvider ?? null,
    employerDomain: job.facts.employerDomain ?? null,
    employerPosting: job.facts.employerPosting,
    listingLocation: job.facts.listingLocation,
    listingCardText: job.facts.listingCardText,
    employerPageLocation: job.facts.employerPageLocation,
    // Availability, redirect, active-feed absence and per-source date facts
    // travel to Fit. Omit volatile observation timestamps so unchanged reads
    // keep cached judgments while real availability changes always re-score.
    atsAvailabilityEvidence: job.facts.atsAvailabilityEvidence
      ? {
          provider: job.facts.atsAvailabilityEvidence.provider,
          requestedUrl: job.facts.atsAvailabilityEvidence.requestedUrl,
          observedUrl: job.facts.atsAvailabilityEvidence.observedUrl,
          reason: job.facts.atsAvailabilityEvidence.reason,
          status: job.facts.atsAvailabilityEvidence.status,
        }
      : undefined,
    applyLinkRedirectEvidence: job.facts.applyLinkRedirectEvidence
      ? {
          requestedUrl: job.facts.applyLinkRedirectEvidence.requestedUrl,
          landedUrl: job.facts.applyLinkRedirectEvidence.landedUrl,
          differentHost: job.facts.applyLinkRedirectEvidence.differentHost,
          genericOrNonPosting:
            job.facts.applyLinkRedirectEvidence.genericOrNonPosting,
        }
      : undefined,
    activeFeedAbsentSourceId: job.facts.activeFeedEvidence
      ?.absentFromLatestCompleteRead
      ? job.facts.activeFeedEvidence.sourceId
      : undefined,
    sourcePostingDates: job.facts.sourcePostingDates?.length
      ? job.facts.sourcePostingDates
      : undefined,
    // Only flips once an explicit posting deadline falls strictly before
    // assessmentDate, avoiding day-to-day churn on open or undated postings.
    ...(deadlineExpired ? { deadlineExpired: true } : {}),
    companyApplicationHistory,
    description: job.description,
  });
}
