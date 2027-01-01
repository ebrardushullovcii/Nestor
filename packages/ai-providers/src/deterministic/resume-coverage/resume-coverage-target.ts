import type {
  CandidateProfile,
  JobPosting,
  JobSearchPreferences,
} from "@nestor/contracts";

import type { ScoredExperience } from "./resume-coverage-timeline";

const STOP_WORDS = new Set([
  "and",
  "the",
  "for",
  "with",
  "from",
  "into",
  "role",
  "roles",
  "senior",
  "staff",
  "principal",
  "lead",
  "manager",
  "specialist",
  "remote",
  "hybrid",
  "onsite",
  "full",
  "time",
]);

const FAMILY_TERMS: Record<string, readonly string[]> = {
  software: [
    "api",
    "application",
    "automation",
    "backend",
    "cloud",
    "code",
    "coding",
    "database",
    "developer",
    "devops",
    "dotnet",
    "engineer",
    "engineering",
    "frontend",
    "front-end",
    "fullstack",
    "full-stack",
    "javascript",
    "kubernetes",
    "microservices",
    "platform",
    "programmer",
    "python",
    "react",
    "software",
    "system",
    "systems",
    "typescript",
    "web",
  ],
  data: [
    "analytics",
    "analyst",
    "bi",
    "dashboard",
    "data",
    "dbt",
    "experiment",
    "experimentation",
    "looker",
    "metrics",
    "python",
    "sql",
  ],
  design: [
    "accessibility",
    "designer",
    "design",
    "figma",
    "product",
    "prototype",
    "research",
    "ui",
    "user",
    "ux",
  ],
  product: [
    "customer",
    "growth",
    "market",
    "operations",
    "product",
    "roadmap",
    "saas",
    "stakeholder",
    "strategy",
    "workflow",
  ],
};

const BROAD_TECHNICAL_TERMS = new Set(
  Object.values(FAMILY_TERMS).flatMap((terms) => terms),
);

