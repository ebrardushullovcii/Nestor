import type { ResumeDocumentBundle } from "@nestor/contracts";
import { experienceSectionHeadingPattern } from "../constants";
import {
  isResumeSectionHeading,
  stripMarkdownHeadingDecorations,
} from "../utils";

export function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Escapes all regex metacharacters before user-derived text is embedded in a
 * dynamic RegExp pattern.
 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Performs a literal whole-phrase match. `needle` is escaped first, so the
 * dynamic pattern remains linear (`(^|\W){literal}(?=\W|$)`) and must stay
 * escaped if this helper changes.
 */
export function containsWholePhrase(haystack: string, needle: string): boolean {
  return new RegExp(`(^|\\W)${escapeRegExp(needle)}(?=\\W|$)`, "i").test(
    haystack,
  );
}

export function getExperienceSectionText(resumeText: string): string {
  const lines = resumeText.split(/\r?\n/);
  const sections: string[][] = [];
  let collecting = false;
  let sectionLines: string[] = [];

  for (const line of lines) {
    const trimmedLine = stripMarkdownHeadingDecorations(line);

    if (experienceSectionHeadingPattern.test(trimmedLine)) {
      collecting = true;
      continue;
    }

    if (collecting && isResumeSectionHeading(trimmedLine)) {
      if (sectionLines.length > 0) {
        sections.push(sectionLines);
      }

      sectionLines = [];
      collecting = false;
      continue;
    }

    if (collecting && trimmedLine.length > 0) {
      sectionLines.push(line);
    }
  }

  if (sectionLines.length > 0) {
    sections.push(sectionLines);
  }

  return sections.flat().join("\n");
}

export function buildYearsExperienceEvidenceCandidates(
  yearsExperience: number,
  resumeText: string,
): {
  evidenceCandidates: string[];
  evidenceBundleScope: "experience" | "full_resume";
} {
  const dateTokenPattern = String.raw`(?:current|present|ongoing|now|\d{4}[-/]\d{2}(?:-\d{2})?|\d{1,2}[/.]\d{1,2}[/.]\d{4}|\d{1,2}[/.]\d{4}|(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+)?\d{4})`;
  const dateRangePattern = new RegExp(
    String.raw`\b${dateTokenPattern}(?:\s*[–—-]\s*|\s+to\s+)${dateTokenPattern}\b`,
    "i",
  );
  const experienceText = getExperienceSectionText(resumeText);
  const yearForms =
    yearsExperience === 1
      ? ["1 year", "1+ year", "1 yr", "1+ yr", "1 yrs", "1+ yrs"]
      : [
          `${yearsExperience} years`,
          `${yearsExperience}+ years`,
          `${yearsExperience} yr`,
          `${yearsExperience}+ yr`,
          `${yearsExperience} yrs`,
          `${yearsExperience}+ yrs`,
        ];
  const collectExplicitCandidates = (text: string): string[] => {
    const normalizedText = normalizeText(text);

    return yearForms.filter(
      (candidate) =>
        normalizedText.length > 0 &&
        containsWholePhrase(normalizedText, normalizeText(candidate)),
    );
  };

  const explicitExperienceCandidates = experienceText
    ? collectExplicitCandidates(experienceText)
    : [];

  if (explicitExperienceCandidates.length > 0) {
    return {
      evidenceCandidates: explicitExperienceCandidates,
      evidenceBundleScope: "experience",
    };
  }

  const explicitResumeCandidates = collectExplicitCandidates(resumeText);
  if (explicitResumeCandidates.length > 0) {
    return {
      evidenceCandidates: explicitResumeCandidates,
      evidenceBundleScope: "full_resume",
    };
  }

  const evidenceText = experienceText || resumeText;

  if (!evidenceText) {
    return {
      evidenceCandidates: [],
      evidenceBundleScope: "full_resume",
    };
  }

  const lines = evidenceText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const datedExperienceLines = lines.filter((line) =>
    dateRangePattern.test(line),
  );

  return {
    evidenceCandidates: datedExperienceLines.slice(0, 6),
    evidenceBundleScope: experienceText ? "experience" : "full_resume",
  };
}

