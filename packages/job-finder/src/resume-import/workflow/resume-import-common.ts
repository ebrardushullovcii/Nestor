import { isDeepStrictEqual } from "node:util";
import {
  type CandidateExperience,
  type CandidateProfile,
  type ResumeImportFieldCandidate,
} from "@nestor/contracts";
import {
  areEquivalentEducationRecords,
  areEquivalentCertificationReadings,
  areEquivalentExperienceRecords,
} from "../record-identity/resume-record-identity";
import { normalizeText } from "../../shared/job-finder-text-and-ids";
import {
  sameRecordField,
  isObject,
  recordFieldText,
} from "../field-evidence/resume-import-text-values";
import { sameProofPoint } from "../adjudication/resume-import-proof-results";
export { isObject } from "../field-evidence/resume-import-text-values";
export { proofHasExplicitProvenance } from "../field-evidence/resume-import-proof-identity";
export { sameProofPoint } from "../adjudication/resume-import-proof-results";
export { sameProofProvenance } from "../field-evidence/resume-import-proof-identity";
export { toStringArray } from "../field-evidence/resume-import-text-values";
export { toCandidateListValues } from "../field-evidence/resume-import-text-values";
export { toNarrativeStringArray } from "../field-evidence/resume-import-text-values";
export { stripImportFormatting } from "../field-evidence/resume-import-text-values";
export { cleanImportedValue } from "../field-evidence/resume-import-text-values";
export { splitImportedSkills } from "../field-evidence/resume-import-text-values";

/** A bare dollar sign does not identify which dollar the person means. */
export function normalizeImportCurrency(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const token = value.trim().toUpperCase();
  if (token === "€") return "EUR";
  if (token === "£") return "GBP";
  return token && token !== "$" ? token : null;
}

export function isClearlyResumeDateRange(value: unknown): boolean {
  if (typeof value !== "string") {
    return false;
  }

  const trimmed = value.trim();
  // The offline phone matcher may see the whole range or just one
  // dotted date when an en dash separates the dates.
  return (
    /^(?:19|20)\d{2}\s*[-–—]\s*(?:19|20)\d{2}$/u.test(trimmed) ||
    /^(?:\d{1,2}\.)?\d{1,2}\.(?:19|20)\d{2}(?:\s*[-–—]\s*(?:\d{1,2}\.)?\d{1,2}\.(?:19|20)\d{2})?$/u.test(
      trimmed,
    )
  );
}

/** The identity read from the document, independently of later profile edits. */
export function deriveBaseResumeSourceIdentity(
  candidates: readonly ResumeImportFieldCandidate[],
): CandidateProfile["baseResume"]["sourceIdentity"] | undefined {
  const source = candidates.filter(
    (candidate) => candidate.sourceKind === "model_identity_summary",
  );
  if (!source.length) return undefined;
  const field = (section: string, key: string) => {
    const value = source.find(
      (candidate) =>
        candidate.target.section === section &&
        candidate.target.key === key &&
        typeof candidate.value === "string",
    )?.value;
    return typeof value === "string" ? value : null;
  };
  return {
    fullName: field("identity", "fullName"),
    email: field("contact", "email"),
  };
}

export function stringifyCandidateTarget(
  candidate: ResumeImportFieldCandidate,
): string {
  return [
    candidate.target.section,
    candidate.target.key,
    candidate.target.recordId ?? "",
  ]
    .join("|")
    .trim();
}

export function areEquivalentRecordCandidates(
  left: ResumeImportFieldCandidate,
  right: ResumeImportFieldCandidate,
  experiences?: readonly CandidateExperience[],
): boolean {
  if (
    left.target.section !== right.target.section ||
    left.target.key !== right.target.key
  ) {
    return false;
  }

  switch (left.target.section) {
    case "experience":
      return (
        areEquivalentExperienceRecords(left.value, right.value) ||
        areEquivalentExperienceStubs(left.value, right.value)
      );
    case "education":
      return (
        areEquivalentEducationRecords(
          left.value,
          right.value,
          educationReadingsShareSource(left, right),
        ) || areEquivalentEducationStubs(left.value, right.value)
      );
    case "language":
      return sameRecordField(left.value, right.value, "language");
    case "proof_point":
      return sameProofPoint(left.value, right.value, experiences);
    case "link":
      return sameRecordField(left.value, right.value, "url");
    case "project":
      return sameRecordField(left.value, right.value, "name");
    case "certification":
      return (
        sameRecordField(left.value, right.value, "name") ||
        areEquivalentCertificationReadings(left.value, right.value)
      );
    default:
      return false;
  }
}

function educationReadingsShareSource(
  left: ResumeImportFieldCandidate,
  right: ResumeImportFieldCandidate,
): boolean {
  if (left.sourceBlockIds.some((id) => right.sourceBlockIds.includes(id)))
    return true;

  const schools = [left.value, right.value].flatMap((value) =>
    isObject(value) && typeof value.schoolName === "string"
      ? [normalizeText(value.schoolName)]
      : [],
  );
  const evidenceParts = (candidate: ResumeImportFieldCandidate) =>
    [
      candidate.evidenceText ?? "",
      ...(candidate.evidenceText?.split(/\r?\n/) ?? []),
    ]
      .map(normalizeText)
      .filter((text) => {
        const beyondSchool = schools.reduce(
          (remaining, school) =>
            school ? remaining.replaceAll(school, "").trim() : remaining,
          text,
        );
        return /[a-z]/.test(beyondSchool);
      });
  const leftEvidence = evidenceParts(left);
  return evidenceParts(right).some((rightText) =>
    leftEvidence.some(
      (leftText) =>
        ` ${leftText} `.includes(` ${rightText} `) ||
        ` ${rightText} `.includes(` ${leftText} `),
    ),
  );
}

