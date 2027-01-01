import { isDeepStrictEqual } from "node:util";
import { buildValuePreview } from "@nestor/ai-providers";
import {
  ResumeImportFieldCandidateSchema,
  type CandidateProfile,
  type ResumeImportFieldCandidate,
} from "@nestor/contracts";

import {
  areEquivalentRecordCandidates,
  isObject,
  sameProofPoint,
  toCandidateListValues,
} from "./resume-import-common";
import { hasExplicitUserDecision } from "./resume-import-concurrent-edits";
import {
  isListTarget,
  isRecordTarget,
  recordDetailsAlreadySaved,
  scalarValueMatchesCandidate,
  normalizeLinkForComparison,
} from "../resume-import-reconciliation";
import {
  areEquivalentCertificationReadings,
  areEquivalentEducationRecords,
  areEquivalentExperienceRecords,
} from "../record-identity/resume-record-identity";
import { normalizeText } from "../../shared/job-finder-text-and-ids";

const UNCHANGED_SOURCE_ALREADY_IMPORTED_REASON =
  "unchanged_source_already_imported";

/** A question still awaiting an answer is not a correction. */
function settledOnPreviousImport(
  candidate: ResumeImportFieldCandidate,
): boolean {
  return (
    candidate.resolution === "auto_applied" ||
    hasExplicitUserDecision(candidate) ||
    candidate.resolutionReason === "already_matches_workspace_value" ||
    candidate.resolutionReason === UNCHANGED_SOURCE_ALREADY_IMPORTED_REASON
  );
}

function recordFieldText(value: unknown, key: string): string {
  if (!isObject(value)) {
    return "";
  }
  const field = value[key];
  return typeof field === "string" ? normalizeText(field) : "";
}

function recordStillSavedInProfile(
  profile: CandidateProfile,
  candidate: ResumeImportFieldCandidate,
): boolean {
  switch (candidate.target.section) {
    case "experience":
      return profile.experiences.some(
        (saved) =>
          saved.id === candidate.target.recordId ||
          areEquivalentExperienceRecords(saved, candidate.value),
      );
    case "education":
      return profile.education.some((saved) =>
        areEquivalentEducationRecords(saved, candidate.value),
      );
    case "certification": {
      const name = recordFieldText(candidate.value, "name");
      return profile.certifications.some(
        (saved) =>
          (name.length > 0 && normalizeText(saved.name ?? "") === name) ||
          areEquivalentCertificationReadings(saved, candidate.value),
      );
    }
    case "project": {
      const name = recordFieldText(candidate.value, "name");
      return Boolean(
        name &&
        profile.projects.some(
          (saved) => normalizeText(saved.name ?? "") === name,
        ),
      );
    }
    case "link": {
      const incomingUrl = normalizeLinkForComparison(
        isObject(candidate.value) ? candidate.value.url : candidate.value,
      );
      if (!incomingUrl) {
        return false;
      }
      return profile.links.some(
        (saved) => normalizeLinkForComparison(saved.url) === incomingUrl,
      );
    }
    case "language": {
      const language = recordFieldText(candidate.value, "language");
      return Boolean(
        language &&
        profile.spokenLanguages.some(
          (saved) => normalizeText(saved.language) === language,
        ),
      );
    }
    case "proof_point":
      return profile.proofBank.some((saved) =>
        sameProofPoint(saved, candidate.value, profile.experiences),
      );
    default:
      return false;
  }
}

function currentSkillSetForCandidate(
  profile: CandidateProfile,
  candidate: ResumeImportFieldCandidate,
): Set<string> {
  let values: readonly string[];
  switch (candidate.target.key) {
    case "skillGroups.coreSkills":
      values = profile.skillGroups.coreSkills;
      break;
    case "skillGroups.tools":
      values = profile.skillGroups.tools;
      break;
    case "skillGroups.languagesAndFrameworks":
      values = profile.skillGroups.languagesAndFrameworks;
      break;
    case "skillGroups.softSkills":
      values = profile.skillGroups.softSkills;
      break;
    case "skillGroups.highlightedSkills":
      values = [
        ...profile.skillGroups.highlightedSkills,
        ...profile.professionalSummary.strengths,
      ];
      break;
    default:
      values = [...profile.skills, ...profile.professionalSummary.strengths];
      break;
  }
  return new Set(values.map(normalizeText).filter(Boolean));
}