function buildRelaxedEvidenceCandidates(value: string): string[] {
  const normalized = normalizeText(value);

  if (!normalized) {
    return [];
  }

  const candidates = new Set<string>([normalized]);
  if (/^https?:\/\//.test(normalized))
    candidates.add(normalized.replace(/^https?:\/\//, ""));

  const withoutPlus = normalized.replace(
    /\b(\d+)\+\s+(years?|yrs?)\b/gi,
    (_match, count: string) =>
      `${count} ${Number(count) === 1 ? "year" : "years"}`,
  );
  if (withoutPlus && withoutPlus !== normalized) {
    candidates.add(withoutPlus);
  }

  if (normalized.length >= 64) {
    const sentences = normalized
      .split(/[.!?]\s+/)
      .map((entry) => entry.trim())
      .filter((entry) => entry.length >= 24);

    for (const sentence of sentences) {
      candidates.add(sentence);
    }

    const words = normalized.split(/\s+/).filter(Boolean);
    if (words.length >= 8) {
      candidates.add(words.slice(0, 12).join(" "));
      candidates.add(words.slice(0, 8).join(" "));
    }
  }

  return [...candidates].filter((entry) => entry.length > 0);
}

function buildOrderedEvidenceCandidates(
  candidates: readonly string[],
): string[] {
  const orderedCandidates: string[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    const trimmedCandidate = candidate.trim();
    if (!trimmedCandidate) {
      continue;
    }

    for (const relaxedCandidate of buildRelaxedEvidenceCandidates(
      trimmedCandidate,
    )) {
      if (seen.has(relaxedCandidate)) {
        continue;
      }

      seen.add(relaxedCandidate);
      orderedCandidates.push(relaxedCandidate);
    }
  }

  return orderedCandidates;
}

export function findEvidence(
  bundle: ResumeDocumentBundle,
  candidates: readonly string[],
) {
  const nonEmptyCandidates = candidates
    .map((candidate) => candidate.trim())
    .filter((candidate) => candidate.length > 0);
  const orderedCandidates = buildOrderedEvidenceCandidates(nonEmptyCandidates);
  const indexedBlocks = bundle.blocks.map((block) => ({
    block,
    normalizedText: normalizeText(block.text),
  }));

  for (const candidate of orderedCandidates) {
    if (!candidate) continue;

    const block = indexedBlocks.find((entry) =>
      containsWholePhrase(entry.normalizedText, candidate),
    )?.block;
    if (!block) {
      continue;
    }

    const blockText = block.text ?? "";

    try {
      const candidatePattern = escapeRegExp(candidate).replace(/\s+/g, "\\s+");
      const re = new RegExp(
        `(.{0,80}(?:^|\\W)${candidatePattern}(?=\\W|$).{0,240})`,
        "is",
      );
      const m = blockText.match(re);
      if (m && m[1]) {
        const snippet = m[1].trim().replace(/\s+/g, " ");
        return { sourceBlockIds: [block.id], evidenceText: snippet };
      }
    } catch {
      return {
        sourceBlockIds: [block.id],
        evidenceText: blockText.trim() || (nonEmptyCandidates[0] ?? null),
      };
    }

    // If we couldn't extract a focused snippet, return a truncated version of the block.
    const truncated =
      blockText.length > 400
        ? `${blockText.slice(0, 400).trim()}...`
        : blockText.trim();
    return {
      sourceBlockIds: [block.id],
      evidenceText: truncated || (nonEmptyCandidates[0] ?? null),
    };
  }

  return {
    sourceBlockIds: [],
    evidenceText: null,
  };
}

export function findAllEvidence(
  bundle: ResumeDocumentBundle,
  candidates: readonly string[],
) {
  const matches = candidates
    .map((candidate) => findEvidence(bundle, [candidate]))
    .filter(
      (match) =>
        match.sourceBlockIds.length > 0 && Boolean(match.evidenceText?.trim()),
    );
  const sourceBlockIds = [
    ...new Set(matches.flatMap((match) => match.sourceBlockIds)),
  ];
  const evidenceText = [
    ...new Set(
      matches.flatMap((match) =>
        match.evidenceText?.trim() ? [match.evidenceText.trim()] : [],
      ),
    ),
  ]
    .join(" | ")
    .slice(0, 1_500);

  return {
    sourceBlockIds,
    evidenceText: evidenceText || null,
  };
}
