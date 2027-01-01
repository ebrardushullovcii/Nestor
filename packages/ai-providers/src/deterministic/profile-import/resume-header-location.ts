import { contactOrMetaPattern } from "../constants";
import {
  cleanLine,
  isResumeSectionHeading,
  normalizeLocationLabel,
} from "../utils";

function stripLocationLabelPrefix(value: string): string {
  return cleanLine(value.replace(/^(?:Address|Location)\s*:\s*/i, ""));
}

export function trimTrailingContactFragments(value: string): string {
  return stripLocationLabelPrefix(
    cleanLine(value.split(/\s*[·|•●;]\s*/)[0] ?? value),
  )
    .replace(
      /\s+(?:\(?\+?\d[\d\s().-]{7,}\d\)?|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|https?:\/\/\S+|(?:www\.)?(?:linkedin|github)\.com\/\S+).*$/i,
      "",
    )
    .trim();
}

function extractLocationFromHeaderLine(
  line: string,
  fullName: string | null,
): string | null {
  let candidate = stripHeaderMarkdown(line);

  if (fullName) {
    const escapedName = fullName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    candidate = candidate.replace(
      new RegExp(`^${escapedName}(?:\\s*[|·•●;]\\s*|\\s+)`, "i"),
      "",
    );
  }

  const rawSegments = candidate
    .split(/\s*[|·•●;]\s*/)
    .map((segment) => cleanLine(segment))
    .filter(Boolean);
  const labeledSegments = rawSegments.filter((segment) =>
    /^(?:Address|Location)\s*:/i.test(segment),
  );
  const orderedSegments = [
    ...labeledSegments,
    ...rawSegments.filter(
      (segment) => !/^(?:Address|Location)\s*:/i.test(segment),
    ),
  ];

  for (const rawSegment of orderedSegments) {
    const segment = stripLocationLabelPrefix(rawSegment);
    if (
      !segment ||
      /^(?:Email|Phone|Tel|Mobile|Website|Portfolio|LinkedIn|GitHub)\s*:/i.test(
        rawSegment,
      ) ||
      /[@]|https?:\/\/|\b(?:linkedin|github)\.com\b/i.test(segment) ||
      /^\+?\d[\d\s().-]{6,}\d$/.test(segment)
    ) {
      continue;
    }
    if (isLikelyHeaderLocation(segment)) return normalizeLocationLabel(segment);
    const segmentMatch = segment.match(
      /([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+)*,\s*(?:[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?)?|[A-Za-z][A-Za-z\s.'-]+(?:,\s*[A-Za-z][A-Za-z\s.'-]+)?))$/,
    );
    const segmentLocation = normalizeLocationLabel(
      segmentMatch?.[1] ?? segment,
    );

    if (isLikelyHeaderLocation(segmentLocation)) {
      return segmentLocation;
    }
  }

  candidate = trimTrailingContactFragments(candidate);
  if (isLikelyHeaderLocation(candidate))
    return normalizeLocationLabel(candidate);
  const match = candidate.match(
    /([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+)*,\s*(?:[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?)?|[A-Za-z][A-Za-z\s.'-]+(?:,\s*[A-Za-z][A-Za-z\s.'-]+)?))$/,
  );
  return normalizeLocationLabel(match?.[1] ?? candidate);
}

