import { uniqueStrings } from "../utils";
import { inferSkills } from "../profile-import/resume-parser-skills";

/**
 * Upper bound for achievements retained per role. Real resumes routinely list
 * eight to ten bullets on the most recent role; truncating at six silently
 * dropped evidence the tailoring step could have used.
 */
export const MAX_EXPERIENCE_ACHIEVEMENTS = 10;

export type ResumeExperienceWorkMode =
  | "remote"
  | "hybrid"
  | "onsite"
  | "flexible";

const experienceSkillEvidencePatterns: ReadonlyArray<{
  skill: string;
  pattern: RegExp;
}> = [
  {
    skill: "Performance Optimization",
    pattern:
      /\b(?:page[- ]load|load time|bundle(?:s| size)?|core web vitals|render(?:ing)? time|latency)\b/i,
  },
  {
    skill: "Accessibility",
    pattern: /\baccessib(?:le|ility)\b|\baxe\b/i,
  },
];

export function inferWorkModesFromText(
  value: string,
): ResumeExperienceWorkMode[] {
  const modes: ResumeExperienceWorkMode[] = [];

  if (/\bremote\b/i.test(value)) {
    modes.push("remote");
  }

  if (/\bhybrid\b/i.test(value)) {
    modes.push("hybrid");
  }

  if (/\b(?:on[- ]?site|in[- ]?office)\b/i.test(value)) {
    modes.push("onsite");
  }

  if (/\bflexible\b/i.test(value)) {
    modes.push("flexible");
  }

  return modes;
}

export function inferExperienceSkills(
  experienceText: string,
  resumeText: string,
): string[] {
  const directSkills = inferSkills(experienceText, []);
  const declaredResumeSkills = inferSkills(resumeText, []);
  const evidenceBackedDeclaredSkills = experienceSkillEvidencePatterns.flatMap(
    ({ skill, pattern }) =>
      declaredResumeSkills.some(
        (declaredSkill) => declaredSkill.toLowerCase() === skill.toLowerCase(),
      ) && pattern.test(experienceText)
        ? [skill]
        : [],
  );

  return uniqueStrings([...directSkills, ...evidenceBackedDeclaredSkills]);
}

export function inferExperienceEmploymentType(
  sectionHeading: string,
  title: string | null,
): string | null {
  if (
    /\bintern(?:ship)?s?\b/i.test(sectionHeading) ||
    (title && /\b(?:intern|internship|co-op)\b/i.test(title))
  ) {
    return "Internship";
  }

  return null;
}