function tokenizeForCoverage(value: string | null | undefined): string[] {
  return (value ?? "")
    .toLowerCase()
    .replace(/\.net/g, " dotnet ")
    .replace(/c#/g, " csharp ")
    .replace(/node\.js/g, " nodejs ")
    .replace(/next\.js/g, " nextjs ")
    .replace(/[^a-z0-9+#.-]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ""))
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token));
}

function uniqueTokens(
  values: readonly (string | null | undefined)[],
): string[] {
  return [...new Set(values.flatMap((value) => tokenizeForCoverage(value)))];
}

function normalizePhrase(value: string): string {
  return tokenizeForCoverage(value).join(" ");
}

function countOverlap(
  left: readonly string[],
  right: ReadonlySet<string>,
): number {
  return left.filter((token) => right.has(token)).length;
}

export function detectTargetFamilies(tokens: ReadonlySet<string>): string[] {
  const detected = Object.entries(FAMILY_TERMS).flatMap(([family, terms]) => {
    const hits = terms.filter((term) =>
      tokens.has(normalizePhrase(term)),
    ).length;
    return hits > 0 ? [family] : [];
  });

  return detected.length > 0
    ? detected
    : ["software", "data", "design", "product"];
}

function buildExperienceText(
  experience: CandidateProfile["experiences"][number],
): string {
  return [
    experience.title,
    experience.companyName,
    experience.employmentType,
    experience.summary,
    ...experience.achievements,
    ...experience.skills,
    ...experience.domainTags,
    experience.peopleManagementScope,
    experience.ownershipScope,
  ]
    .filter(Boolean)
    .join(" ");
}

function hasSkillPhraseOverlap(input: {
  experience: CandidateProfile["experiences"][number];
  job: Pick<JobPosting, "keySkills">;
}): boolean {
  const roleText = normalizePhrase(buildExperienceText(input.experience));
  const paddedRoleText = ` ${roleText} `;
  return input.job.keySkills.some((skill) => {
    const normalizedSkill = normalizePhrase(skill);
    return (
      normalizedSkill.length > 0 &&
      paddedRoleText.includes(` ${normalizedSkill} `)
    );
  });
}

export function classifyCareerFamilyFit(input: {
  experience: CandidateProfile["experiences"][number];
  job: Pick<JobPosting, "keySkills">;
  targetTokens: ReadonlySet<string>;
  targetFamilies: readonly string[];
}): Pick<ScoredExperience, "careerFamilyFit" | "hasGroundedTechnicalEvidence"> {
  const roleTokens = uniqueTokens([buildExperienceText(input.experience)]);
  const roleTokenSet = new Set(roleTokens);
  const titleTokens = new Set(tokenizeForCoverage(input.experience.title));
  const targetOverlap = countOverlap(roleTokens, input.targetTokens);
  const hasSkillOverlap = hasSkillPhraseOverlap({
    experience: input.experience,
    job: input.job,
  });
  const familyHits = input.targetFamilies.reduce((count, family) => {
    const terms = FAMILY_TERMS[family] ?? [];
    return (
      count +
      terms.filter((term) => roleTokenSet.has(normalizePhrase(term))).length
    );
  }, 0);
  const titleFamilyHits = input.targetFamilies.reduce((count, family) => {
    const terms = FAMILY_TERMS[family] ?? [];
    return (
      count +
      terms.filter((term) => titleTokens.has(normalizePhrase(term))).length
    );
  }, 0);
  const broadTechnicalHits = roleTokens.filter((token) =>
    BROAD_TECHNICAL_TERMS.has(token),
  ).length;
  const hasGroundedTechnicalEvidence =
    broadTechnicalHits > 0 ||
    input.experience.skills.length > 0 ||
    input.experience.domainTags.length > 0 ||
    /\b(api|automation|database|software|system|web|workflow|platform|dashboard|application|cloud|deploy|test|qa|performance|accessibility|design system)\b/i.test(
      buildExperienceText(input.experience),
    );

  if (hasSkillOverlap || titleFamilyHits > 0 || targetOverlap >= 3) {
    return {
      careerFamilyFit: "strong",
      hasGroundedTechnicalEvidence,
    };
  }

  if (targetOverlap > 0 || familyHits > 0 || hasGroundedTechnicalEvidence) {
    return {
      careerFamilyFit: "weak",
      hasGroundedTechnicalEvidence,
    };
  }

  return {
    careerFamilyFit: "unrelated",
    hasGroundedTechnicalEvidence,
  };
}

export function buildTargetTokens(input: {
  profile: Pick<CandidateProfile, "targetRoles">;
  searchPreferences: Pick<JobSearchPreferences, "targetRoles" | "jobFamilies">;
  job: Pick<
    JobPosting,
    | "title"
    | "keySkills"
    | "summary"
    | "responsibilities"
    | "minimumQualifications"
    | "preferredQualifications"
  >;
}): string[] {
  return uniqueTokens([
    input.job.title,
    input.job.summary,
    ...input.job.keySkills,
    ...input.job.responsibilities,
    ...input.job.minimumQualifications,
    ...input.job.preferredQualifications,
    ...input.searchPreferences.targetRoles,
    ...input.searchPreferences.jobFamilies,
    ...input.profile.targetRoles,
  ]);
}

export function buildTargetFamilyTokens(input: {
  profile: Pick<CandidateProfile, "targetRoles">;
  searchPreferences: Pick<JobSearchPreferences, "targetRoles" | "jobFamilies">;
  job: Pick<JobPosting, "title" | "keySkills">;
}): string[] {
  return uniqueTokens([
    input.job.title,
    ...input.job.keySkills,
    ...input.searchPreferences.targetRoles,
    ...input.searchPreferences.jobFamilies,
    ...input.profile.targetRoles,
  ]);
}
