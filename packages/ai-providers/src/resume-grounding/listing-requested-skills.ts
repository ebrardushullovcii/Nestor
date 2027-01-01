import { buildResumeSkillContextFilter } from "./resume-skill-context";
import { canonicalSkillPhrase } from "../deterministic/resume-tailoring/resume-skill-grounding";
import {
  LISTING_SKILL_HR_ACRONYMS,
  LISTING_SKILL_FLUFF_TOKENS,
  isRejectedListingSkillToken,
  listingSkillTokenKey,
  stripListingSkillFluffAffixes,
} from "./listing-skill-vocabulary";

const MAX_LISTING_REQUESTED_SKILLS = 16;

/**
 * Listing fields the aggressive skills injector may harvest. Structured
 * `keySkills` come first; qualification and skill-prompt prose fill gaps when
 * extraction left those fields as sentences instead of a skill list.
 */
interface ListingRequestedSkillJob {
  location?: string | null;
  keySkills?: readonly string[] | null;
  keywordSignals?: readonly { kind: string; label: string }[] | null;
  minimumQualifications?: readonly string[] | null;
  preferredQualifications?: readonly string[] | null;
  responsibilities?: readonly string[] | null;
  description?: string | null;
  summary?: string | null;
  /** The job title and employer name are names, not skills the job asks for. */
  title?: string | null;
  company?: string | null;
}