export function isLikelyHeaderLocation(value: string | null): boolean {
  if (!value) {
    return false;
  }

  const cleaned = cleanLine(value);
  const firstSegment = cleanLine(cleaned.split(",")[0] ?? "");
  const secondSegment = cleanLine(cleaned.split(",").slice(1).join(","));

  if (!cleaned || cleaned.length > 96) {
    return false;
  }

  if (/[@]|https?:\/\//i.test(cleaned)) {
    return false;
  }

  if (
    /\b(recently|decided|return|passion|experience|building|driven|improving)\b/i.test(
      cleaned,
    )
  ) {
    return false;
  }

  if (
    /\b(engineer|developer|designer|manager|director|analyst|consultant|specialist|architect|intern|officer|scientist)\b/i.test(
      firstSegment,
    )
  ) {
    return false;
  }

  if (
    /\b(bachelor|master|ph\.?d|degree|university|college|school|academy)\b/i.test(
      cleaned,
    )
  ) {
    return false;
  }

  if (/\b(inc|corp|corporation|llc|ltd|gmbh|company)\b/i.test(secondSegment)) {
    return false;
  }

  return (
    /^[A-Za-z][A-Za-z\s.'-]+,\s*[A-Za-z][A-Za-z\s.'-]+,\s*[A-Za-z][A-Za-z\s.'-]+$/.test(
      cleaned,
    ) ||
    /^[A-Za-z][A-Za-z\s.'-]+,\s*[A-Za-z][A-Za-z\s.'-]+$/.test(cleaned) ||
    /^[A-Za-z][A-Za-z\s.'-]+,\s*[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?)?$/.test(
      cleaned,
    ) ||
    /^[A-Za-z][A-Za-z\s.'-]+\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?$/.test(cleaned)
  );
}

export function inferCurrentLocation(
  lines: readonly string[],
  fullName: string | null,
): string | null {
  const firstSectionIndex = lines.findIndex(isResumeSectionHeading);
  const headerLines = lines.slice(
    0,
    firstSectionIndex >= 0 ? Math.min(firstSectionIndex, 8) : 8,
  );
  const addressLine = lines.find((line) =>
    /^(?:Address|Location)\s*:/i.test(line),
  );

  if (addressLine) {
    const cleaned = cleanLine(
      addressLine
        .replace(/^(?:Address|Location)\s*:\s*/i, "")
        .split(/\s*[|·•●;]\s*/)[0]
        ?.replace(/\s*\([^)]*\)\s*$/g, "") ?? "",
    );

    if (cleaned) {
      return cleaned;
    }
  }

  for (const line of headerLines) {
    const headerLocation = extractLocationFromHeaderLine(line, fullName);

    if (isLikelyHeaderLocation(headerLocation)) {
      return headerLocation;
    }
  }

  if (fullName) {
    for (const line of headerLines) {
      const cleaned = cleanLine(line);
      const inlineMatch = cleaned.match(
        /^([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){1,3})\s+(.+)$/,
      );

      if (!inlineMatch) {
        continue;
      }

      const candidateName = cleanLine(inlineMatch[1] ?? "");

      if (candidateName.toLowerCase() !== fullName.toLowerCase()) {
        continue;
      }

      const locationCandidate = normalizeLocationLabel(
        trimTrailingContactFragments(inlineMatch[2] ?? ""),
      );

      if (isLikelyHeaderLocation(locationCandidate)) {
        return locationCandidate;
      }
    }
  }

  const locationHintPattern =
    /\b(?:[A-Z]{2}|UK|USA|UAE|Kosovo|Canada|Germany|France|India|Japan|Australia|Singapore|London|Toronto|Berlin|Paris|Prishtina|New York)\b|\b\d{5}(?:-\d{4})?\b/;
  const degreeOrSchoolPattern =
    /\b(?:Bachelor|Master|B\.?Sc|M\.?Sc|Ph\.?D|University|College|School|Academy)\b/i;
  const roleOrCompanyPattern =
    /\b(?:Engineer|Developer|Designer|Manager|Director|Analyst|Consultant|Specialist|Intern|Lead|Inc|Corp|LLC|Ltd|GmbH)\b/i;

  const fallbackLine = headerLines.find(
    (line) =>
      /^[A-Za-z][A-Za-z\s.'-]+,\s*[A-Za-z][A-Za-z\s.'-]+$/.test(line) &&
      !/–/.test(line) &&
      !contactOrMetaPattern.test(line) &&
      locationHintPattern.test(line) &&
      !degreeOrSchoolPattern.test(line) &&
      !roleOrCompanyPattern.test(line),
  );

  return normalizeLocationLabel(fallbackLine ?? null);
}

export function stripHeaderMarkdown(value: string): string {
  return cleanLine(value)
    .replace(/^#+\s*/, "")
    .replace(/^(?:\*\*|__)(.+?)(?:\*\*|__)$/, "$1")
    .trim();
}
