import {
  type CandidateProfile,
  resolveProofEntryProvenance,
  type ResumeImportFieldCandidate,
} from "@nestor/contracts";
import {
  sameProofPoint,
  sameProofProvenance,
  proofHasExplicitProvenance,
  buildEffectiveExperiencesForProofReconciliation,
} from "../workflow/resume-import-common";
import {
  normalizeText,
  uniqueStrings,
} from "../../shared/job-finder-text-and-ids";
import type { ResolvedResumeImportSelection } from "./resume-import-apply-input";
import { mergeExperienceRecords, mergeProjectRecords } from "../profile-merge";

function findMatchingProofBankEntry(
  entries: readonly CandidateProfile["proofBank"][number][],
  incoming: CandidateProfile["proofBank"][number],
  experiences: readonly CandidateProfile["experiences"][number][],
): CandidateProfile["proofBank"][number] | undefined {
  const matches = entries.filter((saved) =>
    sameProofPoint(saved, incoming, experiences),
  );
  if (matches.length === 0) return undefined;
  if (matches.length === 1) return matches[0];

  // Multiple existing records share the same text/metric across different
  // employers or projects: only merge when provenance matches uniquely.
  const exactProvenanceMatches = matches.filter((saved) =>
    sameProofProvenance(saved, incoming, experiences),
  );
  if (exactProvenanceMatches.length === 1) return exactProvenanceMatches[0];

  if (proofHasExplicitProvenance(incoming)) {
    const legacyUnlinked = matches.filter(
      (saved) => !proofHasExplicitProvenance(saved),
    );
    if (legacyUnlinked.length === 1) return legacyUnlinked[0];
  }
  return undefined;
}

function uniqueExactIds(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

export function mergeProofBankEntries(
  existing: CandidateProfile["proofBank"],
  extracted: CandidateProfile["proofBank"],
  {
    experiences,
    projects,
    matchExperiences,
  }: {
    experiences: CandidateProfile["experiences"];
    projects: CandidateProfile["projects"];
    matchExperiences: CandidateProfile["experiences"];
  },
): CandidateProfile["proofBank"] {
  if (extracted.length === 0) {
    return existing;
  }

  const merged = [...existing];
  const usedIds = new Set(existing.map((entry) => entry.id));
  extracted.forEach((entry, index) => {
    const match = findMatchingProofBankEntry(merged, entry, matchExperiences);
    const baseId = `proof_${index}_${normalizeText(entry.title).replaceAll(" ", "_")}`;
    let id = match?.id ?? baseId;
    for (let suffix = 1; !match && usedIds.has(id); suffix += 1)
      id = `${baseId}_${suffix}`;
    usedIds.add(id);
    const baseRecord = buildProofRecord(id, entry, match);
    const record = attributeProofRecord(baseRecord, experiences, {
      matchExperiences,
      projects,
    });
    if (match) merged.splice(merged.indexOf(match), 1, record);
    else merged.push(record);
  });
  return merged;
}

export function prepareRecordMerge(
  profile: CandidateProfile,
  selection: ResolvedResumeImportSelection,
  candidates: readonly ResumeImportFieldCandidate[],
  replaceExperienceAchievementsForCandidateId: string | null | undefined,
) {
  // The shared merge retains saved dates for omitted fields. A role
  // explicitly marked current has an open end, not a missing date.
  const openRoles = new Set(
    selection.experiences
      .filter((entry) => entry.isCurrent)
      .map((entry) => entry.id),
  );
  const mergedExperiences = mergeExperienceRecords(
    profile.experiences.map((entry) =>
      openRoles.has(entry.id) ? { ...entry, endDate: null } : entry,
    ),
    selection.experiences,
    {
      replaceAchievementsForRecordIds: candidates
        .filter(
          (candidate) =>
            candidate.id === replaceExperienceAchievementsForCandidateId &&
            candidate.resolution === "auto_applied" &&
            candidate.sourceKind === "model_experience" &&
            candidate.target.section === "experience" &&
            candidate.target.key === "record",
        )
        .flatMap((candidate) =>
          candidate.target.recordId ? [candidate.target.recordId] : [],
        ),
    },
  );
  const mergedProjects = mergeProjectRecords(
    profile.projects,
    selection.projects,
  );
  const proofMatchExperiences = buildEffectiveExperiencesForProofReconciliation(
    mergedExperiences,
    candidates.filter(
      (candidate) =>
        candidate.resolution === "needs_review" ||
        candidate.resolution === "auto_applied",
    ),
  );
  return { mergedExperiences, mergedProjects, proofMatchExperiences };
}

function buildProofRecord(
  id: string,
  entry: CandidateProfile["proofBank"][number],
  match: CandidateProfile["proofBank"][number] | undefined,
) {
  const baseRecord: CandidateProfile["proofBank"][number] = {
    id,
    title: match?.title ?? entry.title,
    claim: match?.claim ?? entry.claim,
    heroMetric: match?.heroMetric ?? entry.heroMetric,
    supportingContext: match?.supportingContext ?? entry.supportingContext,
    ...mergeProofAttribution(entry, match),
    roleFamilies: uniqueStrings([
      ...(match?.roleFamilies ?? []),
      ...entry.roleFamilies,
    ]),
    projectIds: uniqueExactIds([
      ...(match?.projectIds ?? []),
      ...entry.projectIds,
    ]),
    linkIds: uniqueExactIds([...(match?.linkIds ?? []), ...entry.linkIds]),
  };
  return baseRecord;
}

function attributeProofRecord(
  baseRecord: CandidateProfile["proofBank"][number],
  experiences: CandidateProfile["experiences"],
  {
    matchExperiences,
    projects,
  }: {
    matchExperiences: CandidateProfile["experiences"];
    projects: CandidateProfile["projects"];
  },
) {
  // Only link an experienceId from explicitly supplied employer/role fields.
  // Never persist inferred provenance as saved fields on unattributed proofs,
  // and never persist an unaccepted/synthetic experience ID or collapse when
  // another stint for the same employer+role is arriving in the same import.
  const hasExplicitEmployerOrRole = Boolean(
    !baseRecord.experienceId &&
    (baseRecord.employerName?.trim() || baseRecord.roleTitle?.trim()),
  );
  const resolved = hasExplicitEmployerOrRole
    ? resolveProofEntryProvenance(baseRecord, {
        experiences: matchExperiences,
        projects,
      })
    : null;
  const resolvedExperienceSaved = Boolean(
    resolved?.experienceId &&
    experiences.some((exp) => !exp.isDraft && exp.id === resolved.experienceId),
  );
  const record: CandidateProfile["proofBank"][number] =
    resolved &&
    resolved.source === "saved" &&
    resolved.attribution === "experience" &&
    resolved.experienceId &&
    resolvedExperienceSaved
      ? {
          ...baseRecord,
          experienceId: resolved.experienceId,
        }
      : baseRecord;
  return record;
}

function mergeProofAttribution(
  entry: CandidateProfile["proofBank"][number],
  match: CandidateProfile["proofBank"][number] | undefined,
) {
  return {
    experienceId: match?.experienceId ?? entry.experienceId ?? null,
    employerName: match?.employerName ?? entry.employerName ?? null,
    roleTitle: match?.roleTitle ?? entry.roleTitle ?? null,
  };
}
