import {
  splitCertificationNameYear,
  readAliasString,
  readAliasDateText,
} from "../saved-profile/resume-import-record-aliases";
import { canonicalizeRecordDateText } from "../record-identity/resume-record-identity";
import { toStringArray } from "./resume-import-common";

export function normalizeCertification(value: Record<string, unknown>) {
  const { name, year } = splitCertificationNameYear(
    readAliasString(value, ["name", "title", "certification", "certificate"]),
  );
  return {
    name,
    issuer: readAliasString(value, [
      "issuer",
      "issuingOrganization",
      "organization",
      "authority",
      "provider",
    ]),
    issueDate:
      canonicalizeRecordDateText(
        readAliasDateText(value, [
          "issueDate",
          "issued",
          "issuedAt",
          "dateIssued",
          "date",
          "year",
        ]),
      ) ?? year,
    expiryDate: canonicalizeRecordDateText(
      readAliasDateText(value, [
        "expiryDate",
        "expires",
        "expirationDate",
        "validUntil",
      ]),
    ),
    credentialUrl: readAliasString(value, ["credentialUrl", "url", "link"]),
  };
}

export function normalizeLink(value: Record<string, unknown>) {
  return {
    label: typeof value.label === "string" ? value.label : null,
    url: typeof value.url === "string" ? value.url : null,
    kind: typeof value.kind === "string" ? value.kind : null,
  };
}

export function normalizeProject(value: Record<string, unknown>) {
  return {
    name: readAliasString(value, ["name", "title"]),
    projectType: readAliasString(value, ["projectType", "type", "context"]),
    summary: readAliasString(value, ["summary", "description"]),
    role: readAliasString(value, ["role", "contribution"]),
    skills: toStringArray(value.skills ?? value.technologies ?? value.tools),
    outcome: readAliasString(value, ["outcome", "impact", "results"]),
    projectUrl: typeof value.projectUrl === "string" ? value.projectUrl : null,
    repositoryUrl:
      typeof value.repositoryUrl === "string" ? value.repositoryUrl : null,
    caseStudyUrl:
      typeof value.caseStudyUrl === "string" ? value.caseStudyUrl : null,
  };
}

export function normalizeLanguage(value: Record<string, unknown>) {
  return {
    language: readAliasString(value, ["language", "languageName", "name"]),
    proficiency: readAliasString(value, ["proficiency", "level", "fluency"]),
    ...(typeof value.interviewPreference === "boolean"
      ? { interviewPreference: value.interviewPreference }
      : {}),
    notes: typeof value.notes === "string" ? value.notes : null,
  };
}

export function normalizeProofPoint(value: Record<string, unknown>) {
  return {
    title: typeof value.title === "string" ? value.title : null,
    claim: typeof value.claim === "string" ? value.claim : null,
    heroMetric: typeof value.heroMetric === "string" ? value.heroMetric : null,
    supportingContext:
      typeof value.supportingContext === "string"
        ? value.supportingContext
        : null,
    experienceId:
      typeof value.experienceId === "string" ? value.experienceId : null,
    employerName:
      typeof value.employerName === "string" ? value.employerName : null,
    roleTitle: typeof value.roleTitle === "string" ? value.roleTitle : null,
    roleFamilies: toStringArray(value.roleFamilies),
    projectIds: toStringArray(value.projectIds),
    linkIds: toStringArray(value.linkIds),
  };
}
