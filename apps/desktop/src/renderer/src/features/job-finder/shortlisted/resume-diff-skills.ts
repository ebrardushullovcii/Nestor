import type { ResumeDraft } from "@nestor/contracts";

import {
  TAILOR_BASE_PREFIX,
  TAILOR_REASON_PREFIX,
  type ResumeBaseProfile,
  type SkillsDiff,
} from "./resume-diff-types";
import {
  findRefSnippet,
  isLanguageSkillsSection,
  parseStoredBaseSkills,
  resolveProfileSkills,
  uniqueCaseInsensitive,
} from "./resume-diff-profile";

export function compareResumeSkills(
  draft: ResumeDraft,
  baseProfile?: ResumeBaseProfile | null,
): SkillsDiff | null {
  const skillsSections = draft.sections.filter(
    (section) =>
      (section.kind === "skills" || section.kind === "keywords") &&
      !isLanguageSkillsSection(section),
  );
  const skillsSection = skillsSections[0];
  if (skillsSection) {
    const visibleSkills = uniqueCaseInsensitive(
      skillsSections
        .filter((section) => section.included)
        .flatMap((section) =>
          section.bullets
            .filter((bullet) => bullet.included)
            .map((bullet) => bullet.text),
        ),
    );
    const storedBase = parseStoredBaseSkills(
      skillsSections
        .map((section) =>
          findRefSnippet(section.sourceRefs, `${TAILOR_BASE_PREFIX}skills`),
        )
        .find((snippet): snippet is string => Boolean(snippet)) ?? null,
    );
    const baseSkills = storedBase ?? resolveProfileSkills(baseProfile);
    const skillsReason =
      skillsSections
        .map((section) =>
          findRefSnippet(section.sourceRefs, `${TAILOR_REASON_PREFIX}skills`),
        )
        .find((snippet): snippet is string => Boolean(snippet)) ?? null;
    if (baseSkills.length > 0 || skillsReason) {
      const baseKeys = new Set(baseSkills.map((skill) => skill.toLowerCase()));
      const visibleKeys = new Set(
        visibleSkills.map((skill) => skill.toLowerCase()),
      );
      const addedSkills = visibleSkills.filter(
        (skill) => !baseKeys.has(skill.toLowerCase()),
      );
      const trimmedSkills = baseSkills.filter(
        (skill) => !visibleKeys.has(skill.toLowerCase()),
      );
      const reordered =
        addedSkills.length === 0 &&
        trimmedSkills.length === 0 &&
        baseSkills.length > 0 &&
        visibleSkills.some(
          (skill, idx) =>
            baseSkills[idx]?.toLowerCase() !== skill.toLowerCase(),
        );
      if (addedSkills.length > 0 || trimmedSkills.length > 0 || reordered) {
        return {
          sectionId: skillsSection.id,
          visibleSkills,
          addedSkills,
          trimmedSkills,
          reordered,
          reason: skillsReason,
        };
      }
    }
  }

  return null;
}
