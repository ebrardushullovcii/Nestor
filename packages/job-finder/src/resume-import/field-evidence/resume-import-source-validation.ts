import { buildValuePreview } from "@nestor/ai-providers";
import type {
  ResumeDocumentBundle,
  ResumeImportFieldCandidate,
} from "@nestor/contracts";
import {
  isObject,
  splitImportedSkills,
  toStringArray,
} from "../workflow/resume-import-common";

import { normalizeText } from "../../shared/job-finder-text-and-ids";

import {
  sourceLines,
  type SourceLine,
  containsValue,
  headingPattern,
  isImportedLocationLine,
} from "./resume-import-source-lines";
import { buildSkillValidator } from "./resume-import-source-skill-validation";
import {
  validateSourceExperience,
  validateSourceHeadline,
  validateSourceTargetRoles,
} from "./resume-import-source-role-validation";
import {
  type SourceRecordValue,
  groundSourceRecord,
} from "./resume-import-source-record-grounding";
export { separateInlineSkillCategories } from "./resume-import-source-lines";
export { splitImportedRole } from "./resume-import-source-lines";

const proficiencyPattern =
  /^(?:native|mother tongue|fluent|bilingual|conversational|basic|beginner|intermediate|advanced|elementary|professional|limited|working|full professional|[ABC][12])\b/i;

/** Validate every extraction branch against source structure before auto-apply. */
export function validateResumeImportSourceCandidate(
  candidate: ResumeImportFieldCandidate,
  bundle?: ResumeDocumentBundle,
  recordCandidates: readonly ResumeImportFieldCandidate[] = [],
): { candidate: ResumeImportFieldCandidate; reject: boolean; review: boolean } {
  const lines = sourceLines(bundle);
  let value = candidate.value;
  let reject = false;
  let review = false;
  const section = candidate.target.section;
  const key = candidate.target.key;
  const validSkill = buildSkillValidator(lines, bundle);

  if (
    section === "identity" &&
    key === "yearsExperience" &&
    value === 0 &&
    !/\b0\s+years?\b/i.test(bundle?.fullText ?? "")
  ) {
    // A default numeric zero is not evidence that the person has no work.
    value = null;
    review = true;
  }
  if (section === "skill") {
    const skills = toStringArray(value)
      .flatMap(splitImportedSkills)
      .filter(validSkill);
    reject = skills.length === 0;
    value =
      typeof value === "string" && skills.length === 1
        ? (skills[0] ?? "")
        : skills;
  }
  if (section === "experience" && isObject(value)) {
    ({ value, review, reject } = validateSourceExperience(
      value,
      candidate,
      { lines, bundle, recordCandidates },
      validSkill,
    ));
  }
  if (
    section === "identity" &&
    key === "headline" &&
    typeof value === "string"
  ) {
    ({ candidate, value, reject } = validateSourceHeadline(
      candidate,
      value,
      { lines, bundle, recordCandidates },
      validateResumeImportSourceCandidate,
    ));
  }

  if (section === "search_preferences" && key === "targetRoles") {
    ({ candidate, value, reject } = validateSourceTargetRoles(
      candidate,
      lines,
      bundle,
    ));
  }

  ({ value, reject, review } = validateRemainingSourceFields(
    candidate,
    { value, reject, review },
    lines,
  ));
  return {
    candidate: {
      ...candidate,
      value,
      normalizedValue: value,
      valuePreview: buildValuePreview(value),
    },
    reject,
    review,
  };
}

function validateSourceLanguage(value: SourceRecordValue, lines: SourceLine[]) {
  const language =
    typeof value.language === "string" ? value.language.trim() : "";
  const matchingLines = lines.filter((line) =>
    containsValue(line.text, language),
  );
  const reject =
    headingPattern.test(language) ||
    /^(?:page\b|disclaimer\b|copyright\b|©)/i.test(language) ||
    language.length > 40 ||
    language.split(/\s+/).length > 4 ||
    /[\d$€£]/.test(language) ||
    (matchingLines.length > 0 &&
      matchingLines.every(
        (line) =>
          line.chrome || /preferences|disclaimer|references/.test(line.section),
      ));
  const review =
    !reject &&
    (typeof value.proficiency !== "string" ||
      !proficiencyPattern.test(value.proficiency));
  return { reject, review };
}

function validateSourceEducation(
  value: SourceRecordValue,
  candidate: ResumeImportFieldCandidate,
  lines: SourceLine[],
) {
  value = groundSourceRecord(value, candidate.target.section, lines);
  const school = typeof value.schoolName === "string" ? value.schoolName : "";
  const evidence = normalizeText(candidate.evidenceText ?? "");
  const schoolIndex = school ? evidence.indexOf(normalizeText(school)) : -1;
  const qualificationEvidence =
    schoolIndex > 0 ? evidence.slice(0, schoolIndex).trim() : "";
  const unsupportedQualification =
    /\p{L}/u.test(qualificationEvidence) &&
    [value.degree, value.fieldOfStudy].some(
      (field) =>
        typeof field === "string" &&
        field.trim() &&
        !containsValue(candidate.evidenceText ?? "", field),
    );
  const review =
    unsupportedQualification ||
    (!value.degree &&
      !value.fieldOfStudy &&
      !value.startDate &&
      !value.endDate) ||
    /\b(?:degree|bachelor|master|associate|diploma)\b|\b(?:19|20)\d{2}\b/i.test(
      school,
    );
  return { value, review };
}

function validateRemainingSourceFields(
  candidate: ResumeImportFieldCandidate,
  {
    value,
    reject,
    review,
  }: {
    value: ResumeImportFieldCandidate["value"];
    reject: boolean;
    review: boolean;
  },
  lines: SourceLine[],
) {
  const { section, key } = candidate.target;
  value = completeSourceLocation(value, { section, key }, lines);
  if (section === "language" && isObject(value)) {
    ({ reject, review } = validateSourceLanguage(value, lines));
  }
  if (section === "education" && isObject(value)) {
    ({ value, review } = validateSourceEducation(value, candidate, lines));
  }
  if (
    (section === "project" || section === "certification") &&
    isObject(value)
  ) {
    const name = typeof value.name === "string" ? value.name : "";
    review =
      name.length > 100 ||
      /https?:\/\/|\n|\b(?:technologies|tools|skills)\s*:/i.test(name);
  }
  if (
    (section === "project" ||
      section === "certification" ||
      section === "education") &&
    typeof value === "string"
  ) {
    // Raw section text is not one record. Keep it available for review.
    review = true;
  }
  return { value, reject, review };
}

function completeSourceLocation(
  value: ResumeImportFieldCandidate["value"],
  {
    section,
    key,
  }: Pick<ResumeImportFieldCandidate["target"], "section" | "key">,
  lines: SourceLine[],
) {
  if (
    section === "location" &&
    key === "currentLocation" &&
    typeof value === "string"
  ) {
    const current = value;
    const complete = lines
      .filter((line) => line.section === "header")
      .flatMap((line) =>
        line.text
          .split(/[|·•●;]/)
          .map((entry) =>
            entry.trim().replace(/^(?:Address|Location)\s*:\s*/i, ""),
          ),
      )
      .find(
        (line) =>
          line.split(",").length === 3 &&
          isImportedLocationLine(line) &&
          containsValue(line, current),
      );
    if (complete) value = complete;
  }
  return value;
}
