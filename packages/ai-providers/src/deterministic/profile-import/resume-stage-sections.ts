import type {
  ResumeProfileExtraction,
  ExtractResumeImportStageTransportInput,
} from "../../shared";
import type {
  ResumeDocumentBundle,
  ResumeImportFieldCandidateDraft,
} from "@nestor/contracts";
import { buildYearsExperienceEvidenceCandidates } from "./resume-stage-evidence";
import {
  toResumeText,
  toExperienceOnlyBundle,
} from "./resume-stage-candidates";

export type AddResumeCandidate = (
  target: ResumeImportFieldCandidateDraft["target"],
  label: string,
  value: unknown,
  confidence: number,
  evidenceCandidates: readonly string[],
  options?: {
    evidenceBundle?: ResumeDocumentBundle;
    collectAllEvidence?: boolean;
    normalizedValue?: unknown;
    notes?: readonly string[];
  },
) => void;

export function addResumeIdentityCandidates(
  input: ExtractResumeImportStageTransportInput,
  existingProfileValues: Record<string, unknown>,
  extraction: ResumeProfileExtraction,
  add: AddResumeCandidate,
) {
  const yearsExperience = extraction.yearsExperience;
  const experienceEvidenceBundle = toExperienceOnlyBundle(input.documentBundle);

  add(
    { section: "identity", key: "fullName", recordId: null },
    "Full name",
    extraction.fullName,
    0.96,
    [extraction.fullName ?? ""],
  );
  add(
    { section: "identity", key: "firstName", recordId: null },
    "First name",
    extraction.firstName,
    0.92,
    [extraction.firstName ?? "", extraction.fullName ?? ""],
  );
  add(
    { section: "identity", key: "middleName", recordId: null },
    "Middle name",
    extraction.middleName,
    0.85,
    [extraction.middleName ?? "", extraction.fullName ?? ""],
  );
  add(
    { section: "identity", key: "lastName", recordId: null },
    "Last name",
    extraction.lastName,
    0.92,
    [extraction.lastName ?? "", extraction.fullName ?? ""],
  );
  add(
    { section: "identity", key: "headline", recordId: null },
    "Headline",
    extraction.headline,
    0.84,
    [extraction.headline ?? ""],
  );
  add(
    { section: "identity", key: "summary", recordId: null },
    "Summary",
    extraction.summary,
    0.8,
    [extraction.summary ?? ""],
  );
  add(
    { section: "location", key: "currentLocation", recordId: null },
    "Current location",
    extraction.currentLocation,
    0.9,
    [extraction.currentLocation ?? ""],
  );
  add(
    { section: "location", key: "timeZone", recordId: null },
    "Time zone",
    extraction.timeZone,
    extraction.currentLocation ? 0.84 : 0.62,
    [extraction.currentLocation ?? ""],
  );
  const existingYearsExperience =
    typeof existingProfileValues.yearsExperience === "number"
      ? existingProfileValues.yearsExperience
      : null;
  if (
    yearsExperience !== null &&
    yearsExperience !== undefined &&
    existingYearsExperience !== yearsExperience
  ) {
    const yearsExperienceEvidence = buildYearsExperienceEvidenceCandidates(
      yearsExperience,
      toResumeText(input.documentBundle),
    );
    add(
      { section: "identity", key: "yearsExperience", recordId: null },
      "Years of experience",
      yearsExperience,
      yearsExperienceEvidence.evidenceCandidates.length > 0 ? 0.82 : 0.7,
      yearsExperienceEvidence.evidenceCandidates,
      {
        evidenceBundle:
          yearsExperienceEvidence.evidenceBundleScope === "experience"
            ? experienceEvidenceBundle
            : input.documentBundle,
      },
    );
  }
  add(
    { section: "contact", key: "email", recordId: null },
    "Email",
    extraction.email,
    0.98,
    [extraction.email ?? ""],
  );
  add(
    { section: "contact", key: "phone", recordId: null },
    "Phone",
    extraction.phone,
    0.94,
    [extraction.phone ?? ""],
  );
  add(
    { section: "contact", key: "portfolioUrl", recordId: null },
    "Portfolio URL",
    extraction.portfolioUrl,
    0.9,
    [extraction.portfolioUrl ?? ""],
  );
  add(
    { section: "contact", key: "linkedinUrl", recordId: null },
    "LinkedIn URL",
    extraction.linkedinUrl,
    0.96,
    [extraction.linkedinUrl ?? ""],
  );
  add(
    { section: "contact", key: "githubUrl", recordId: null },
    "GitHub URL",
    extraction.githubUrl,
    0.96,
    [extraction.githubUrl ?? ""],
  );
  add(
    { section: "contact", key: "personalWebsiteUrl", recordId: null },
    "Personal website",
    extraction.personalWebsiteUrl,
    0.88,
    [extraction.personalWebsiteUrl ?? ""],
  );
  add(
    { section: "search_preferences", key: "targetRoles", recordId: null },
    "Target roles",
    extraction.targetRoles,
    0.72,
    extraction.targetRoles,
  );
  add(
    { section: "search_preferences", key: "locations", recordId: null },
    "Preferred locations",
    extraction.preferredLocations,
    0.72,
    extraction.preferredLocations,
  );
  add(
    { section: "search_preferences", key: "salaryCurrency", recordId: null },
    "Salary currency",
    extraction.salaryCurrency,
    0.6,
    [extraction.currentLocation ?? ""],
  );
}

