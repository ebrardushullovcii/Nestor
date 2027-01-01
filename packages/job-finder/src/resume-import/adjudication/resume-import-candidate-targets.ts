import { isObject } from "../workflow/resume-import-common";
import { normalizeText } from "../../shared/job-finder-text-and-ids";
import type { ResumeImportFieldCandidate } from "@nestor/contracts";

export function recordFieldText(value: unknown, key: string): string {
  if (!isObject(value)) {
    return "";
  }
  const field = value[key];
  return typeof field === "string" ? normalizeText(field) : "";
}

export function hasMeaningfulRecordValue(
  candidate: ResumeImportFieldCandidate,
): boolean {
  if (
    !isRecordTarget(candidate) ||
    candidate.target.section !== "education" ||
    !isObject(candidate.value)
  ) {
    return true;
  }
  return ["schoolName", "degree", "fieldOfStudy"].some(
    (key) => recordFieldText(candidate.value, key).length > 0,
  );
}

export function isListTarget(candidate: ResumeImportFieldCandidate): boolean {
  if (
    candidate.target.section === "skill" &&
    candidate.target.key === "record"
  ) {
    return true;
  }

  return [
    "targetRoles",
    "locations",
    "workModes",
    "employmentTypes",
    "skills",
    "skillGroups.coreSkills",
    "skillGroups.tools",
    "skillGroups.languagesAndFrameworks",
    "skillGroups.softSkills",
    "skillGroups.highlightedSkills",
  ].includes(candidate.target.key);
}

export function isRecordTarget(candidate: ResumeImportFieldCandidate): boolean {
  return [
    "experience",
    "education",
    "certification",
    "link",
    "project",
    "language",
    "proof_point",
  ].includes(candidate.target.section);
}

export const EMPTY_VALUE_REASON = "empty_value_candidate";

/**
 * A suggestion with nothing in it: no value, an empty string or list, or a
 * record whose every field is empty. The model reports a field it found no
 * answer for this way (`employmentTypes: null`, "omitted"). Kept for review it
 * became an empty card whose Confirm saved nothing.
 */
export function isEmptyCandidateValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim().length === 0;
  if (typeof value === "number" || typeof value === "boolean") return false;
  if (Array.isArray(value)) return value.every(isEmptyCandidateValue);
  if (isObject(value)) {
    return Object.entries(value).every(
      ([key, entry]) =>
        key === "id" ||
        key === "isDraft" ||
        key.endsWith("Id") ||
        key.endsWith("Ids") ||
        isEmptyCandidateValue(entry),
    );
  }
  return false;
}
