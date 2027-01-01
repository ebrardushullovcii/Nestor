import type { ResumeImportFieldCandidate } from "@nestor/contracts";

import { canonicalizeRecordDateText } from "../record-identity/resume-record-identity";
import { normalizeText } from "../../shared/job-finder-text-and-ids";

import {
  type SourceLine,
  experienceSectionNamePattern,
  isImportedLocationLine,
  headingPattern,
  containsValue,
} from "./resume-import-source-lines";

const dateToken = String.raw`(?:\d{4}[-/]\d{2}(?:-\d{2})?|\d{1,2}[/.](?:\d{1,2}[/.])?\d{4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{4}|(?:19|20)\d{2})`;

const sourceDateRange = new RegExp(
  `(${dateToken})(?:\\s*[-–—]\\s*|\\s+to\\s+)(${dateToken}|present|current|ongoing|now)`,
  "i",
);

function lineHasExactRoleTitle(lineText: string, title: string): boolean {
  const normalizedTitle = normalizeText(title);
  if (!normalizedTitle) return false;
  const cleanedLine = lineText
    .replace(sourceDateRange, "")
    .replace(/\(\s*\)/g, "")
    .trim();
  const segments = cleanedLine
    .split(/\s*[|·•–—-]\s*/)
    .map((part) => normalizeText(part))
    .filter(Boolean);
  return (
    normalizeText(cleanedLine) === normalizedTitle ||
    segments.includes(normalizedTitle)
  );
}

export type SourceRecordValue = {
  [key: string]: ResumeImportFieldCandidate["value"];
};

/** Match the source entry before repairing its dates or location. */
export function groundSourceRecord(
  value: { [key: string]: ResumeImportFieldCandidate["value"] },
  section: string,
  lines: SourceLine[],
): { [key: string]: ResumeImportFieldCandidate["value"] } {
  const identityKey = section === "experience" ? "companyName" : "schoolName";
  const titleKey = section === "experience" ? "title" : "degree";
  const identity =
    typeof value[identityKey] === "string" ? String(value[identityKey]) : "";
  const title =
    typeof value[titleKey] === "string" ? String(value[titleKey]) : "";
  const sectionPattern =
    section === "experience" ? experienceSectionNamePattern : /education/;
  const matches = rankSourceRecordMatches(lines, value, {
    section,
    sectionPattern,
    identity,
    title,
  });
  const match = matches[0];
  if (section === "experience" && isImportedLocationLine(title)) return value;
  if (
    !match ||
    (matches[1]?.score === match.score &&
      matches[1].line.text !== match.line.text &&
      !identity)
  )
    return value;
  const nearby = lines
    .slice(match.index, match.index + 3)
    .filter(
      (line) =>
        sectionPattern.test(line.section) &&
        !headingPattern.test(line.text) &&
        !/^[-•]/.test(line.text),
    );
  const ownLines = [
    match.line,
    ...nearby.filter((line) => line !== match.line),
  ];
  const rangeLine = ownLines.find((line) => sourceDateRange.test(line.text));
  const range = rangeLine?.text.match(sourceDateRange);
  const result = { ...value };
  applyRecordDates(result, section, ownLines, range);
  applyEmployerLocation(
    result,
    value,
    { section, identity, index: match.index },
    { lines, ownLines },
  );
  applyInlineEducation(result, section, match.line);
  return result;
}

function rankSourceRecordMatches(
  lines: SourceLine[],
  value: SourceRecordValue,
  {
    section,
    sectionPattern,
    identity,
    title,
  }: {
    section: string;
    sectionPattern: RegExp;
    identity: string;
    title: string;
  },
) {
  const matches = lines
    .flatMap((line, index) => {
      if (
        !sectionPattern.test(line.section) ||
        headingPattern.test(line.text) ||
        /^[-•]/.test(line.text)
      )
        return [];
      const identityMatch =
        identity &&
        containsValue(line.text, identity.split(",")[0] ?? identity);
      const titleMatch = title && containsValue(line.text, title);
      const exactTitleMatch =
        section === "experience" &&
        Boolean(title) &&
        lineHasExactRoleTitle(line.text, title);
      const nearbyRange = lines
        .slice(index, index + 3)
        .map((entry) => entry.text.match(sourceDateRange))
        .find(Boolean);
      const sourceStart = canonicalizeRecordDateText(nearbyRange?.[1]);
      const candidateStart = canonicalizeRecordDateText(value.startDate);
      const matchingStart =
        sourceStart &&
        candidateStart &&
        sourceStart.slice(0, 4) === candidateStart.slice(0, 4);
      if (
        (!identityMatch && !titleMatch) ||
        (section === "education" && identity && !identityMatch)
      )
        return [];
      return [
        {
          line,
          index,
          score:
            Number(Boolean(matchingStart)) * 4 +
            Number(Boolean(identityMatch)) * 2 +
            Number(Boolean(titleMatch)) * 3 +
            Number(Boolean(exactTitleMatch)) * 4 +
            Number(
              Boolean(
                titleMatch &&
                identity &&
                lines
                  .slice(Math.max(0, index - 1), index + 3)
                  .some((entry) =>
                    containsValue(
                      entry.text,
                      identity.split(",")[0] ?? identity,
                    ),
                  ),
              ),
            ) *
              3,
        },
      ];
    })
    .sort((left, right) => right.score - left.score);
  return matches;
}

