import { dateRangePattern } from "../constants";
import {
  cleanLine,
  normalizeLocationLabel,
  splitInlineBulletLine,
} from "../utils";

import { isCompanyMarkerLine } from "./experience-company-markers";
import { parseExperienceHeader } from "./experience-header-parsing";
import { isLocationOnlyLine } from "./experience-entry-import";

export const roleTitlePattern =
  /\b(engineer|developer|designer|manager|director|analyst|consultant|specialist|architect|officer|lead|support|administrator|scientist|qa|agent|intern|internship|co-op|coordinator|assistant|clerk|representative|teacher|student|supervisor|associate|technician)\b/i;

export function looksLikeRoleTitle(value: string): boolean {
  const cleaned = cleanLine(
    value.replace(/^[-|,]+\s*/, "").replace(/\([^)]*\)\s*$/g, ""),
  );

  return (
    cleaned.length > 0 &&
    (roleTitlePattern.test(cleaned) || /^.+?\s+at\s+.+$/i.test(cleaned))
  );
}

export function parseCompanyAndLocation(segment: string): {
  companyName: string | null;
  location: string | null;
} {
  const cleaned = cleanCompanyName(segment.replace(/\([^)]*\)\s*$/g, ""));

  if (!cleaned) {
    return { companyName: null, location: null };
  }

  const parts = cleaned
    .split(",")
    .map((part) => cleanLine(part))
    .filter(Boolean);
  let parsedLocation: string | null = null;
  let companyName = cleanCompanyName(cleaned);

  for (let index = 1; index < parts.length; index += 1) {
    const candidateSuffix = parts.slice(index).join(", ");
    const candidateLocation = normalizeLocationLabel(candidateSuffix);
    if (!candidateLocation) {
      continue;
    }

    parsedLocation = candidateLocation;
    companyName = cleanCompanyName(parts.slice(0, index).join(", ") || cleaned);
    break;
  }

  return {
    companyName: companyName || null,
    location: parsedLocation,
  };
}

export function stripMarkdownEmphasis(value: string): string {
  return value.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/__([^_]+)__/g, "$1");
}

export function cleanCompanyName(value: string | null | undefined): string {
  return cleanLine(stripMarkdownEmphasis(value ?? ""))
    .replace(
      /\s+[–—-]\s*(?:\d{1,2}\/\d{4}|\d{4}(?:-\d{2}(?:-\d{2})?)?)\s*$/i,
      "",
    )
    .replace(/\s+[–—-]\s*(?=\d)/g, " ")
    .replace(/\s+[–—-]\s*$/g, "")
    .trim();
}

export function isStandaloneTitle(value: string): boolean {
  const cleaned = cleanLine(
    value.replace(/^[-|,]+\s*/, "").replace(/\([^)]*\)\s*$/g, ""),
  );

  if (!cleaned || !looksLikeRoleTitle(cleaned) || /[.!?;:]$/.test(cleaned)) {
    return false;
  }

  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 4) {
    return false;
  }

  return words.every((word, index) => {
    if (
      index > 0 &&
      index < words.length - 1 &&
      /^[a-z&]{1,3}$/.test(word) &&
      ["of", "and", "for", "&"].includes(word)
    ) {
      return true;
    }

    if (/^[A-Z][A-Za-z0-9&.'()/-]*$/.test(word)) {
      return true;
    }

    return /[A-Z]/.test(word) && word === word.toUpperCase();
  });
}

export function looksLikeCompanyHeader(value: string): boolean {
  const cleaned = cleanLine(value);
  if (isLocationOnlyLine(cleaned)) return false;
  const normalized = cleaned
    .replace(/[(),]/g, " ")
    .replace(/\b(inc|llc|ltd|corp|co|company|gmbh|plc)\b\.?/gi, "")
    .trim();
  if (!normalized || /[.!?;:]$/.test(normalized)) {
    return false;
  }

  if (!normalized) {
    return false;
  }

  const words = normalized.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 6) {
    return false;
  }

  const connectorWords = new Set(["of", "and", "the", "for", "at", "&"]);
  return words.every((word, index) => {
    if (connectorWords.has(word.toLowerCase())) {
      return index > 0;
    }

    return /^[A-Z][A-Za-z0-9&.'()/-]*$/.test(word);
  });
}

