import { looksLikeSpokenLanguageSkillEntry } from "../resume-tailoring/resume-skill-grounding";
import {
  knownSkillPhrases,
  knownSoftSkillPhrases,
  skillCategoryHeadingPattern,
  skillSectionAliases,
} from "../constants";
import {
  cleanLine,
  findSectionBodyLinesByAliases,
  isResumeSectionHeading,
  normalizeResumeSectionHeading,
  splitLines,
  uniqueStrings,
} from "../utils";

type SkillGroupKey =
  | "coreSkills"
  | "tools"
  | "languagesAndFrameworks"
  | "softSkills"
  | "highlightedSkills";

function allowLanguagesSkillSubheading(
  line: string,
  upcomingLines: readonly string[],
): boolean {
  if (normalizeResumeSectionHeading(line) !== "LANGUAGES") {
    return false;
  }

  const firstContentLine = upcomingLines.find(
    (entry) => entry.trim().length > 0,
  );
  if (!firstContentLine) {
    return false;
  }

  const firstParts = firstContentLine
    .split(/[,;|]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (
    firstParts.length > 0 &&
    firstParts.every((entry) => looksLikeSpokenLanguageSkillEntry(entry))
  ) {
    return false;
  }

  for (const upcoming of upcomingLines) {
    if (skillCategoryHeadingPattern.test(cleanLine(upcoming))) {
      return true;
    }
    if (isResumeSectionHeading(upcoming)) {
      break;
    }
  }

  return firstParts.some(
    (entry) =>
      !looksLikeSpokenLanguageSkillEntry(entry) &&
      (/^(?:go|c|c\+\+|c#|r|sql|html|css|php|ruby|rust|java|kotlin|swift|scala|bash|shell|perl|lua|dart|elixir|zig)$/i.test(
        entry,
      ) ||
        knownSkillPhrases.some(
          (skill) => skill.toLowerCase() === entry.toLowerCase(),
        )),
  );
}

function classifySkillCategoryLabel(label: string): SkillGroupKey | null {
  const normalized = cleanLine(label).toLowerCase();
  if (
    /^(?:frameworks(?:\s*(?:&|and)\s*libraries)?|programming\s+languages|languages(?:\s*(?:&|and)\s*frameworks)?)$/i.test(
      normalized,
    )
  ) {
    return "languagesAndFrameworks";
  }

  if (
    /^(?:databases|tools(?:\s*(?:&|and)\s*(?:cloud|platforms?|devops|infrastructure))?|cloud(?:\s*(?:&|and)\s*(?:devops|infrastructure|tools))?|security(?:\s*(?:&|and)\s*authentication)?)$/i.test(
      normalized,
    )
  ) {
    return "tools";
  }

  if (/^soft\s+skills$/i.test(normalized)) {
    return "softSkills";
  }

  if (/^highlighted\s+skills$/i.test(normalized)) {
    return "highlightedSkills";
  }

  if (/^(?:core(?:\s+skills)?|technical\s+skills)$/i.test(normalized)) {
    return "coreSkills";
  }

  return null;
}

function parseInlineSkillCategory(
  line: string,
): { group: SkillGroupKey; remainder: string } | null {
  const cleaned = cleanLine(line);
  const inlineMatch = cleaned.match(/^([^:]{2,48})\s*:\s*(.*)$/);
  if (!inlineMatch) {
    return null;
  }

  const group = classifySkillCategoryLabel(inlineMatch[1] ?? "");
  if (!group) {
    return null;
  }

  return {
    group,
    remainder: cleanLine(inlineMatch[2] ?? ""),
  };
}

function inferKnownPhrases(text: string, phrases: readonly string[]): string[] {
  return uniqueStrings(
    phrases.filter((phrase) => containsPhrase(text, phrase)),
  );
}

function containsPhrase(text: string, phrase: string): boolean {
  const escapedPhrase = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `(?:^|[^A-Za-z0-9])${escapedPhrase}(?=$|[^A-Za-z0-9])`,
    "i",
  ).test(text);
}

export function inferSkills(
  resumeText: string,
  fallbackSkills: readonly string[],
): string[] {
  const sectionLines = findSectionBodyLinesByAliases(
    splitLines(repairWrappedSkills(resumeText)),
    skillSectionAliases,
    { allowSubheading: allowLanguagesSkillSubheading },
  );
  const sectionSkills = uniqueStrings(
    sectionLines
      .filter((line) => !skillCategoryHeadingPattern.test(line))
      .flatMap(splitSkillLine),
  );

  if (sectionSkills.length > 0) {
    return sectionSkills;
  }

  const extractedSkills = knownSkillPhrases.filter((skill) =>
    containsPhrase(resumeText, skill),
  );
  const nonNestedExtracted = extractedSkills.filter(
    (skill) =>
      !extractedSkills.some(
        (other) =>
          other !== skill && other.toLowerCase().includes(skill.toLowerCase()),
      ),
  );
  return nonNestedExtracted.length > 0
    ? uniqueStrings(nonNestedExtracted)
    : uniqueStrings(fallbackSkills);
}

function stripInlineSkillCategory(line: string): string {
  const parsed = parseInlineSkillCategory(line);
  return parsed ? parsed.remainder : line;
}

function repairWrappedSkills(text: string): string {
  return text.replace(
    /([\p{L}]+)\r?\n(?=([\p{L}]+)\b)/gu,
    (match, left: string, right: string) =>
      knownSkillPhrases.some(
        (skill) => skill.toLowerCase() === `${left}${right}`.toLowerCase(),
      )
        ? left
        : match,
  );
}

