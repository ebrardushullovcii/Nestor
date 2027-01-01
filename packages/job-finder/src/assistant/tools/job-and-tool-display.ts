import { isProvisionalMatchAssessment } from "../../matching/discovery-ordering";
import { getFitEvidenceDepth } from "../../matching/discovery-result-bands";
import type { DiscoveryJobView, SavedJob } from "@nestor/contracts";

// The same links global search uses, so a row opens the record in the app.
export const JOB_ROUTE = (jobId: string) =>
  `/job-finder/discovery?jobId=${encodeURIComponent(jobId)}`;
export const SHORTLIST_ROUTE = (jobId: string) =>
  `/job-finder/review-queue?jobId=${encodeURIComponent(jobId)}`;

/**
 * The fit a job may claim, worded the way the Find jobs list words it: a
 * number only when it was assessed against the current profile and listing,
 * "Up to" when a gap caps it, and no number at all when it was not assessed.
 */
export function fitLabel(job: SavedJob | DiscoveryJobView): string {
  const bound = [
    job.matchAssessment.contextFingerprint,
    job.matchAssessment.postingFingerprint,
  ].every((value) => typeof value === "string" && value.trim().length > 0);
  if (isProvisionalMatchAssessment(job) || !bound) return "Fit not assessed";
  if (getFitEvidenceDepth(job.matchAssessment).isNotJudged)
    return "Not judged yet";
  return job.matchAssessment.scoreIsUpperBound
    ? `Up to ${job.matchAssessment.score}% fit`
    : `${job.matchAssessment.score}% fit`;
}

export function plural(count: number, noun: string, pluralNoun = `${noun}s`) {
  return `${count} ${count === 1 ? noun : pluralNoun}`;
}

/** A UTC instant displayed in its saved zone; invalid zones never relabel UTC. */
export function localDateTime(at: string, timeZone: string | null) {
  const instant = new Date(at);
  if (!Number.isFinite(instant.getTime())) return "Invalid saved date";
  const format = (zone: string) =>
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(instant);
  try {
    return format(timeZone ?? "UTC");
  } catch {
    return `${format("UTC")} (saved time zone unavailable)`;
  }
}
