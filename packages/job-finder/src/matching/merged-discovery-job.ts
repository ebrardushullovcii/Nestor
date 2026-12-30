import {
  type ApplicationStatus,
  type JobPosting,
  type MatchAssessment,
  type SavedJob,
} from "@nestor/contracts";
import { preserveCompletedAssessment } from "./fit-judgment-apply";
import { enrichDiscoveredPosting } from "./enrich-discovered-posting";

function toSavedJobId(posting: JobPosting): string {
  return `job_${posting.source}_${posting.sourceJobId}`;
}

function preserveJobStatus(
  existingJob: SavedJob | undefined,
): ApplicationStatus {
  if (!existingJob) {
    return "discovered";
  }

  if (
    existingJob.status === "archived" ||
    existingJob.status === "submitted" ||
    existingJob.status === "rejected"
  ) {
    return existingJob.status;
  }

  return existingJob.status;
}

export function mergeDiscoveredJob(
  matchAssessment: MatchAssessment,
  posting: JobPosting,
  existingJob: SavedJob | undefined,
): SavedJob {
  return assembleMergedDiscoveredJob({
    matchAssessment,
    enrichedPosting: enrichDiscoveredPosting(posting, existingJob),
    posting,
    existingJob,
  });
}

// Shared assembly so callers that already enriched the posting (the merge
// pipeline) and the direct helper above stay byte-for-byte identical.
export function assembleMergedDiscoveredJob(input: {
  matchAssessment: MatchAssessment;
  enrichedPosting: JobPosting;
  posting: JobPosting;
  existingJob: SavedJob | undefined;
}): SavedJob {
  const { matchAssessment, enrichedPosting, posting, existingJob } = input;

  return {
    ...enrichedPosting,
    id: existingJob?.id ?? toSavedJobId(posting),
    // A discovery recrawl refreshes shared listing content, not the plans that
    // already retained that row. Dropping this list on duplicate merge made a
    // job silently leave plan 1 as soon as plan 2 found it.
    campaignIds: [...(existingJob?.campaignIds ?? [])],
    ...(existingJob?.personSupplied ? { personSupplied: true } : {}),
    ...(existingJob?.planAssessments
      ? { planAssessments: existingJob.planAssessments }
      : {}),
    status: preserveJobStatus(existingJob),
    matchAssessment: preserveCompletedAssessment(
      existingJob?.matchAssessment,
      matchAssessment,
    ),
    discoveryFeedback: existingJob?.discoveryFeedback ?? null,
    resumeApplicationMode: existingJob?.resumeApplicationMode ?? null,
    latestMatchAssessmentAudit: existingJob?.latestMatchAssessmentAudit ?? null,
    provenance: (enrichedPosting as Partial<SavedJob>).provenance ?? [],
    resumeTailoringMode:
      (enrichedPosting as Partial<SavedJob>).resumeTailoringMode ?? null,
  };
}
