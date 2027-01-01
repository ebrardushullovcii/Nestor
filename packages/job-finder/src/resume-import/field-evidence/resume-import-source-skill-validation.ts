import type { ResumeDocumentBundle } from "@nestor/contracts";
import { splitImportedSkills } from "../workflow/resume-import-common";

import { normalizeText } from "../../shared/job-finder-text-and-ids";

import {
  type SourceLine,
  headingPattern,
  skillSubheadingPattern,
  separateInlineSkillCategories,
  inlineSkillCategoryPrefixPattern,
  onlyInSection,
  containsValue,
} from "./resume-import-source-lines";

export function buildSkillValidator(
  lines: SourceLine[],
  bundle?: ResumeDocumentBundle,
) {
  const sourceSkills = lines
    .filter(
      (line) =>
        /skills$/.test(line.section) &&
        !headingPattern.test(line.text) &&
        !skillSubheadingPattern.test(line.text),
    )
    .flatMap((line) => separateInlineSkillCategories(line.text).split("\n"))
    .flatMap((text) =>
      splitImportedSkills(text.replace(inlineSkillCategoryPrefixPattern, "")),
    )
    .map((entry) => entry.trim().replace(/^[-*]\s*/, ""))
    .filter(Boolean);
  const wrappedSkills = Array.from(
    (
      bundle?.fullText ??
      bundle?.blocks.map((block) => block.text).join("\n") ??
      ""
    ).matchAll(/(\p{L}+)-\s*\r?\n\s*(\p{Ll}+)/gu),
    (match) => `${match[1]}${match[2]}`.toLowerCase(),
  );
  const validSkill = (skill: string) => {
    if (headingPattern.test(skill) || /[()]/.test(skill)) return false;
    if (onlyInSection(skill, lines, /languages?$|language skills$/))
      return false;
    const normalized = normalizeText(skill);
    if (sourceSkills.some((item) => normalizeText(item) === normalized))
      return true;
    // Reject parts of a source word broken by a soft line break, without
    // treating substrings of unrelated skills as fragments.
    if (wrappedSkills.some((entry) => entry.includes(skill.toLowerCase())))
      return false;
    return !sourceSkills.some(
      (item) =>
        normalizeText(item) !== normalized &&
        item.split(/\s+/).length <= 4 &&
        !/[()\d]/.test(item) &&
        !/\b(?:and|or|with|in|using|including)\b/i.test(item) &&
        containsValue(item, skill),
    );
  };
  return validSkill;
}