function allCurrentProfileSkills(profile: CandidateProfile): Set<string> {
  return new Set(
    [
      ...profile.skills,
      ...profile.skillGroups.coreSkills,
      ...profile.skillGroups.tools,
      ...profile.skillGroups.languagesAndFrameworks,
      ...profile.skillGroups.softSkills,
      ...profile.skillGroups.highlightedSkills,
      ...profile.professionalSummary.strengths,
    ]
      .map(normalizeText)
      .filter(Boolean),
  );
}

/** A cached upload changes only the file. Keep pending suggestions actionable
 * under their new run ID without applying previously saved fields again. */
export function markUnchangedSourceCandidatesSettled(
  candidates: readonly ResumeImportFieldCandidate[],
  now: string,
): ResumeImportFieldCandidate[] {
  return candidates.map((candidate) =>
    candidate.resolution === "auto_applied"
      ? rejectAsAlreadyImported(candidate, now)
      : candidate,
  );
}

function rejectAsAlreadyImported(
  candidate: ResumeImportFieldCandidate,
  now: string,
): ResumeImportFieldCandidate {
  return ResumeImportFieldCandidateSchema.parse({
    ...candidate,
    resolution: "rejected",
    resolutionReason: UNCHANGED_SOURCE_ALREADY_IMPORTED_REASON,
    resolvedAt: now,
  });
}

/**
 * An updated file can repeat the same facts as the file it replaces. Keep
 * settled choices for those facts through both fresh readings and uploads.
 * New details on a saved record still go through normal reconciliation.
 */
export function preserveUserCorrectionsForUnchangedSource(input: {
  candidates: readonly ResumeImportFieldCandidate[];
  priorSourceCandidates: readonly ResumeImportFieldCandidate[];
  profile: CandidateProfile;
  now: string;
}): ResumeImportFieldCandidate[] {
  const settled = input.priorSourceCandidates.filter(settledOnPreviousImport);
  if (settled.length === 0) {
    return [...input.candidates];
  }

  const priorSkillValues = new Set(
    settled
      .filter((candidate) => candidate.target.section === "skill")
      .flatMap((candidate) => toCandidateListValues(candidate))
      .map(normalizeText)
      .filter(Boolean),
  );
  const allSavedSkills = allCurrentProfileSkills(input.profile);

  return input.candidates.map((candidate) => {
    if (
      candidate.resolution === "rejected" ||
      candidate.resolution === "abstained" ||
      hasExplicitUserDecision(candidate)
    ) {
      return candidate;
    }

    if (candidate.target.section === "skill" && isListTarget(candidate)) {
      return preserveRemovedSkills(candidate, input, {
        settled,
        priorSkillValues,
        allSavedSkills,
      });
    }

    if (isListTarget(candidate)) {
      const priorValuesForKey = new Set(
        settled
          .filter(
            (prior) =>
              prior.target.section === candidate.target.section &&
              prior.target.key === candidate.target.key,
          )
          .flatMap((prior) => toCandidateListValues(prior))
          .map(normalizeText)
          .filter(Boolean),
      );
      const incomingValues = toCandidateListValues(candidate);
      if (
        incomingValues.length > 0 &&
        incomingValues.every((entry) =>
          priorValuesForKey.has(normalizeText(entry)),
        )
      ) {
        return rejectAsAlreadyImported(candidate, input.now);
      }
      return candidate;
    }

    if (isRecordTarget(candidate)) {
      const matchingPriors = settled.filter((prior) =>
        areEquivalentRecordCandidates(
          prior,
          candidate,
          input.profile.experiences,
        ),
      );
      if (matchingPriors.length === 0) {
        return candidate;
      }

      // If the user deleted (or replaced) this record from their profile,
      // never resurrect it on an unchanged-source re-read.
      if (!recordStillSavedInProfile(input.profile, candidate)) {
        return rejectAsAlreadyImported(candidate, input.now);
      }

      // If the record is still saved and the re-read adds nothing beyond what
      // the prior run already settled, do not resurface a stale conflict.
      if (
        matchingPriors.some(
          (prior) =>
            isObject(prior.value) &&
            recordDetailsAlreadySaved(prior.value, candidate.value),
        )
      ) {
        return rejectAsAlreadyImported(candidate, input.now);
      }

      return candidate;
    }

    // The application contact mirrors the primary contact until the person
    // chooses a separate one. A delayed repeat of a number or email they
    // just corrected is the same fact, even if it arrived in a different section.
    const mirroredContact =
      candidate.target.section === "application_identity"
        ? candidate.target.key === "preferredPhone"
          ? "phone"
          : candidate.target.key === "preferredEmail"
            ? "email"
            : null
        : null;
    const matchingPriorScalar = settled.some(
      (prior) =>
        ((prior.target.section === candidate.target.section &&
          prior.target.key === candidate.target.key) ||
          (mirroredContact !== null &&
            prior.target.section === "contact" &&
            prior.target.key === mirroredContact &&
            !scalarValueMatchesCandidate(
              input.profile[mirroredContact],
              candidate,
            ))) &&
        (isDeepStrictEqual(prior.value, candidate.value) ||
          scalarValueMatchesCandidate(prior.value, candidate)),
    );
    if (matchingPriorScalar) {
      return rejectAsAlreadyImported(candidate, input.now);
    }

    return candidate;
  });
}

