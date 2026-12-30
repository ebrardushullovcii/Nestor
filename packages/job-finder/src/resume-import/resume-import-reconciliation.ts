import type {
  CandidateProfile,
  JobSearchPreferences,
  ResumeImportFieldCandidate,
  ResumeDocumentBundle,
} from "@nestor/contracts";
import type { ReconciliationOptions } from "./resume-import-reconciliation-input";
import {
  normalizeImportCandidates,
  filterCandidatesForGrouping,
} from "./resume-import-candidate-screening";
import { findResumeImportIdentityConflicts } from "./resume-identity";
import { buildEffectiveExperiencesForProofReconciliation } from "./resume-import-common";
import {
  recommendationForCandidate,
  candidateScore,
} from "./resume-import-candidate-scoring";
import {
  groupCandidatesForReconciliation,
  resolveRecordGroup,
  resolveListGroup,
  resolveScalarGroup,
} from "./resume-import-candidate-grouping";
import {
  isRecordTarget,
  isListTarget,
} from "./resume-import-candidate-targets";
import { appendResolvedConflictGroup } from "./resume-import-source-conflicts";
import {
  promoteImportCandidatesIntoEmptyProfile,
  resolveRedundantFreshStartNamePartCandidates,
} from "./resume-import-fresh-profile";
import { anchorImportedRecordsToSavedRecords } from "./resume-import-saved-record-anchor";
import { resolveCandidatesAlreadyAppliedInRun } from "./resume-import-applied-candidate-dedup";
import { applyCandidateResolution } from "./resume-import-candidate-resolution";
export {
  normalizeSharedMemoryCandidates,
  promoteGroundedSharedMemoryCandidates,
} from "./resume-import-shared-memory-candidates";
export { isUntouchedFreshStartProfile } from "./resume-import-fresh-profile-state";
export { recordDetailsAlreadySaved } from "./resume-import-saved-collection-matching";
export { candidateScore } from "./resume-import-candidate-scoring";
export {
  isListTarget,
  isRecordTarget,
} from "./resume-import-candidate-targets";
export {
  scalarValueMatchesCandidate,
  shouldPreferCandidateOverExistingValue,
} from "./resume-import-scalar-matching";
export { normalizeLinkForComparison } from "./resume-import-link-comparison";
export { DUPLICATE_LINK_REASON } from "./resume-import-duplicate-links";

export function reconcileCandidates(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  candidates: readonly ResumeImportFieldCandidate[],
  {
    bundle,
    ...options
  }: ReconciliationOptions & {
    bundle?: ResumeDocumentBundle | undefined;
  } = {},
): ResumeImportFieldCandidate[] {
  const resolved: ResumeImportFieldCandidate[] = [];
  const context = { profile, searchPreferences };
  const normalizedCandidates = normalizeImportCandidates(
    context,
    candidates,
    resolved,
    { bundle, options },
  );
  const identityConflicts = findResumeImportIdentityConflicts(
    profile,
    normalizedCandidates,
  );
  // A resume that names someone other than the person whose profile this is
  // is not theirs to merge: nothing from it, jobs and schools included, is
  // added until they review it.
  const differentPersonConflict = normalizedCandidates
    .filter((candidate) => candidate.target.key === "fullName")
    .map((candidate) => identityConflicts.get(candidate.id))
    .find((conflict): conflict is string => Boolean(conflict));
  const effectiveExperiences = buildEffectiveExperiencesForProofReconciliation(
    profile.experiences,
    normalizedCandidates.filter(
      (candidate) => recommendationForCandidate(candidate) !== "abstain",
    ),
  );
  const candidatesForGrouping = filterCandidatesForGrouping(
    context,
    normalizedCandidates,
    resolved,
    { identityConflicts, effectiveExperiences, options },
  );
  for (const group of groupCandidatesForReconciliation(
    candidatesForGrouping,
    effectiveExperiences,
  )) {
    const sorted = [...group].sort(
      (left, right) => candidateScore(right) - candidateScore(left),
    );

    if (sorted.length === 0) {
      continue;
    }

    const first = sorted[0];
    if (!first) {
      continue;
    }

    if (isRecordTarget(first) || isListTarget(first)) {
      if (isRecordTarget(first)) {
        appendResolvedConflictGroup(
          resolved,
          resolveRecordGroup(context, sorted, effectiveExperiences),
        );
        continue;
      }

      appendResolvedConflictGroup(resolved, resolveListGroup(context, sorted));
      continue;
    }
    appendResolvedConflictGroup(resolved, resolveScalarGroup(context, sorted));
  }

  const promoted = promoteImportCandidatesIntoEmptyProfile(
    profile,
    searchPreferences,
    resolveRedundantFreshStartNamePartCandidates(
      profile,
      searchPreferences,
      resolved,
    ),
    bundle,
  );
  const reconciled = anchorImportedRecordsToSavedRecords(
    profile,
    resolveCandidatesAlreadyAppliedInRun(profile, searchPreferences, promoted),
  );
  if (!differentPersonConflict) {
    return reconciled;
  }
  return reconciled.map((candidate) =>
    candidate.resolution === "auto_applied"
      ? applyCandidateResolution(
          { profile, searchPreferences },
          candidate,
          "needs_review",
          {
            reason: `identity_mismatch_requires_review: ${differentPersonConflict}`,
          },
        )
      : candidate,
  );
}
