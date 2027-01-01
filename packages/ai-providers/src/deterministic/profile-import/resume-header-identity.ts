import { cleanLine } from "../utils";

import {
  trimTrailingContactFragments,
  isLikelyHeaderLocation,
} from "./resume-header-location";

const nonNamePhrasePattern =
  /\b(software|engineer|developer|designer|manager|director|analyst|consultant|specialist|architect|consulting|technical|mentorship|leadership|performance|productivity|quality|security|platform|platforms|systems|cloud|devops|support|experience|summary|profile|skills|project|projects|work|professional|staff|senior|principal|lead|frontend|backend|full-stack|scale)\b/i;

function hasNearbyHeaderSignal(
  lines: readonly string[],
  index: number,
): boolean {
  return lines
    .slice(Math.max(0, index - 2), Math.min(lines.length, index + 3))
    .some((line, relativeIndex) => {
      const absoluteIndex = Math.max(0, index - 2) + relativeIndex;

      if (absoluteIndex === index) {
        return false;
      }

      return (
        /^\+?\d/.test(line) ||
        /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(line) ||
        /(?:https?:\/\/|(?:www\.)?(?:linkedin|github)\.com\/)/i.test(line) ||
        isLikelyHeaderLocation(trimTrailingContactFragments(line))
      );
    });
}

function isLikelyNameToken(value: string): boolean {
  return /^[A-Z][A-Za-z.'-]*$/.test(value) || /^[A-Z]{2,}$/.test(value);
}

export function stripHeaderMarkdown(value: string): string {
  return cleanLine(value)
    .replace(/^#+\s*/, "")
    .replace(/^(?:\*\*|__)(.+?)(?:\*\*|__)$/, "$1")
    .trim();
}

function isLikelyHeaderName(value: string): boolean {
  const cleaned = stripHeaderMarkdown(value);

  if (!cleaned || cleaned.length > 56) {
    return false;
  }

  if (/@|https?:\/\//i.test(cleaned)) {
    return false;
  }

  if (
    /resume|curriculum|summary|profile|experience|birth|nationality|phone|email|address|skills|linkedin/i.test(
      cleaned,
    )
  ) {
    return false;
  }

  if (nonNamePhrasePattern.test(cleaned)) {
    return false;
  }

  const parts = cleaned.split(/\s+/).filter(Boolean);
  return (
    parts.length >= 2 && parts.length <= 4 && parts.every(isLikelyNameToken)
  );
}

function extractNameFromHeaderLine(line: string): string | null {
  const cleaned = stripHeaderMarkdown(line);

  const tokens = cleaned.split(/\s+/).filter(Boolean);

  for (
    let tokenCount = 2;
    tokenCount <= Math.min(4, tokens.length);
    tokenCount += 1
  ) {
    const candidate = cleanLine(tokens.slice(0, tokenCount).join(" "));
    const remainder = cleanLine(tokens.slice(tokenCount).join(" ")).replace(
      /^[|·•●;]\s*/,
      "",
    );

    if (!isLikelyHeaderName(candidate) || !remainder) {
      continue;
    }

    if (
      /^\+?\d/.test(remainder) ||
      /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(remainder) ||
      /(?:https?:\/\/|(?:www\.)?(?:linkedin|github)\.com\/)/i.test(remainder) ||
      isLikelyHeaderLocation(trimTrailingContactFragments(remainder))
    ) {
      return candidate;
    }
  }

  return null;
}

export function inferName(lines: readonly string[]): string | null {
  const headerLines = lines.slice(0, 12);

  for (const line of headerLines) {
    const inlineName = extractNameFromHeaderLine(line);

    if (inlineName) {
      return inlineName;
    }
  }

  const rankedCandidates = headerLines
    .map((line, index) => {
      if (
        !isLikelyHeaderName(line) ||
        /^https?:\/\//i.test(line) ||
        /resume|curriculum|summary|profile|experience|birth|nationality|phone|email|address/i.test(
          line,
        )
      ) {
        return null;
      }

      const score =
        (index < 4 ? 3 : 0) +
        (hasNearbyHeaderSignal(headerLines, index) ? 4 : 0) +
        (line.split(/\s+/).length === 2 ? 1 : 0);

      return {
        line,
        score,
      };
    })
    .filter((candidate): candidate is { line: string; score: number } =>
      Boolean(candidate),
    )
    .sort((left, right) => right.score - left.score);

  return rankedCandidates[0]?.line ?? null;
}

/**
 * "DANA KIM" on a resume header is styling, not a spelling: shouted names
 * came through into form fields and onto generated PDFs. Only a word that is
 * entirely upper case is changed; "McKay" and "de la Cruz" stay as written.
 */
export function normalizeShoutedName(fullName: string | null): string | null {
  if (!fullName) {
    return fullName;
  }
  return fullName
    .trim()
    .split(/\s+/)
    .map((word) =>
      word.length > 1 && word === word.toUpperCase() && /\p{L}/u.test(word)
        ? word
            .toLowerCase()
            .replace(
              /(^|[-'’])(\p{L})/gu,
              (_match: string, separator: string, letter: string) =>
                `${separator}${letter.toUpperCase()}`,
            )
        : word,
    )
    .join(" ");
}

export function parseNameParts(fullName: string | null) {
  if (!fullName) {
    return { firstName: null, lastName: null, middleName: null };
  }

  const parts = fullName.trim().split(/\s+/).filter(Boolean);

  if (parts.length === 0) {
    return { firstName: null, lastName: null, middleName: null };
  }

  if (parts.length === 1) {
    return { firstName: parts[0] ?? null, lastName: null, middleName: null };
  }

  if (parts.length === 2) {
    return {
      firstName: parts[0] ?? null,
      lastName: parts[1] ?? null,
      middleName: null,
    };
  }

  return {
    firstName: parts[0] ?? null,
    lastName: parts[parts.length - 1] ?? null,
    middleName: parts.slice(1, -1).join(" ") || null,
  };
}