/**
 * The model read a role without its employer and with a shortened title;
 * the text reader found the employer line. Same start month plus a title
 * that shares its main words is the same job, not a second one.
 */
function areEquivalentExperienceStubs(left: unknown, right: unknown): boolean {
  const leftCompany = recordFieldText(left, "companyName");
  const rightCompany = recordFieldText(right, "companyName");
  if (leftCompany && rightCompany) {
    // Text and page images can give exactly the same undated role different
    // candidate IDs. Company and title alone cannot identify a stint.
    return (
      Boolean(recordFieldText(left, "title")) && isDeepStrictEqual(left, right)
    );
  }
  const leftStart = recordFieldText(left, "startDate");
  const rightStart = recordFieldText(right, "startDate");
  if (!leftStart || leftStart !== rightStart) {
    return false;
  }
  const leftTitle = recordFieldText(left, "title");
  const rightTitle = recordFieldText(right, "title");
  if (!leftTitle || !rightTitle) {
    return false;
  }
  const tokens = (text: string) =>
    new Set(text.split(/[^a-z0-9]+/).filter((token) => token.length >= 3));
  const leftTokens = tokens(leftTitle);
  const rightTokens = tokens(rightTitle);
  const shared = [...leftTokens].filter((token) => rightTokens.has(token));
  return shared.length >= Math.min(leftTokens.size, rightTokens.size, 2);
}

/**
 * Combines saved experiences with distinct incoming experience candidates from
 * the current import run so proof reconciliation and merging never treat an
 * employer+role as unique when a second stint is arriving in the same import.
 */
export function buildEffectiveExperiencesForProofReconciliation(
  savedExperiences: readonly CandidateExperience[],
  candidates: readonly ResumeImportFieldCandidate[],
): CandidateExperience[] {
  const effective: CandidateExperience[] = [...savedExperiences];

  for (const candidate of candidates) {
    if (
      candidate.target.section !== "experience" ||
      candidate.target.key !== "record" ||
      !isObject(candidate.value)
    ) {
      continue;
    }

    const companyName =
      typeof candidate.value.companyName === "string"
        ? candidate.value.companyName.trim()
        : "";
    if (!companyName) {
      continue;
    }

    const incomingRecord = buildIncomingExperience(
      candidate,
      candidate.value,
      companyName,
      effective,
    );

    const alreadyTracked = effective.some(
      (existing) =>
        areEquivalentExperienceRecords(existing, incomingRecord) ||
        areEquivalentExperienceStubs(existing, incomingRecord),
    );
    if (!alreadyTracked) {
      effective.push(incomingRecord);
    }
  }

  return effective;
}

/**
 * The model often names the degree but not the school, while the text reader
 * finds the school line: same qualification, read twice. When one side has no
 * school, matching degree and field is enough to treat them as one.
 */
function areEquivalentEducationStubs(left: unknown, right: unknown): boolean {
  const leftSchool = recordFieldText(left, "schoolName");
  const rightSchool = recordFieldText(right, "schoolName");
  if (leftSchool && rightSchool) {
    return false;
  }
  const leftDegree = recordFieldText(left, "degree");
  const rightDegree = recordFieldText(right, "degree");
  const leftField = recordFieldText(left, "fieldOfStudy");
  const rightField = recordFieldText(right, "fieldOfStudy");
  const degreeMatches =
    leftDegree.length > 0 &&
    rightDegree.length > 0 &&
    (leftDegree === rightDegree ||
      leftDegree.includes(rightDegree) ||
      rightDegree.includes(leftDegree));
  const fieldMatches =
    leftField.length > 0 &&
    rightField.length > 0 &&
    (leftField === rightField ||
      leftField.includes(rightField) ||
      rightField.includes(leftField));
  return degreeMatches && (!leftField || !rightField || fieldMatches);
}

function buildIncomingExperience(
  candidate: ResumeImportFieldCandidate,
  value: Record<string, unknown>,
  companyName: string,
  effective: readonly CandidateExperience[],
): CandidateExperience {
  const title = typeof value.title === "string" ? value.title.trim() : "";
  const requestedId =
    (typeof value.id === "string" && value.id.trim()) ||
    candidate.target.recordId?.trim() ||
    `incoming_${candidate.id}`;
  const id = effective.some((existing) => existing.id.trim() === requestedId)
    ? `incoming_${candidate.id}`
    : requestedId;
  return {
    id,
    companyName,
    companyUrl: null,
    title: title || null,
    employmentType: null,
    location:
      typeof value.location === "string" ? value.location.trim() || null : null,
    workMode: [],
    startDate:
      typeof value.startDate === "string"
        ? value.startDate.trim() || null
        : null,
    endDate:
      typeof value.endDate === "string" ? value.endDate.trim() || null : null,
    isCurrent: Boolean(value.isCurrent),
    isDraft: Boolean(value.isDraft),
    summary: null,
    achievements: [],
    skills: [],
    domainTags: [],
    peopleManagementScope: null,
    ownershipScope: null,
  };
}
