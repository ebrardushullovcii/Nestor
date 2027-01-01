import type { ResumeDocumentBundle } from "@nestor/contracts";
import { stripImportFormatting } from "../workflow/resume-import-common";

import { normalizeText } from "../../shared/job-finder-text-and-ids";
import {
  importedRoleWordPattern as roleWordPattern,
  splitRoleTitleAndEmployer,
} from "../record-identity/resume-role-title";

export const headingPattern =
  /^(?:(?:work|professional|relevant|employment|career|selected|additional)(?: work)? (?:experience|history|background)|(?:internships?|intern) experience|internships?|experience|employment|work history|employment history|career history|professional background|education(?:\s*(?:,|&|and)?\s*(?:training|certifications?|certificates?))?|academic background|training(?: (?:and|&) education)?|(?:technical|core|key|additional) skills|skills|projects?|project experience|certifications?|certificates?|languages?|language skills|(?:career )?objective|target roles|(?:work|employment) preferences|(?:extracurricular )?activities|extracurricular|volunteer(?:ing| experience)?|summary|profile|about me|references|disclaimer)\s*[:–—-]?$/i;

export const experienceSectionNamePattern =
  /(?:experience|employment|history|background|internships?)$/;

export const inlineSkillCategoryPrefixPattern =
  /^(?:core(?:\s+skills)?|technical\s+skills|programming\s+languages|languages(?:\s*(?:&|and)\s*frameworks)?|frameworks(?:\s*(?:&|and)\s*libraries)?|databases|tools(?:\s*(?:&|and)\s*(?:cloud|platforms?|devops|infrastructure))?|cloud(?:\s*(?:&|and)\s*(?:devops|infrastructure|tools))?|security(?:\s*(?:&|and)\s*authentication)?|soft\s+skills|highlighted\s+skills)\s*:\s*/i;

export const activityPattern =
  /^(?:(?:extracurricular )?activities|extracurricular|volunteer(?:ing| experience)?)\s*[:–—-]?$/i;

// The offline reader expects one category per line. Keep the original
// block IDs and the stored document intact when a PDF put them side by side.
export function separateInlineSkillCategories(text: string): string {
  return text.replace(/[ \t]*\|[ \t]*/g, (separator, index: number) =>
    inlineSkillCategoryPrefixPattern.test(text.slice(index + separator.length))
      ? "\n"
      : separator,
  );
}

export function splitImportedRole(
  value: string,
  companyName: string | null = null,
  bundle?: ResumeDocumentBundle,
): { title: string; companyName: string | null } {
  const lines = sourceLines(bundle);
  const sourceCompanyLine = lines.find((line, index) => {
    if (!containsValue(line.text, value)) return false;
    const next = lines[index + 1]?.text ?? "";
    return (
      Boolean(next) &&
      !headingPattern.test(next) &&
      !/^(?:[-*•]|<.*DATE)|\b(?:19|20)\d{2}\b/i.test(next) &&
      !roleWordPattern.test(next)
    );
  });
  const sourceCompany = sourceCompanyLine
    ? (lines[lines.indexOf(sourceCompanyLine) + 1]?.text ?? null)
    : null;
  const split = splitRoleTitleAndEmployer(
    value,
    Boolean(companyName || sourceCompany),
  );
  return {
    ...split,
    companyName: split.companyName || companyName || sourceCompany,
  };
}

export function isImportedLocationLine(value: string): boolean {
  return (
    !roleWordPattern.test(value) &&
    /^(?:remote|hybrid|on-?site|[\p{L}][\p{L}\s.'’-]+(?:,\s*[\p{L}][\p{L}\s.'’-]+){1,2})$/iu.test(
      value.trim(),
    )
  );
}

export type SourceLine = {
  text: string;
  section: string;
  blockId: string;
  chrome: boolean;
};

