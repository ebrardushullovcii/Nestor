import { assembleMergedDiscoveredJob } from "./merged-discovery-job";
import type { MergeDiscoveryOptions } from "./discovery-merge-audits";
import {
  type CandidateProfile,
  type JobSearchPreferences,
  type JobPosting,
  type MatchAssessment,
  type SavedJob,
  type SavedJobDiscoveryProvenance,
} from "@nestor/contracts";
import {
  createJobIdentityDigest,
  createJobIdentityIndex,
  type JobIdentityIndex,
} from "./job-identity";
import { prepareDiscoveryPosting } from "./discovery-posting-preparation";
import { enrichDiscoveredPosting } from "./enrich-discovered-posting";
import { settleCanonicalRoute } from "./canonical-sighting-route";
import { mergePostingProvenance } from "./discovery-sighting-provenance";
import { createMatchAssessment } from "./neutral-match-assessment";
import { toSightingIdentityInput } from "./sighting-identity";
import { auditDiscoveredJobs } from "./discovery-merge-audits";

export {
  buildApplicationRecords,
  compareDiscoveryJobs,
  buildDiscoveryJobs,
  buildReviewQueue,
} from "./matching-review-queue";
export { mergeDiscoveredJob } from "./merged-discovery-job";
export { toSightingIdentityInput } from "./sighting-identity";

interface MergeDiscoveryResult {
  mergedJobs: SavedJob[];
  newJobs: SavedJob[];
  validatedCount: number;
  duplicatesMerged: number;
  invalidSkipped: number;
}

const mergeInventories = new WeakMap<
  readonly SavedJob[],
  Map<string, SavedJob>
>();

// Helper to merge discovered postings with existing jobs
export function mergeDiscoveredPostings(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  savedJobs: readonly SavedJob[],
  ...[
    discoveredPostings,
    provenanceBuilder,
    signal,
    assessPosting,
    auditJobIds,
    options,
  ]: [
    discoveredPostings: readonly JobPosting[],
    provenanceBuilder: (posting: JobPosting) => SavedJobDiscoveryProvenance,
    signal?: AbortSignal,
    assessPosting?: (posting: JobPosting) => MatchAssessment,
    auditJobIds?: ReadonlySet<string>,
    options?: MergeDiscoveryOptions,
  ]
): MergeDiscoveryResult {
  // Check if already aborted
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const identityIndex =
    options?.identityIndex ??
    createJobIdentityIndex(savedJobs, toSightingIdentityInput);
  const reuseInventory =
    options?.reuseInventory === true && options.recordRankOnlyAudits === false;
  const previousJobsById = reuseInventory
    ? new Map<string, SavedJob>()
    : new Map(savedJobs.map((job) => [job.id, job]));
  const newJobIds = new Set<string>();
  const counts = { validatedCount: 0, duplicatesMerged: 0, invalidSkipped: 0 };

  const nextJobsById =
    (reuseInventory ? mergeInventories.get(savedJobs) : undefined) ??
    new Map(savedJobs.map((job) => [job.id, job]));
  if (reuseInventory) mergeInventories.delete(savedJobs);

  const run: DiscoveryMergeRun = {
    profile,
    searchPreferences,
    provenanceBuilder,
    signal,
    assessPosting,
    identityIndex,
    reuseInventory,
    previousJobsById,
    nextJobsById,
    newJobIds,
    counts,
  };
  for (const posting of discoveredPostings) {
    mergePosting(posting, run);
  }

  const mergedJobs = auditDiscoveredJobs({
    options,
    auditJobIds,
    previousJobsById,
    nextJobsById,
    savedJobs,
    discoveredPostings,
    identityIndex,
  });
  if (reuseInventory) mergeInventories.set(mergedJobs, nextJobsById);

  return {
    mergedJobs,
    newJobs: [...newJobIds].map((id) => nextJobsById.get(id)!),
    ...counts,
  };
}

interface DiscoveryMergeRun {
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  provenanceBuilder: (posting: JobPosting) => SavedJobDiscoveryProvenance;
  signal: AbortSignal | undefined;
  assessPosting: ((posting: JobPosting) => MatchAssessment) | undefined;
  identityIndex: JobIdentityIndex<SavedJob>;
  reuseInventory: boolean;
  previousJobsById: Map<string, SavedJob>;
  nextJobsById: Map<string, SavedJob>;
  newJobIds: Set<string>;
  counts: Pick<
    MergeDiscoveryResult,
    "validatedCount" | "duplicatesMerged" | "invalidSkipped"
  >;
}

function mergePosting(posting: JobPosting, run: DiscoveryMergeRun): void {
  const {
    profile,
    searchPreferences,
    provenanceBuilder,
    signal,
    assessPosting,
    identityIndex,
    reuseInventory,
    previousJobsById,
    nextJobsById,
    newJobIds,
    counts,
  } = run;
  // Check for cancellation periodically
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const postingUrl = (() => {
    try {
      return new URL(posting.canonicalUrl);
    } catch {
      return null;
    }
  })();

  if (!posting.sourceJobId || !postingUrl) {
    counts.invalidSkipped += 1;
    return;
  }

  counts.validatedCount += 1;
  const existingJob =
    identityIndex.find({ ...posting, matchAcrossSources: true }) ?? undefined;
  if (
    reuseInventory &&
    existingJob &&
    !newJobIds.has(existingJob.id) &&
    !previousJobsById.has(existingJob.id)
  )
    previousJobsById.set(existingJob.id, existingJob);

  const mergedProvenance = mergePostingProvenance(
    posting,
    existingJob,
    provenanceBuilder,
  );
  const enrichedPosting = prepareDiscoveryPosting(
    existingJob
      ? settleCanonicalRoute(
          enrichDiscoveredPosting(posting, existingJob),
          existingJob,
          mergedProvenance,
          posting,
        )
      : enrichDiscoveredPosting(posting, existingJob),
    existingJob,
  );
  const matchAssessment = assessPosting
    ? assessPosting(enrichedPosting)
    : createMatchAssessment(profile, searchPreferences, enrichedPosting);
  let mergedJob: SavedJob = {
    ...assembleMergedDiscoveredJob({
      matchAssessment,
      enrichedPosting,
      posting,
      existingJob,
    }),
    provenance: mergedProvenance,
  };

  if (!existingJob && nextJobsById.has(mergedJob.id)) {
    const baseId = `${mergedJob.id}_${createJobIdentityDigest(posting)}`;
    let availableId = baseId;
    let collisionIndex = 2;
    while (nextJobsById.has(availableId)) {
      availableId = `${baseId}_${collisionIndex}`;
      collisionIndex += 1;
    }
    mergedJob = { ...mergedJob, id: availableId };
  }

  if (existingJob) {
    counts.duplicatesMerged += 1;
    identityIndex.replace(existingJob, mergedJob);
  } else {
    newJobIds.add(mergedJob.id);
    identityIndex.add(mergedJob);
  }

  nextJobsById.set(mergedJob.id, mergedJob);
}