function applyRecordDates(
  result: SourceRecordValue,
  section: string,
  ownLines: SourceLine[],
  range: RegExpMatchArray | null | undefined,
) {
  if (range) {
    result.startDate = canonicalizeRecordDateText(range[1]);
    result.isCurrent = /^(present|current|ongoing|now)$/i.test(range[2] ?? "");
    result.endDate = result.isCurrent
      ? null
      : canonicalizeRecordDateText(range[2]);
    if (section === "education") delete result.isCurrent;
  } else if (section === "education") {
    const graduation = ownLines
      .find((line) => /(?:19|20)\d{2}/.test(line.text))
      ?.text.match(
        /\b((?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+)?(?:19|20)\d{2})\b/i,
      );
    if (graduation) {
      result.startDate = null;
      result.endDate = canonicalizeRecordDateText(graduation[1]);
    }
  }
}

function applyEmployerLocation(
  result: SourceRecordValue,
  value: SourceRecordValue,
  {
    section,
    identity,
    index,
  }: { section: string; identity: string; index: number },
  { lines, ownLines }: { lines: SourceLine[]; ownLines: SourceLine[] },
) {
  if (section === "experience" && identity) {
    const precedingEmployerLine = index > 0 ? lines[index - 1] : undefined;
    const employerSearchLines = precedingEmployerLine
      ? [precedingEmployerLine, ...ownLines]
      : ownLines;
    const employerLine = employerSearchLines.find(
      (line) =>
        containsValue(line.text, identity) ||
        (identity.includes(",") &&
          containsValue(line.text, identity.split(",")[0] ?? "")),
    );
    if (employerLine) {
      let employerText =
        employerLine.text
          .replace(sourceDateRange, "")
          .split(/\s*[|·]\s*/)
          .find((part) => containsValue(part, identity.split(",")[0] ?? ""))
          ?.trim() ?? "";
      const employerStart = employerText
        .toLowerCase()
        .indexOf((identity.split(",")[0] ?? identity).toLowerCase());
      if (employerStart > 0) employerText = employerText.slice(employerStart);
      const parts = employerText.split(",").map((part) => part.trim());
      const location = parts.slice(1).join(", ");
      const candidateLocation = value.location;
      const valueLocationStatedOnOwnLines =
        typeof candidateLocation === "string" &&
        employerSearchLines.some((line) =>
          containsValue(line.text, candidateLocation),
        );
      if (parts.length >= 3 && isImportedLocationLine(location)) {
        result.companyName = parts[0] ?? null;
        result.location = location;
      } else {
        const roleLocation = ownLines.find(
          (line) =>
            isImportedLocationLine(line.text) &&
            !containsValue(line.text, identity),
        );
        if (roleLocation) result.location = roleLocation.text;
        else if (
          typeof candidateLocation === "string" &&
          !valueLocationStatedOnOwnLines &&
          lines.some(
            (line) =>
              line.section === "header" &&
              containsValue(line.text, candidateLocation),
          )
        )
          result.location = null;
      }
    }
  }
}

function applyInlineEducation(
  result: SourceRecordValue,
  section: string,
  line: SourceLine,
) {
  if (section === "education") {
    const inline = line.text.match(
      /^([^,]+),\s*([^,]+)(?:,\s*([^,]+))?,\s*((?:19|20)\d{2})$/,
    );
    if (inline) {
      const first = (inline[1] ?? "").trim();
      const second = (inline[2] ?? "").trim();
      const degreeHint =
        /\b(?:degree|associate|bachelor|master|ph\.?d|b\.?sc|m\.?sc|b\.?a|m\.?a|b\.?s|m\.?s|bfa|mba|btech|mtech|diploma)\b/i;
      const schoolHint =
        /(college|university|school|institute|kolegji|polytechnic|academy|\beth\b|\bepfl\b|\bmit\b)/i;
      const firstIsSchool = schoolHint.test(first) && !degreeHint.test(first);
      const secondIsDegree = degreeHint.test(second);
      const degreeSource = firstIsSchool && secondIsDegree ? second : first;
      const schoolSource = firstIsSchool && secondIsDegree ? first : second;
      const qualification = degreeSource.match(/^(.+?)\s+in\s+(.+)$/i);
      const schoolAndField = schoolSource.split(/\s+[–—]\s+/);
      result.schoolName = schoolAndField.at(-1) ?? null;
      result.degree = qualification?.[1] ?? (degreeSource || null);
      result.fieldOfStudy =
        schoolAndField.length > 1
          ? schoolAndField.slice(0, -1).join(" — ")
          : (qualification?.[2] ?? null);
      result.location = inline[3] ?? null;
    }
  }
}
