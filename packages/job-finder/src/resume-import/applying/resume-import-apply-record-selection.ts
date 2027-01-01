import type {
  CandidateProfile,
  ResumeImportFieldCandidate,
} from "@nestor/contracts";
import type { ResolvedResumeImportSelection } from "./resume-import-apply-input";
import { toStringArray } from "../workflow/resume-import-common";

function isProofPointValue(value: object): value is {
  title?: unknown;
  claim?: unknown;
  heroMetric?: unknown;
  supportingContext?: unknown;
  experienceId?: unknown;
  employerName?: unknown;
  roleTitle?: unknown;
  roleFamilies?: unknown;
  projectIds?: unknown;
  linkIds?: unknown;
} {
  if (value === null || Array.isArray(value)) {
    return false;
  }

  return "title" in value || "claim" in value || "heroMetric" in value;
}

export function selectRecord(
  profile: CandidateProfile,
  selection: ResolvedResumeImportSelection,
  candidate: ResumeImportFieldCandidate,
  confirmedCandidateId: string | null,
) {
  const value = candidate.value;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return;
  }

  switch (candidate.target.section) {
    case "experience":
      selection.experiences.push({
        ...value,
        ...(profile.experiences.some(
          (record) => record.id === candidate.target.recordId,
        )
          ? { id: candidate.target.recordId }
          : {}),
      } as CandidateProfile["experiences"][number]);
      break;
    case "education":
      if (candidate.target.key === "record") {
        selection.education.push(
          value as CandidateProfile["education"][number],
        );
      }
      break;
    case "certification":
      selection.certifications.push(
        value as CandidateProfile["certifications"][number],
      );
      break;
    case "link":
      selection.links.push(value as CandidateProfile["links"][number]);
      break;
    case "project":
      selection.projects.push(value as CandidateProfile["projects"][number]);
      break;
    case "language":
      selection.spokenLanguages.push(
        value as CandidateProfile["spokenLanguages"][number],
      );
      if (
        candidate.id === confirmedCandidateId &&
        typeof value.language === "string" &&
        typeof value.interviewPreference === "boolean"
      ) {
        selection.confirmedInterviewPreference = {
          language: value.language,
          value: value.interviewPreference,
        };
      }
      break;
    case "proof_point":
      selectProofPoint(value, selection);
      break;
  }
}

function selectProofPoint(
  value: object,
  selection: ResolvedResumeImportSelection,
) {
  if (!isProofPointValue(value)) {
    return;
  }

  if (
    typeof value.title === "string" &&
    value.title.trim().length > 0 &&
    typeof value.claim === "string" &&
    value.claim.trim().length > 0
  ) {
    selection.proofBank.push({
      title: value.title,
      claim: value.claim,
      heroMetric:
        typeof value.heroMetric === "string" ? value.heroMetric : null,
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
    } as CandidateProfile["proofBank"][number]);
  }
}
