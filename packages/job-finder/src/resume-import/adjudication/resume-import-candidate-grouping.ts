import type {
  ResumeImportFieldCandidate,
  CandidateProfile,
  CandidateExperience,
} from "@nestor/contracts";
import {
  scoreExperienceRecordCompleteness,
  scoreEducationRecordCompleteness,
} from "../record-identity/resume-record-identity";
import {
  candidateScore,
  recommendationForCandidate,
} from "./resume-import-candidate-scoring";
import { isRecordTarget } from "./resume-import-candidate-targets";
import {
  areEquivalentRecordCandidates,
  stringifyCandidateTarget,
} from "../workflow/resume-import-common";
import type { ReconciliationWorkspace } from "./resume-import-reconciliation-input";
import { enrichRecordCandidateFromSiblings } from "../saved-profile/resume-import-record-siblings";
import {
  shouldMergeRecordCandidate,
  shouldMergeListCandidate,
  shouldAutoApplySkillRecordCandidate,
} from "../applying/resume-import-collection-auto-apply";
import { applyCandidateResolution } from "./resume-import-candidate-resolution";
import { shouldAutoApply } from "../applying/resume-import-scalar-auto-apply";

function recordCandidateCompletenessScore(
  candidate: ResumeImportFieldCandidate,
): number {
  switch (candidate.target.section) {
    case "experience":
      return scoreExperienceRecordCompleteness(candidate.value);
    case "education":
      return scoreEducationRecordCompleteness(candidate.value);
    default:
      return 0;
  }
}

function compareRecordCandidates(
  left: ResumeImportFieldCandidate,
  right: ResumeImportFieldCandidate,
): number {
  const scoreDelta = candidateScore(right) - candidateScore(left);
  if (scoreDelta !== 0) {
    return scoreDelta;
  }

  const completenessDelta =
    recordCandidateCompletenessScore(right) -
    recordCandidateCompletenessScore(left);
  if (completenessDelta !== 0) {
    return completenessDelta;
  }

  return left.id.localeCompare(right.id);
}

export function groupCandidatesForReconciliation(
  candidates: readonly ResumeImportFieldCandidate[],
  experiences?: readonly CandidateProfile["experiences"][number][],
): ResumeImportFieldCandidate[][] {
  const groups: ResumeImportFieldCandidate[][] = [];
  const scalarGroups = new Map<string, ResumeImportFieldCandidate[]>();

  for (const candidate of candidates) {
    if (isRecordTarget(candidate)) {
      const existingGroup = groups.find((group) =>
        candidate.target.section === "education" ||
        candidate.target.section === "proof_point"
          ? group.every((existing) =>
              areEquivalentRecordCandidates(existing, candidate, experiences),
            )
          : group.some((existing) =>
              areEquivalentRecordCandidates(existing, candidate, experiences),
            ),
      );

      if (existingGroup) {
        existingGroup.push(candidate);
        continue;
      }

      groups.push([candidate]);
      continue;
    }

    const key = stringifyCandidateTarget(candidate);
    const current = scalarGroups.get(key) ?? [];
    current.push(candidate);
    scalarGroups.set(key, current);
  }

  groups.push(...scalarGroups.values());
  return groups;
}

export function resolveRecordGroup(
  context: ReconciliationWorkspace,
  sorted: ResumeImportFieldCandidate[],
  effectiveExperiences: readonly CandidateExperience[],
) {
  const { profile, searchPreferences } = context;
  const rankedByRecord = [...sorted].sort(compareRecordCandidates);
  const rankedGroup = rankedByRecord.map((candidate, index) =>
    index === 0
      ? enrichRecordCandidateFromSiblings(candidate, rankedByRecord.slice(1))
      : candidate,
  );
  const recordGroupResolved: ResumeImportFieldCandidate[] = [];

  rankedGroup.forEach((candidate, index) => {
    const recommendation = recommendationForCandidate(candidate);
    const shouldAutoApplyCollectionCandidate =
      index === 0 && shouldMergeRecordCandidate(profile, candidate);
    const resolution =
      recommendation === "abstain"
        ? "abstained"
        : shouldAutoApplyCollectionCandidate
          ? "auto_applied"
          : index === 0
            ? "needs_review"
            : "rejected";

    const resolvedCandidate = applyCandidateResolution(
      { profile, searchPreferences },
      candidate,
      resolution,
      { experiences: effectiveExperiences },
    );
    recordGroupResolved.push(resolvedCandidate);
  });
  return recordGroupResolved;
}

export function resolveListGroup(
  context: ReconciliationWorkspace,
  sorted: ResumeImportFieldCandidate[],
) {
  const { profile, searchPreferences } = context;
  const listGroupResolved: ResumeImportFieldCandidate[] = [];
  for (const candidate of sorted) {
    const recommendation = recommendationForCandidate(candidate);
    const shouldAutoApplyCollectionCandidate =
      shouldMergeListCandidate(candidate) ||
      shouldAutoApplySkillRecordCandidate(candidate);
    const resolution =
      recommendation === "abstain"
        ? "abstained"
        : shouldAutoApplyCollectionCandidate
          ? "auto_applied"
          : "needs_review";

    const resolvedCandidate = applyCandidateResolution(
      { profile, searchPreferences },
      candidate,
      resolution,
    );
    listGroupResolved.push(resolvedCandidate);
  }
  return listGroupResolved;
}

export function resolveScalarGroup(
  context: ReconciliationWorkspace,
  sorted: ResumeImportFieldCandidate[],
) {
  const { profile, searchPreferences } = context;
  const autoApplicableIndex = sorted.findIndex((candidate) =>
    shouldAutoApply(profile, searchPreferences, candidate),
  );
  const winningIndex = autoApplicableIndex === -1 ? 0 : autoApplicableIndex;

  const groupResolved: ResumeImportFieldCandidate[] = [];
  sorted.forEach((candidate, index) => {
    const autoApply = index === winningIndex && autoApplicableIndex !== -1;
    const recommendation = recommendationForCandidate(candidate);

    if (index === winningIndex) {
      groupResolved.push(
        applyCandidateResolution(
          { profile, searchPreferences },
          candidate,
          autoApply
            ? "auto_applied"
            : recommendation === "abstain"
              ? "abstained"
              : "needs_review",
        ),
      );
      return;
    }

    groupResolved.push(
      applyCandidateResolution(
        { profile, searchPreferences },
        candidate,
        recommendation === "abstain" ? "abstained" : "rejected",
      ),
    );
  });
  return groupResolved;
}