function preserveRemovedSkills(
  candidate: ResumeImportFieldCandidate,
  input: Parameters<typeof preserveUserCorrectionsForUnchangedSource>[0],
  {
    settled,
    priorSkillValues,
    allSavedSkills,
  }: {
    settled: readonly ResumeImportFieldCandidate[];
    priorSkillValues: ReadonlySet<string>;
    allSavedSkills: ReadonlySet<string>;
  },
): ResumeImportFieldCandidate {
  const incomingValues = toCandidateListValues(candidate);
  if (incomingValues.length === 0) {
    return candidate;
  }
  const currentValues = currentSkillSetForCandidate(input.profile, candidate);
  const isSkillGroupTarget = candidate.target.key.startsWith("skillGroups.");
  const priorValuesForExactTarget = isSkillGroupTarget
    ? new Set(
        settled
          .filter(
            (prior) =>
              prior.target.section === "skill" &&
              prior.target.key === candidate.target.key,
          )
          .flatMap((prior) => toCandidateListValues(prior))
          .map(normalizeText)
          .filter(Boolean),
      )
    : priorSkillValues;

  const wasRemovedByUser = (normalized: string): boolean => {
    if (currentValues.has(normalized)) {
      return false;
    }
    if (priorValuesForExactTarget.has(normalized)) {
      return true;
    }
    return priorSkillValues.has(normalized) && !allSavedSkills.has(normalized);
  };

  const genuinelyNew = incomingValues.filter((entry) => {
    const normalized = normalizeText(entry);
    return (
      normalized.length > 0 &&
      !currentValues.has(normalized) &&
      !wasRemovedByUser(normalized)
    );
  });
  const touchesPreviouslyRemoved = incomingValues.some((entry) => {
    const normalized = normalizeText(entry);
    return normalized.length > 0 && wasRemovedByUser(normalized);
  });

  if (genuinelyNew.length === 0) {
    if (
      touchesPreviouslyRemoved ||
      incomingValues.every((entry) =>
        priorValuesForExactTarget.has(normalizeText(entry)),
      )
    ) {
      return rejectAsAlreadyImported(candidate, input.now);
    }
    return candidate;
  }

  if (touchesPreviouslyRemoved) {
    const nextValue =
      typeof candidate.value === "string" && genuinelyNew.length === 1
        ? genuinelyNew[0]!
        : genuinelyNew;
    return ResumeImportFieldCandidateSchema.parse({
      ...candidate,
      value: nextValue,
      normalizedValue: nextValue,
      valuePreview: buildValuePreview(nextValue),
    });
  }

  return candidate;
}