function listingTextMentions(text: string, phrase: string): boolean {
  const escaped = phrase.trim().replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return (
    escaped.length > 0 &&
    new RegExp(`(^|[^A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "iu").test(text)
  );
}

function stripListingNames(text: string, names: readonly string[]): string {
  return names.reduce((current, name) => current.split(name).join(" "), text);
}

const LISTING_SKILL_PROMPT_PATTERN =
  /\b(?:experience (?:with|in|using)|proficien(?:t|cy) (?:in|with)|familiar(?:ity)? with|knowledge of|skilled (?:in|with)|expertise (?:in|with)|hands-?on (?:with|in)|work(?:s|ed|ing)? (?:with|knowledge of)|written (?:in|with)|pipelines? (?:in|with|using)|must (?:have|know)|(?:required|preferred)\s*:?|(?:including|such as)|(?:tech(?:nology)? stack|stack)\s*:?)\s+([^.;:\n]+)/giu;

const LISTING_SKILL_TITLE_CASE_PATTERN =
  /\b(?:C(?:\+\+|#)|F#|\.[A-Za-z][A-Za-z0-9+#.]{1,}|[A-Z][A-Za-z0-9+#.]*(?:[+\-/.][A-Za-z0-9+#.]+)*)(?:\b(?![+#])|(?<=[+#]))/g;

const LISTING_SKILL_SHORT_TECH = new Set(["go", "qt", "c#", "f#", "c++"]);

function uniqueListingSkillNames(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) {
      continue;
    }
    const key = canonicalSkillPhrase(trimmed) || trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(trimmed);
  }
  return unique;
}

function splitListingSkillList(tail: string): string[] {
  return tail
    .split(/\s*(?:,|;|\band\b|\bor\b)\s*/iu)
    .map((part) =>
      part
        .replace(/^(?:and|or|plus)\s+/iu, "")
        .replace(/^[:\-–—]\s*/u, "")
        .replace(/[.)]+$/u, "")
        .replace(/\s+/gu, " ")
        .trim(),
    )
    .filter((part) => part.length >= 2 && part.length <= 48);
}

function isInjectableListingSkillName(phrase: string): boolean {
  const trimmed = phrase.trim();
  return (
    looksLikeListingTechnology(trimmed, { fromPrompt: false }) ||
    looksLikeCompoundListingProductName(trimmed)
  );
}

function looksLikeCompoundListingProductName(phrase: string): boolean {
  const trimmed = phrase
    .replace(/^[^A-Za-z0-9+#.]+|[^A-Za-z0-9+#.]+$/gu, "")
    .trim();
  if (trimmed.length < 4 || trimmed.length > 48) {
    return false;
  }
  const tokens = trimmed.split(/[\s,]+/u).filter(Boolean);
  if (tokens.length < 2 || tokens.length > 4) {
    return false;
  }
  const content = tokens.filter((token) => {
    const key = listingSkillTokenKey(token);
    return key.length >= 2 && !LISTING_SKILL_FLUFF_TOKENS.has(key);
  });
  if (content.length < 2) {
    return false;
  }
  return content.every((token) => {
    if (LISTING_SKILL_SHORT_TECH.has(listingSkillTokenKey(token))) {
      return true;
    }
    return /^(?:[A-Z]{2,6}|[A-Z][A-Za-z0-9+#.]*)$/u.test(token);
  });
}

function looksLikeListingTechnology(
  phrase: string,
  options: { fromPrompt: boolean },
): boolean {
  const trimmed = phrase
    .replace(/^[^A-Za-z0-9+#.]+|[^A-Za-z0-9+#.]+$/gu, "")
    .trim();
  if (trimmed.length < 2 || trimmed.length > 48) {
    return false;
  }
  if (/\d/u.test(trimmed) && /\byears?\b/iu.test(trimmed)) {
    return false;
  }

  if (
    !/\s/u.test(trimmed) &&
    trimmed.includes("-") &&
    !/[+#./]/u.test(trimmed)
  ) {
    const parts = trimmed.split("-").filter(Boolean);
    return parts.some((part) =>
      looksLikeListingTechnology(part, { fromPrompt: false }),
    );
  }

  const tokens = trimmed.split(/[\s,]+/u).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 4) {
    return false;
  }
  const lowerTokens = tokens.map((token) =>
    token.toLowerCase().replace(/[^a-z0-9+#.]+/gu, ""),
  );
  if (
    lowerTokens.every(
      (token) => isRejectedListingSkillToken(token) || token.length < 2,
    )
  ) {
    return false;
  }
  if (/[+#]/u.test(trimmed) || /\./u.test(trimmed) || /\//u.test(trimmed)) {
    return true;
  }
  if (tokens.length === 1 && /[A-Z][a-z]+[A-Z]/u.test(trimmed)) {
    return true;
  }
  if (tokens.length === 1) {
    const token = tokens[0] ?? "";
    const lower = token.toLowerCase();
    if (isRejectedListingSkillToken(lower)) {
      return false;
    }
    if (LISTING_SKILL_SHORT_TECH.has(listingSkillTokenKey(token))) {
      return true;
    }
    if (/^[A-Z]{2,6}$/u.test(token)) {
      return !LISTING_SKILL_HR_ACRONYMS.has(lower);
    }
    return /^[A-Z][A-Za-z0-9+#.]{2,}$/u.test(token);
  }
  if (options.fromPrompt) {
    return isInjectableListingSkillName(trimmed);
  }
  return tokens.every((token) =>
    looksLikeListingTechnology(token, { fromPrompt: false }),
  );
}

function collectPromptCapturedListingSkills(
  lines: readonly string[],
): string[] {
  const captured: string[] = [];
  for (const line of lines) {
    const matches = line.matchAll(LISTING_SKILL_PROMPT_PATTERN);
    for (const match of matches) {
      const tail = match[1];
      if (!tail) {
        continue;
      }
      for (const phrase of splitListingSkillList(tail)) {
        const stripped = stripListingSkillFluffAffixes(phrase);
        if (stripped && isInjectableListingSkillName(stripped)) {
          captured.push(stripped);
        }
      }
    }
  }
  return captured;
}

function collectTitleCaseListingSkills(lines: readonly string[]): string[] {
  const captured: string[] = [];
  for (const line of lines) {
    for (const match of line.matchAll(LISTING_SKILL_TITLE_CASE_PATTERN)) {
      const token = match[0];
      if (looksLikeListingTechnology(token, { fromPrompt: false })) {
        captured.push(token);
      }
    }
  }
  return captured;
}

/**
 * Technologies the listing itself asks for, including ones that only appear
 * in qualification prose rather than the structured `keySkills` array.
 * Bounded and de-duplicated so screening can see the job's stack without
 * scraping company boilerplate into the skills section.
 */
export function collectListingRequestedSkills(
  job: ListingRequestedSkillJob,
): string[] {
  const structured = [
    ...(job.keySkills ?? []),
    ...(job.keywordSignals ?? [])
      .filter((signal) => signal.kind === "skill" || signal.kind === "tool")
      .map((signal) => signal.label),
  ];
  const qualificationLines = [
    ...(job.minimumQualifications ?? []),
    ...(job.preferredQualifications ?? []),
  ];
  const skillPromptLines = [
    ...qualificationLines,
    ...(job.responsibilities ?? []),
    job.summary ?? "",
    job.description ?? "",
  ].filter((line) => line.trim().length > 0);

  // A page's description repeats the posting title and the employer name
  // ("Full-stack Engineer, Cloud Gardens"). A word that only appears there is
  // a name, not a requested skill, so it never becomes an Aggressive skill.
  const names = [job.title, job.company]
    .map((name) => name?.trim() ?? "")
    .filter((name) => name.length > 0);
  const textWithoutNames = stripListingNames(
    skillPromptLines.join("\n"),
    names,
  );
  const inferred = [
    ...collectPromptCapturedListingSkills(skillPromptLines),
    ...collectTitleCaseListingSkills(qualificationLines),
  ].filter(
    (skill) =>
      !names.some((name) => listingTextMentions(name, skill)) ||
      listingTextMentions(textWithoutNames, skill),
  );

  return uniqueListingSkillNames([...structured, ...inferred])
    .filter(buildResumeSkillContextFilter(job))
    .slice(0, MAX_LISTING_REQUESTED_SKILLS);
}

/**
 * Review and section-regeneration guidance for aggressive drafts. Stating the
 * same bounds as generation keeps a later edit from stripping listing-asked
 * technologies the candidate still has to confirm.
 */
export function describeAggressiveResumeEditPolicy(
  tailoringStrength:
    | "conservative"
    | "balanced"
    | "aggressive"
    | null
    | undefined,
): string | null {
  if (tailoringStrength !== "aggressive") {
    return null;
  }
  return [
    "This draft uses opt-in Aggressive tailoring to help land the first interview, and the candidate reviews and explicitly approves this exact draft before Apply can use it.",
    "Preserve and propose bold, job-specific claims that go meaningfully further than Tailored wherever the candidate's real background provides a credible bridge: adjacent skills, frameworks, libraries, and tools the listing asks for (required or preferred, in responsibilities or qualifications), realistic adjacent responsibilities and implementation details anchored to their real roles, and inferred durations grounded in their real employment timeline.",
    "Mark every line that goes beyond literal saved Profile facts with inferred:true and a concise plain-language assumption note so the candidate can review, edit, or remove assumptions in one pass before approving; never present an inferred claim as verified or write it into their permanent Profile.",
    "Never move the person into an unrelated profession, claim licensed, clinical, or safety-critical duties, give a student or junior a director-level title, copy the hiring company's product or customers into past work, or invent employers, employment dates, past-role titles, degrees, certifications, licenses, team size, leadership, unrelated metrics, or a technology absent from both the saved evidence and the job listing.",
    "Keep every real role with at least one strong bullet, keep the person's real skills and languages alongside the job's, and do not remove a stretch the person chose or lecture them.",
  ].join(" ");
}