export function sourceLines(bundle?: ResumeDocumentBundle): SourceLine[] {
  if (!bundle) return [];
  const blocks = [...bundle.blocks].sort(
    (a, b) => a.readingOrder - b.readingOrder,
  );
  const pageEdges = new Map<string, Set<number>>();
  for (const page of new Set(blocks.map((block) => block.pageNumber))) {
    const pageLines = blocks
      .filter((block) => block.pageNumber === page)
      .flatMap((block) => block.text.split(/\r?\n/))
      .filter((line) => line.trim());
    for (const line of [...pageLines.slice(0, 2), ...pageLines.slice(-2)]) {
      const key = normalizeText(line.replace(/\b\d+\b/g, "#"));
      const pages = pageEdges.get(key) ?? new Set<number>();
      pages.add(page);
      pageEdges.set(key, pages);
    }
  }
  for (let index = 0; index < blocks.length - 1; index += 1) {
    const block = blocks[index];
    const next = blocks[index + 1];
    if (
      block &&
      next &&
      /\p{L}-\s*$/u.test(block.text) &&
      /^\s*\p{Ll}/u.test(next.text)
    ) {
      blocks[index] = {
        ...block,
        text: block.text.replace(/-\s*$/, "") + next.text.trimStart(),
      };
      blocks[index + 1] = { ...next, text: "" };
    }
  }
  const rawLines = blocks.flatMap((block) =>
    block.text
      .replace(/(\p{L})-\s*\r?\n\s*(?=\p{Ll})/gu, "$1")
      .split(/\r?\n/)
      .map((raw) => ({
        text: stripImportFormatting(raw),
        blockId: block.id,
      }))
      .filter((entry) => entry.text),
  );
  let section = "header";
  return rawLines.map((entry, index) => {
    const { text, blockId } = entry;
    const isLanguagesSubheadingInsideSkills =
      /skills$/.test(section) &&
      /^languages?\s*[:–—-]?$/i.test(text) &&
      (() => {
        const nextLine = rawLines[index + 1]?.text ?? "";
        const looksSpoken =
          /\((?:native|mother tongue|fluent|bilingual|conversational|[ABC][12])\)|\b(?:native|mother tongue|fluent|bilingual|conversational|cefr|[ABC][12])\b/i.test(
            nextLine,
          );
        if (looksSpoken) return false;
        for (let cursor = index + 1; cursor < rawLines.length; cursor += 1) {
          const upcoming = rawLines[cursor]?.text ?? "";
          if (skillSubheadingPattern.test(upcoming)) return true;
          if (headingPattern.test(upcoming)) break;
        }
        return !looksSpoken && /,/.test(nextLine);
      })();
    if (headingPattern.test(text) && !isLanguagesSubheadingInsideSkills)
      section = text
        .toLowerCase()
        .replace(/[:–—-]+$/, "")
        .trim();
    const key = normalizeText(text.replace(/\b\d+\b/g, "#"));
    const chrome =
      !headingPattern.test(text) &&
      ((pageEdges.get(key)?.size ?? 0) > 1 ||
        /^(?:page\s+\d+(?:\s+of\s+\d+)?|disclaimer\s*:|©|copyright\b)/i.test(
          text,
        ));
    return { text, section, blockId, chrome };
  });
}

export function containsValue(line: string, value: string): boolean {
  const normalized = normalizeText(value);
  return (
    normalized.length > 0 &&
    ` ${normalizeText(line)} `.includes(` ${normalized} `)
  );
}

export function onlyInActivities(value: string, lines: SourceLine[]): boolean {
  const matches = lines.filter((line) => containsValue(line.text, value));
  return (
    matches.length > 0 &&
    matches.every((line) => activityPattern.test(line.section))
  );
}

export function onlyInSection(
  value: string,
  lines: SourceLine[],
  section: RegExp,
): boolean {
  const matches = lines.filter((line) => containsValue(line.text, value));
  return (
    matches.length > 0 && matches.every((line) => section.test(line.section))
  );
}

export const skillSubheadingPattern =
  /^(?:core(?:\s+skills)?|technical\s+skills|programming\s+languages|languages(?:\s*(?:&|and)\s*frameworks)?|frameworks(?:\s*(?:&|and)\s*libraries)?|databases|tools(?:\s*(?:&|and)\s*(?:cloud|platforms?|devops|infrastructure))?|cloud(?:\s*(?:&|and)\s*(?:devops|infrastructure|tools))?|security(?:\s*(?:&|and)\s*authentication)?|soft\s+skills|highlighted\s+skills)$/i;
