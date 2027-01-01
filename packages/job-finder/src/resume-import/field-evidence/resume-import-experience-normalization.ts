import type { ResumeDocumentBundle } from "@nestor/contracts";
import {
  readAliasDateText,
  readAliasString,
} from "../saved-profile/resume-import-record-aliases";
import { splitImportedRole } from "./resume-import-source-validation";
import { toStringArray, toNarrativeStringArray } from "../workflow/resume-import-common";
import { canonicalizeRecordDateText } from "../record-identity/resume-record-identity";

export function normalizeExperience(
  value: Record<string, unknown>,
  bundle: ResumeDocumentBundle | undefined,
  readByModel: boolean,
) {
  // The model names the same facts under different keys from one run to
  // the next (company/employer, highlights/bullets, current/present).
  // Reading the aliases keeps the employer and the bullets instead of
  // silently dropping them into an empty card.
  const rawEndDate = readAliasDateText(value, [
    "endDate",
    "end",
    "to",
    "endYear",
  ]);
  const isCurrent =
    value.isCurrent === true ||
    value.current === true ||
    value.isPresent === true ||
    (rawEndDate !== null &&
      /^(?:present|current|now|ongoing)$/i.test(rawEndDate.trim()));
  const rawTitle = readAliasString(value, [
    "title",
    "role",
    "position",
    "jobTitle",
  ]);
  const savedCompany = readAliasString(value, [
    "companyName",
    "company",
    "employer",
    "organization",
    "organisation",
  ]);
  // The model splits title from employer itself (ADR 0041); the rule
  // split only stands in when no model read the resume.
  const splitRole = readByModel
    ? { title: rawTitle ?? "", companyName: null }
    : splitImportedRole(rawTitle ?? "", savedCompany, bundle);
  return {
    companyName:
      readAliasString(value, [
        "companyName",
        "company",
        "employer",
        "organization",
        "organisation",
      ]) ?? splitRole.companyName,
    companyUrl: readAliasString(value, ["companyUrl", "companyWebsite"]),
    title: splitRole.title || null,
    employmentType: readAliasString(value, ["employmentType", "type"]),
    location: readAliasString(value, ["location"]),
    workMode: toStringArray(value.workMode ?? value.workModes),
    startDate: canonicalizeRecordDateText(
      readAliasDateText(value, ["startDate", "start", "from", "startYear"]),
    ),
    endDate: isCurrent ? null : canonicalizeRecordDateText(rawEndDate),
    isCurrent,
    ...normalizeExperienceDetails(value),
  };
}

function normalizeExperienceDetails(value: Record<string, unknown>) {
  return {
    summary: readAliasString(value, ["summary", "description", "overview"]),
    achievements: toNarrativeStringArray(
      value.achievements ??
        value.highlights ??
        value.bullets ??
        value.responsibilities ??
        value.accomplishments,
    ),
    skills: toStringArray(value.skills ?? value.technologies ?? value.tools),
    domainTags: toStringArray(
      value.domainTags ?? value.domains ?? value.industries,
    ),
    peopleManagementScope:
      typeof value.peopleManagementScope === "string"
        ? value.peopleManagementScope
        : null,
    ownershipScope:
      typeof value.ownershipScope === "string" ? value.ownershipScope : null,
  };
}
