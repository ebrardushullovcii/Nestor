import { isLanguageSkillsSection } from "../review/resume-review-fields";
import type { ResumeDraft } from "@nestor/contracts";
import { useState } from "react";
import { findSkillMentions } from "./resume-skill-removal";
import { removeSkillFromDraft } from "./resume-diff-edits";

export function useDiffSkillRemoval({
  draft,
  disabled,
  onChange,
}: {
  draft: ResumeDraft;
  disabled: boolean;
  onChange: (draft: ResumeDraft) => void;
}) {
  const [removal, setRemoval] = useState<{
    draft: ResumeDraft;
    skill: string;
    sectionId: string;
    matches: ReturnType<typeof findSkillMentions>;
  } | null>(null);
  const removalProps = (skill: string) => {
    const locked = draft.sections.some(
      (section) =>
        section.included &&
        (section.kind === "skills" || section.kind === "keywords") &&
        !isLanguageSkillsSection(section) &&
        section.bullets.some(
          (bullet) =>
            bullet.included &&
            (bullet.locked || section.locked) &&
            bullet.text.trim().toLowerCase() === skill.trim().toLowerCase(),
        ),
    );
    return {
      disabled: disabled || locked,
      title: locked
        ? "Unlock this skill in Edit to remove it"
        : "Remove skill and review mentions",
    };
  };
  const removeSkill = (sectionId: string, skill: string) => {
    const matches = findSkillMentions(draft, skill);
    if (matches.length) setRemoval({ draft, skill, sectionId, matches });
    else onChange(removeSkillFromDraft(draft, sectionId, skill));
  };

  return { removal, setRemoval, removalProps, removeSkill };
}