// PDF columns can flatten to single spaces. Split adjacent entries only when
// doing so accounts for the entire text, including any multi-word skill.
const skillPhrases = [...knownSoftSkillPhrases, ...knownSkillPhrases].sort(
  (left, right) => right.length - left.length,
);

function splitFlattenedSkills(entry: string): string[] | null {
  if (!entry.includes(" ")) return null;
  const parts: string[] = [];
  let remaining = entry.toLowerCase();
  while (remaining) {
    const match = skillPhrases.find(
      (skill) =>
        remaining === skill.toLowerCase() ||
        remaining.startsWith(skill.toLowerCase() + " "),
    );
    if (!match) return null;
    parts.push(match);
    remaining = remaining.slice(match.length).trimStart();
  }
  return parts.length > 1 ? parts : null;
}

function splitSkillLine(line: string): string[] {
  line = stripInlineSkillCategory(line);
  // Remove complete spoken-language entries before parentheses are expanded;
  // otherwise "English (fluent)" becomes two unrelated skills.
  line = line
    .split(/[,;|](?![^()]*\))/)
    .filter((entry) => !looksLikeSpokenLanguageSkillEntry(entry.trim()))
    .join(", ");
  line = line.replace(/([^(),;|]+)\(([^()]*)\)/g, "$1, $2");
  const rawEntries = line
    .split(/[,;]|\||[\u2022\u25cf\u25aa\u25e6\u2023]| {2,}/)
    .map(cleanLine)
    .filter((entry) => entry.length >= 2)
    .filter((entry) => !looksLikeSpokenLanguageSkillEntry(entry));

  return uniqueStrings(
    rawEntries.flatMap((entry) => {
      const flattened = splitFlattenedSkills(entry);
      if (flattened) return flattened;
      const isListItem =
        entry.split(/\s+/).length <= 4 &&
        !/\b(?:and|or|with|in|using|including)\b/i.test(entry) &&
        !/^(?:proficient in|experience with|familiar with)\b/i.test(entry);
      if (isListItem) return [entry];
      const matches = inferKnownPhrases(entry, knownSkillPhrases).sort(
        (left, right) =>
          entry.toLowerCase().indexOf(left.toLowerCase()) -
          entry.toLowerCase().indexOf(right.toLowerCase()),
      );
      const known = matches.filter(
        (skill) =>
          !matches.some(
            (other) =>
              other !== skill &&
              other.toLowerCase().includes(skill.toLowerCase()),
          ),
      );
      // "Health and Safety" names one skill; with no known skill inside,
      // a short entry stays whole instead of disappearing.
      if (known.length === 0 && entry.split(/\s+/).length <= 6) {
        return [entry];
      }
      return known;
    }),
  );
}

export function inferSkillGroups(
  resumeText: string,
  fallbackSkills: readonly string[],
) {
  const sectionLines = findSectionBodyLinesByAliases(
    splitLines(repairWrappedSkills(resumeText)),
    skillSectionAliases,
    { allowSubheading: allowLanguagesSkillSubheading },
  );
  const groups = {
    coreSkills: [] as string[],
    tools: [] as string[],
    languagesAndFrameworks: [] as string[],
    softSkills: [] as string[],
    highlightedSkills: [] as string[],
  };
  let activeGroup: keyof typeof groups = "coreSkills";

  for (const line of sectionLines) {
    const inlineCategory = parseInlineSkillCategory(line);
    if (inlineCategory) {
      activeGroup = inlineCategory.group;
      if (inlineCategory.remainder) {
        groups[inlineCategory.group].push(
          ...splitSkillLine(inlineCategory.remainder),
        );
      }
      continue;
    }

    const standaloneGroup = classifySkillCategoryLabel(line);
    if (standaloneGroup) {
      activeGroup = standaloneGroup;
      continue;
    }

    if (skillCategoryHeadingPattern.test(line)) {
      continue;
    }

    if (activeGroup === "softSkills") {
      const parsedSoftSkills = splitSkillLine(line);
      groups.softSkills.push(
        ...(parsedSoftSkills.length > 0
          ? parsedSoftSkills
          : inferKnownPhrases(line, knownSoftSkillPhrases)),
      );
      continue;
    }

    groups[activeGroup].push(...splitSkillLine(line));
  }

  const allSkills = inferSkills(resumeText, fallbackSkills);
  const softSkillKeys = new Set(
    groups.softSkills.map((skill) => skill.toLowerCase()),
  );
  const fallbackCoreSkills = allSkills.filter(
    (skill) => !softSkillKeys.has(skill.toLowerCase()),
  );

  return {
    coreSkills: uniqueStrings(
      groups.coreSkills.length > 0
        ? groups.coreSkills
        : (fallbackCoreSkills.length > 0
            ? fallbackCoreSkills
            : allSkills
          ).slice(0, 8),
    ),
    tools: uniqueStrings(groups.tools),
    languagesAndFrameworks: uniqueStrings(groups.languagesAndFrameworks),
    softSkills: uniqueStrings(groups.softSkills),
    highlightedSkills: uniqueStrings([
      ...groups.highlightedSkills,
      ...groups.coreSkills.slice(0, 4),
      ...groups.languagesAndFrameworks.slice(0, 4),
      ...allSkills.slice(0, 4),
    ]).slice(0, 8),
  };
}