export function normalizeHeadlineText(value: string): string {
  const normalized = cleanLine(
    value
      .replace(
        /\s+[–—-]\s+(?:\d{1,2}\/\d{4}|\d{4})\s+[–—-]\s+(?:current|present|\d{1,2}\/\d{4}|\d{4}).*$/i,
        "",
      )
      .replace(/\s+[–—-]\s+current$/i, ""),
  );

  const knownCaseMap: Record<string, string> = {
    react: "React",
    "next.js": "Next.js",
    "node.js": "Node.js",
    node: "Node",
    ".net": ".NET",
    "asp.net": "ASP.NET",
    javascript: "JavaScript",
    typescript: "TypeScript",
    qa: "QA",
    ui: "UI",
    ux: "UX",
  };

  const formatSegment = (segment: string): string => {
    if (segment.includes("-")) {
      return segment
        .split("-")
        .map((part) => formatSegment(part))
        .join("-");
    }

    const match = segment.match(/^([^A-Za-z0-9.]*)((?:[A-Za-z0-9.]+))(.*)$/);

    if (!match) {
      return segment;
    }

    const prefix = match[1] ?? "";
    const core = match[2] ?? "";
    const suffix = match[3] ?? "";
    const lowerCore = core.toLowerCase();
    const formattedCore =
      knownCaseMap[lowerCore] ??
      (lowerCore.length > 0
        ? `${lowerCore[0]?.toUpperCase() ?? ""}${lowerCore.slice(1)}`
        : core);

    return `${prefix}${formattedCore}${suffix}`;
  };

  return normalized
    .split(/\s+/)
    .map((token) => token.split("/").map(formatSegment).join("/"))
    .join(" ");
}

function splitEmbeddedExperienceLine(line: string): string[] {
  const cleaned = cleanLine(
    line
      .replace(/(?<=[A-Za-z%])(?=\.NET\b)/g, " ")
      .replace(/([.!?])(?=\.NET\b)/g, "$1 "),
  );

  if (!cleaned || !dateRangePattern.test(cleaned)) {
    return cleaned ? [cleaned] : [];
  }

  const tokens = cleaned.split(/\s+/).filter(Boolean);

  const looksLikeSplitPrefix = (value: string): boolean => {
    const prefix = cleanLine(value.replace(/[.]+$/g, ""));

    return (
      /[.!?]$/.test(value) ||
      isCompanyMarkerLine(prefix) ||
      /^[A-Z][A-Z\s.'-]+,\s*[A-Z][A-Z\s.'-]+\.?$/i.test(value)
    );
  };

  for (let index = 0; index < tokens.length; index += 1) {
    const header = cleanLine(tokens.slice(index).join(" "));

    if (!header || !dateRangePattern.test(header)) {
      continue;
    }

    const parsedHeader = parseExperienceHeader(header, header, null);
    const tokenCount = header.split(/\s+/).length;

    if (!parsedHeader.title || !looksLikeRoleTitle(parsedHeader.title)) {
      continue;
    }

    if (tokenCount < 2 || tokenCount > 18) {
      continue;
    }

    const prefix = cleanLine(tokens.slice(0, index).join(" "));

    if (prefix && !looksLikeSplitPrefix(prefix)) {
      continue;
    }

    if (!prefix || header === cleaned) {
      continue;
    }

    return [prefix, header].filter(Boolean);
  }

  return [cleaned];
}

export function normalizeExperienceSectionLines(lines: readonly string[]): string[] {
  return lines
    .flatMap((line) => splitInlineBulletLine(line))
    .flatMap((line) => splitEmbeddedExperienceLine(line));
}
