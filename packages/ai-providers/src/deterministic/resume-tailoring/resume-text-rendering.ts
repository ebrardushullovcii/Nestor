import type { CandidateProfile, JobPosting } from "@nestor/contracts";
import { filterCandidateFacingResumeKeywords } from "../resume-skill-grounding";

/**
 * Visible skill budgets. Grounding decides eligibility; these only decide
 * how many grounded skills the one-page layout shows before the rest are
 * reported as "not shown".
 */
export const VISIBLE_CORE_SKILL_LIMIT = 10;

export const VISIBLE_ADDITIONAL_SKILL_LIMIT = 14;

export function resumeSkillCandidates(input: {
  profile: CandidateProfile;
  job: JobPosting;
}): string[] {
  return [
    ...input.job.keySkills,
    ...input.profile.skills,
    ...input.profile.skillGroups.coreSkills,
  ];
}

export function buildDeterministicResumeText(
  profile: CandidateProfile,
  job: JobPosting,
  summary: string,
  experienceHighlights: readonly string[],
  coreSkills: readonly string[],
  targetedKeywords: readonly string[],
  experienceEntries: readonly {
    title: string | null;
    employer: string | null;
    location: string | null;
    dateRange: string | null;
    summary: string | null;
    bullets: readonly string[];
  }[] = [],
  projectEntries: readonly {
    name: string | null;
    role: string | null;
    summary: string | null;
    outcome: string | null;
    bullets: readonly string[];
  }[] = [],
  educationEntries: readonly {
    school: string | null;
    degree: string | null;
    fieldOfStudy: string | null;
    location: string | null;
    dateRange: string | null;
    summary: string | null;
  }[] = [],
  certificationEntries: readonly {
    name: string | null;
    issuer: string | null;
    dateRange: string | null;
  }[] = [],
  additionalSkills: readonly string[] = [],
  languages: readonly string[] = [],
  headline: string | null = profile.headline,
): string {
  const candidateFacingTargetedKeywords =
    filterCandidateFacingResumeKeywords(targetedKeywords);
  const formatHeading = (
    parts: readonly (string | null)[],
    right?: string | null,
  ) => {
    const left = parts.filter(Boolean).join(" — ");
    if (left && right) {
      return `${left} | ${right}`;
    }
    return left || right || null;
  };

  const experienceSection =
    experienceEntries.length > 0 || experienceHighlights.length > 0
      ? [
          "Experience",
          ...experienceEntries.flatMap((entry) => [
            formatHeading(
              [entry.title, entry.employer],
              formatHeading([entry.location], entry.dateRange),
            ),
            entry.summary,
            ...entry.bullets.map((line) => `- ${line}`),
            "",
          ]),
          ...experienceHighlights.map((line) => `- ${line}`),
          "",
        ]
      : [];

  return [
    profile.fullName,
    headline,
    [profile.currentLocation, profile.email, profile.phone]
      .filter(Boolean)
      .join(" | "),
    "",
    "Summary",
    summary,
    "",
    ...experienceSection,
    coreSkills.length > 0 ? `Core Skills: ${coreSkills.join(", ")}` : null,
    additionalSkills.length > 0
      ? `Additional Skills: ${additionalSkills.join(", ")}`
      : null,
    languages.length > 0 ? `Languages: ${languages.join(", ")}` : null,
    "",
    ...(projectEntries.length > 0
      ? [
          "Projects",
          ...projectEntries.flatMap((entry) => [
            formatHeading([entry.name, entry.role]),
            [entry.summary, entry.outcome].filter(Boolean).join(" "),
            ...entry.bullets.map((line) => `- ${line}`),
            "",
          ]),
        ]
      : []),
    ...(educationEntries.length > 0
      ? [
          "Education",
          ...educationEntries.flatMap((entry) => [
            formatHeading(
              [
                entry.school,
                [entry.degree, entry.fieldOfStudy].filter(Boolean).join(", "),
              ],
              formatHeading([entry.location], entry.dateRange),
            ),
            entry.summary,
            "",
          ]),
        ]
      : []),
    ...(certificationEntries.length > 0
      ? [
          "Certifications",
          ...certificationEntries.map((entry) =>
            formatHeading([entry.name, entry.issuer], entry.dateRange),
          ),
          "",
        ]
      : []),
    candidateFacingTargetedKeywords.length > 0
      ? `Keywords: ${candidateFacingTargetedKeywords.join(", ")}`
      : null,
  ]
    .filter((value): value is string =>
      Boolean(value && value.trim().length > 0),
    )
    .join("\n");
}

export function composeDeterministicFullText(input: {
  coreSkills: readonly string[];
  experienceHighlights: readonly string[];
  experienceEntries?: readonly {
    title: string | null;
    employer: string | null;
    location: string | null;
    dateRange: string | null;
    summary: string | null;
    bullets: readonly string[];
  }[];
  projectEntries?: readonly {
    name: string | null;
    role: string | null;
    summary: string | null;
    outcome: string | null;
    bullets: readonly string[];
  }[];
  educationEntries?: readonly {
    school: string | null;
    degree: string | null;
    fieldOfStudy: string | null;
    location: string | null;
    dateRange: string | null;
    summary: string | null;
  }[];
  certificationEntries?: readonly {
    name: string | null;
    issuer: string | null;
    dateRange: string | null;
  }[];
  additionalSkills?: readonly string[];
  languages?: readonly string[];
  label?: string | null;
  notes?: readonly string[];
  summary: string;
  targetedKeywords: readonly string[];
}) {
  const stringifyEntry = (parts: readonly (string | null | undefined)[]) =>
    parts.filter(Boolean).join(" | ");
  const candidateFacingTargetedKeywords = filterCandidateFacingResumeKeywords(
    input.targetedKeywords,
  );

  return [
    input.label ?? null,
    input.summary,
    ...(input.experienceEntries ?? []).flatMap((entry) => [
      stringifyEntry([
        entry.title,
        entry.employer,
        entry.location,
        entry.dateRange,
      ]),
      entry.summary,
      ...entry.bullets,
    ]),
    ...input.experienceHighlights,
    input.coreSkills.length > 0
      ? `Core skills: ${input.coreSkills.join(", ")}`
      : null,
    input.additionalSkills && input.additionalSkills.length > 0
      ? `Additional skills: ${input.additionalSkills.join(", ")}`
      : null,
    input.languages && input.languages.length > 0
      ? `Languages: ${input.languages.join(", ")}`
      : null,
    ...(input.projectEntries ?? []).flatMap((entry) => [
      stringifyEntry([entry.name, entry.role]),
      [entry.summary, entry.outcome].filter(Boolean).join(" "),
      ...entry.bullets,
    ]),
    ...(input.educationEntries ?? []).flatMap((entry) => [
      stringifyEntry([
        entry.school,
        [entry.degree, entry.fieldOfStudy].filter(Boolean).join(", "),
        entry.location,
        entry.dateRange,
      ]),
      entry.summary,
    ]),
    ...(input.certificationEntries ?? []).map((entry) =>
      stringifyEntry([entry.name, entry.issuer, entry.dateRange]),
    ),
    candidateFacingTargetedKeywords.length > 0
      ? `Targeted keywords: ${candidateFacingTargetedKeywords.join(", ")}`
      : null,
    ...(input.notes ?? []),
  ]
    .filter((entry): entry is string =>
      Boolean(entry && entry.trim().length > 0),
    )
    .join("\n\n");
}