export function addResumeBackgroundCandidates(
  extraction: ResumeProfileExtraction,
  add: AddResumeCandidate,
) {
  add(
    { section: "skill", key: "skills", recordId: null },
    "Skills",
    extraction.skills,
    0.78,
    extraction.skills,
  );
  add(
    { section: "skill", key: "skillGroups.coreSkills", recordId: null },
    "Core skills",
    extraction.skillGroups.coreSkills,
    0.78,
    extraction.skillGroups.coreSkills,
  );
  add(
    { section: "skill", key: "skillGroups.tools", recordId: null },
    "Tools",
    extraction.skillGroups.tools,
    0.76,
    extraction.skillGroups.tools,
  );
  add(
    {
      section: "skill",
      key: "skillGroups.languagesAndFrameworks",
      recordId: null,
    },
    "Languages and frameworks",
    extraction.skillGroups.languagesAndFrameworks,
    0.76,
    extraction.skillGroups.languagesAndFrameworks,
  );
  add(
    { section: "skill", key: "skillGroups.softSkills", recordId: null },
    "Soft skills",
    extraction.skillGroups.softSkills,
    0.74,
    extraction.skillGroups.softSkills,
  );
  add(
    {
      section: "skill",
      key: "skillGroups.highlightedSkills",
      recordId: null,
    },
    "Highlighted skills",
    extraction.skillGroups.highlightedSkills,
    0.74,
    extraction.skillGroups.highlightedSkills,
  );

  extraction.education.forEach((entry, index) => {
    add(
      {
        section: "education",
        key: "record",
        recordId: `education_${index + 1}`,
      },
      entry.schoolName ?? `Education ${index + 1}`,
      entry,
      entry.schoolName ? 0.8 : 0.56,
      [entry.schoolName ?? "", entry.degree ?? "", entry.fieldOfStudy ?? ""],
      { collectAllEvidence: true },
    );
  });
  extraction.certifications.forEach((entry, index) => {
    add(
      {
        section: "certification",
        key: "record",
        recordId: `certification_${index + 1}`,
      },
      entry.name ?? `Certification ${index + 1}`,
      entry,
      entry.name ? 0.76 : 0.54,
      [entry.name ?? "", entry.issuer ?? ""],
    );
  });
  extraction.links.forEach((entry, index) => {
    add(
      { section: "link", key: "record", recordId: `link_${index + 1}` },
      entry.label ?? entry.url ?? `Link ${index + 1}`,
      entry,
      entry.url ? 0.94 : 0.5,
      [entry.url ?? "", entry.label ?? ""],
    );
  });
  extraction.projects.forEach((entry, index) => {
    add(
      { section: "project", key: "record", recordId: `project_${index + 1}` },
      entry.name ?? `Project ${index + 1}`,
      entry,
      entry.name ? 0.7 : 0.5,
      [entry.name ?? "", entry.summary ?? "", ...(entry.skills ?? [])],
    );
  });
  extraction.spokenLanguages.forEach((entry, index) => {
    add(
      {
        section: "language",
        key: "record",
        recordId: `language_${index + 1}`,
      },
      entry.language ?? `Language ${index + 1}`,
      entry,
      entry.language ? 0.86 : 0.5,
      [entry.language ?? "", entry.proficiency ?? ""],
    );
  });
}
