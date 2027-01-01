import {
  type ResumeImportFieldCandidate,
  type ResumeDocumentBundle,
  ResumeImportFieldCandidateSchema,
} from "@nestor/contracts";
import { isObject } from "../workflow/resume-import-common";
import { normalizeExperience } from "../field-evidence/resume-import-experience-normalization";
import { normalizeEducation } from "../field-evidence/resume-import-education-normalization";
import {
  normalizeCertification,
  normalizeLink,
  normalizeProject,
  normalizeLanguage,
  normalizeProofPoint,
} from "../workflow/resume-import-background-normalization";
import { isRecordTarget } from "../adjudication/resume-import-candidate-targets";
import { buildValuePreview } from "@nestor/ai-providers";

export function normalizeRecordCandidateValue(
  candidate: ResumeImportFieldCandidate,
  bundle?: ResumeDocumentBundle,
  readByModel = false,
): ResumeImportFieldCandidate["value"] {
  const parsedValue = (() => {
    if (typeof candidate.value !== "string") {
      return candidate.value;
    }

    try {
      const parsed: unknown = JSON.parse(candidate.value);
      return isObject(parsed) ? parsed : candidate.value;
    } catch {
      return candidate.value;
    }
  })();

  if (!isObject(parsedValue)) {
    return candidate.value;
  }

  switch (candidate.target.section) {
    case "experience":
      return normalizeExperience(parsedValue, bundle, readByModel);
    case "education":
      return normalizeEducation(parsedValue, candidate);
    case "certification":
      return normalizeCertification(parsedValue);
    case "link":
      return normalizeLink(parsedValue);
    case "project":
      return normalizeProject(parsedValue);
    case "language":
      return normalizeLanguage(parsedValue);
    case "proof_point":
      return normalizeProofPoint(parsedValue);
    default:
      return candidate.value;
  }
}

export function normalizeRecordCandidateForReconciliation(
  candidate: ResumeImportFieldCandidate,
  bundle?: ResumeDocumentBundle,
  readByModel = false,
): ResumeImportFieldCandidate {
  // Some providers emit one named skill object per candidate. Normalize it
  // to the supported single-skill record before ranking and applying it;
  // otherwise a slug key can be marked applied without reaching the profile.
  if (
    candidate.target.section === "skill" &&
    isObject(candidate.value) &&
    typeof candidate.value.name === "string" &&
    candidate.value.name.trim()
  ) {
    const value = candidate.value.name.trim();
    return ResumeImportFieldCandidateSchema.parse({
      ...candidate,
      target: {
        ...candidate.target,
        key: "record",
        recordId: candidate.target.recordId ?? candidate.target.key,
      },
      value,
      normalizedValue: value,
      valuePreview: value,
    });
  }
  if (!isRecordTarget(candidate)) {
    return candidate;
  }

  const value = normalizeRecordCandidateValue(candidate, bundle, readByModel);
  // The model sometimes keys a structured record by a slug ("experiences",
  // "albanian") instead of "record". Same section, same object shape, same
  // person's job: it must group with the deterministic twin instead of
  // showing up beside it as a second copy to confirm.
  const target =
    candidate.target.key !== "record" && isObject(value)
      ? {
          section: candidate.target.section,
          key: "record",
          recordId: candidate.target.recordId ?? candidate.target.key,
        }
      : candidate.target;
  if (value === candidate.value && target === candidate.target) {
    return candidate;
  }

  return ResumeImportFieldCandidateSchema.parse({
    ...candidate,
    target,
    value,
    valuePreview: buildValuePreview(value),
  });
}
