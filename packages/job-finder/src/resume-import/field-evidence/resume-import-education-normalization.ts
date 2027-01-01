import type { ResumeImportFieldCandidate } from "@nestor/contracts";
import {
  readAliasString,
  readAliasDateText,
} from "../saved-profile/resume-import-record-aliases";
import { normalizeSupportedEducationValue } from "./resume-import-education-evidence";
import { normalizeText } from "../../shared/job-finder-text-and-ids";
import { canonicalizeRecordDateText } from "../record-identity/resume-record-identity";

export function normalizeEducation(
  value: Record<string, unknown>,
  candidate: ResumeImportFieldCandidate,
) {
  // The model names the school "institution" in some runs and the dates
  // "startYear"/"endYear" in others. Reading only the canonical keys
  // imported "BSc Software Engineering" with no school at all.
  const schoolName = readAliasString(value, [
    "schoolName",
    "school",
    "institution",
    "institutionName",
    "university",
    "college",
  ]);
  const rawDegree = readAliasString(value, [
    "degree",
    "qualification",
    "degreeName",
  ]);
  const degreeYear = rawDegree?.match(/^(.*?\S)[,\s]+((?:19|20)\d{2})$/);
  const cleanDegree = degreeYear?.[1] ?? rawDegree;
  const degreeWithField = cleanDegree?.match(
    /^(.*?(?:degree|associate of (?:applied science|arts|science)|bachelor of (?:arts|science)|master of (?:arts|science)))(?:\s+in\s+|,\s+)(.+)$/i,
  );
  const degree = normalizeSupportedEducationValue(
    candidate,
    degreeWithField?.[1] ?? cleanDegree,
    "degree",
  );
  const rawField =
    readAliasString(value, ["fieldOfStudy", "field", "major", "subject"]) ??
    degreeWithField?.[2];
  const fieldYear = rawField?.match(/^(.*?\S)[,\s]+((?:19|20)\d{2})$/);
  const fieldOfStudy = normalizeSupportedEducationValue(
    candidate,
    fieldYear?.[1] ?? rawField,
    "fieldOfStudy",
  );
  const location = normalizeSupportedEducationValue(
    candidate,
    value.location,
    "location",
  );
  const rawSummary = readAliasString(value, ["summary", "description"]);
  return {
    schoolName,
    degree,
    fieldOfStudy,
    location: resolveEducationLocation(location, schoolName),
    startDate: canonicalizeRecordDateText(
      readAliasDateText(value, ["startDate", "start", "from", "startYear"]),
    ),
    endDate: canonicalizeRecordDateText(
      readAliasDateText(value, [
        "endDate",
        "end",
        "to",
        "endYear",
        "graduationDate",
        "graduationYear",
      ]) ??
        fieldYear?.[2] ??
        degreeYear?.[2],
    ),
    summary:
      rawSummary &&
      candidate.evidenceText &&
      normalizeText(rawSummary) === normalizeText(candidate.evidenceText)
        ? null
        : rawSummary,
  };
}

function resolveEducationLocation(
  location: string | null,
  schoolName: string | null,
) {
  return location &&
    schoolName &&
    normalizeText(location) === normalizeText(schoolName)
    ? null
    : location;
}
