import { type JobPosting, type SavedJob } from "@nestor/contracts";
import { createMatchAssessmentChangeAudit } from "./match-assessment-change-audit";
import { type JobIdentityIndex } from "./job-identity";
import { buildDiscoveryJobs as orderVisibleDiscoveryJobs } from "./matching-review-queue";

// Ranks of a job list a merge already computed. A search merges source after
// source into the same working list, and sorting every saved job twice per
// source was a large share of its main-process time; the list one merge
// returns is the list the next one starts from.
const visibleRankCache = new WeakMap<
  readonly SavedJob[],
  ReadonlyMap<string, number>
>();

function buildVisibleDiscoveryRankById(
  jobs: readonly SavedJob[],
): ReadonlyMap<string, number> {
  const cached = visibleRankCache.get(jobs);
  if (cached) return cached;
  const ranks = new Map(
    orderVisibleDiscoveryJobs(jobs).map((job, index) => [job.id, index + 1]),
  );
  visibleRankCache.set(jobs, ranks);
  return ranks;
}

function selectLatestDiscoveryTimestamp(
  postings: readonly JobPosting[],
): string | null {
  return postings.reduce<string | null>((latest, posting) => {
    const candidate = posting.lastSeenAt ?? posting.discoveredAt;
    if (!latest) {
      return candidate;
    }

    return Date.parse(candidate) > Date.parse(latest) ? candidate : latest;
  }, null);
}

function hasMeaningfulMatchAssessmentChange(
  audit: ReturnType<typeof createMatchAssessmentChangeAudit>,
): boolean {
  return audit.status !== "unchanged" && audit.status !== "metadata_incomplete";
}
export function auditDiscoveredJobs(input: {
  options: MergeDiscoveryOptions | undefined;
  auditJobIds: ReadonlySet<string> | undefined;
  previousJobsById: Map<string, SavedJob>;
  nextJobsById: Map<string, SavedJob>;
  savedJobs: readonly SavedJob[];
  discoveredPostings: readonly JobPosting[];
  identityIndex: JobIdentityIndex<SavedJob>;
}): SavedJob[] {
  const {
    options,
    auditJobIds,
    previousJobsById,
    nextJobsById,
    savedJobs,
    discoveredPostings,
    identityIndex,
  } = input;
  const jobsBeforeAudit = [...nextJobsById.values()];
  const isAudited = (jobId: string) =>
    previousJobsById.has(jobId) && (!auditJobIds || auditJobIds.has(jobId));
  // Ranks are only read for audited jobs; a batch of only new jobs, or an
  // audit list naming no saved job, sorts nothing.
  const auditsAny =
    (auditJobIds
      ? [...auditJobIds].some(isAudited)
      : previousJobsById.size > 0) &&
    (options?.recordRankOnlyAudits !== false ||
      jobsBeforeAudit.some((job) => {
        if (!isAudited(job.id)) return false;
        const previous = previousJobsById.get(job.id)?.matchAssessment;
        return (
          previous !== job.matchAssessment &&
          JSON.stringify(previous) !== JSON.stringify(job.matchAssessment)
        );
      }));
  const recordRanks = options?.recordRankOnlyAudits !== false;
  const previousRankById =
    auditsAny && recordRanks ? buildVisibleDiscoveryRankById(savedJobs) : null;
  const currentRankById =
    auditsAny && recordRanks
      ? buildVisibleDiscoveryRankById(jobsBeforeAudit)
      : null;
  const auditRecordedAt = selectLatestDiscoveryTimestamp(discoveredPostings);
  const mergedJobs = !auditsAny
    ? jobsBeforeAudit
    : jobsBeforeAudit.map((job) => {
        const previousJob = previousJobsById.get(job.id);
        if (!previousJob || !isAudited(job.id)) {
          return job;
        }
        // Only changed merge rows need an assessment audit. Re-parsing an
        // untouched inventory row copied its listing, provenance and verdicts.
        if (
          options?.recordRankOnlyAudits === false &&
          (previousJob === job ||
            JSON.stringify(previousJob.matchAssessment) ===
              JSON.stringify(job.matchAssessment))
        )
          return job;

        const audit = createMatchAssessmentChangeAudit({
          previous: previousJob.matchAssessment,
          current: job.matchAssessment,
          previousRank: previousRankById?.get(job.id) ?? null,
          currentRank: currentRankById?.get(job.id) ?? null,
          recordedAt: auditRecordedAt,
        });

        const latestMatchAssessmentAudit = hasMeaningfulMatchAssessmentChange(
          audit,
        )
          ? audit
          : previousJob.latestMatchAssessmentAudit;
        if (latestMatchAssessmentAudit === job.latestMatchAssessmentAudit)
          return job;
        // Both the job and audit have already crossed their schema boundaries.
        const audited = {
          ...job,
          latestMatchAssessmentAudit,
        };
        identityIndex.replace(job, audited);
        nextJobsById.set(audited.id, audited);
        return audited;
      });
  // An audit never moves a job in the order, so the merged list ranks as
  // the list before it; the next merge starts from this list.
  if (currentRankById) visibleRankCache.set(mergedJobs, currentRankById);
  return mergedJobs;
}

export type MergeDiscoveryOptions = {
  /**
   * An index over exactly `savedJobs` (by `toSightingIdentityInput`) that
   * the caller keeps between merges. The merge adds and replaces rows in it,
   * so afterwards it covers the merged jobs before their audit update.
   */
  identityIndex?: JobIdentityIndex<SavedJob>;
  /**
   * False when only a changed assessment should be audited. A search
   * re-reads thousands of known jobs; ranking every saved job for each
   * slice of a board, to record that a job's place in the queue moved
   * while its assessment did not, cost seconds per board.
   */
  recordRankOnlyAudits?: boolean;
  /** Search merges hand their result straight to the next merge. */
  reuseInventory?: boolean;
};
