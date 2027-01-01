import { dateRangePattern } from "../constants";
import { cleanLine, isBulletLine, normalizeLocationLabel } from "../utils";
import { inferWorkModesFromText } from "./experience-role-evidence";
import {
  looksLikeRoleTitle,
  parseCompanyAndLocation,
  cleanCompanyName,
  isStandaloneTitle,
  looksLikeCompanyHeader,
  normalizeHeadlineText,
} from "./experience-header-text";
import {
  parseDateRange,
  looksLikeInlineLocation,
  extractTrailingRoleTitle,
  hasPollutedTitleSignals,
  isCompanyMarkerLine,
  isCompanyTenureHeaderLine,
  parseCompanyMarker,
} from "./experience-company-markers";

import { isLocationOnlyLine } from "./experience-entry-import";

export function parseExperienceHeader(
  line: string,
  dateSourceLine: string,
  companyContext: {
    companyName: string | null;
    location: string | null;
  } | null,
) {
  const dateRange = parseDateRange(dateSourceLine || line);
  const inlineDateMatch = line.match(dateRangePattern);
  const dateSourceMatch = dateSourceLine.match(dateRangePattern);
  const beforeDate = cleanLine(
    inlineDateMatch?.index !== undefined
      ? line.slice(0, inlineDateMatch.index).replace(/[|,()–—-]+\s*$/g, "")
      : line,
  );
  const afterDate = cleanLine(
    inlineDateMatch?.index !== undefined
      ? line
          .slice(inlineDateMatch.index + inlineDateMatch[0].length)
          .replace(/^\s*[|,()–—-]+\s*/g, "")
      : dateSourceMatch?.index !== undefined
        ? dateSourceLine
            .slice(dateSourceMatch.index + dateSourceMatch[0].length)
            .replace(/^\s*[|,()–—-]+\s*/g, "")
        : "",
  );
  const trailingLocationMatch = line.match(
    /[|,–—-]+\s*([A-Z][A-Z\s.'-]+,\s*[A-Z][A-Z\s.'-]+)\s*$/i,
  );
  const inferredLocation =
    (looksLikeInlineLocation(afterDate)
      ? normalizeLocationLabel(afterDate)
      : null) ??
    (/^remote$/i.test(afterDate) ? normalizeLocationLabel(afterDate) : null) ??
    normalizeLocationLabel(trailingLocationMatch?.[1] ?? null) ??
    companyContext?.location ??
    null;
  const workMode = inferWorkModesFromText(
    [line, dateSourceLine, inferredLocation ?? ""].join(" "),
  );
  const beforeParts = beforeDate
    .split(/\s+[–—-]\s+/)
    .map((part) => cleanLine(part))
    .filter(Boolean);

  if (beforeParts.length >= 2) {
    const trailingPart = beforeParts[beforeParts.length - 1] ?? "";
    const precedingPart = beforeParts[beforeParts.length - 2] ?? "";
    const trailingRole = extractTrailingRoleTitle(precedingPart);

    if (
      beforeParts.length >= 3 &&
      trailingRole &&
      !looksLikeRoleTitle(trailingPart)
    ) {
      const companyAndLocation = parseCompanyAndLocation(trailingPart);

      return {
        dateRange,
        workMode,
        companyName:
          companyAndLocation.companyName ?? companyContext?.companyName ?? null,
        location:
          companyAndLocation.location ??
          trailingRole.location ??
          inferredLocation,
        title: trailingRole.title,
      };
    }

    const first = beforeParts[0] ?? "";
    const remainder = cleanLine(beforeParts.slice(1).join(" - ")) || null;
    const companyFirst =
      !looksLikeRoleTitle(first) && looksLikeRoleTitle(remainder ?? "");
    const titleFirst =
      looksLikeRoleTitle(first) && !looksLikeRoleTitle(remainder ?? "");

    if (companyFirst) {
      const companyAndLocation = parseCompanyAndLocation(first);
      const repairedRemainder = extractTrailingRoleTitle(remainder ?? "");

      return {
        dateRange,
        workMode,
        companyName:
          companyAndLocation.companyName ?? companyContext?.companyName ?? null,
        location:
          companyAndLocation.location ??
          repairedRemainder?.location ??
          inferredLocation,
        title:
          repairedRemainder?.title ??
          (remainder ? normalizeHeadlineText(remainder) : null),
      };
    }

    if (titleFirst) {
      const companyAndLocation = parseCompanyAndLocation(remainder ?? "");

      return {
        dateRange,
        workMode,
        companyName:
          companyAndLocation.companyName ?? companyContext?.companyName ?? null,
        location: companyAndLocation.location ?? inferredLocation,
        title: normalizeHeadlineText(first) || null,
      };
    }

    const title = normalizeHeadlineText(beforeParts[0] ?? "") || null;
    const companyName =
      cleanCompanyName(beforeParts.slice(1).join(" - ")) ||
      companyContext?.companyName ||
      null;
    const repairedTitle = extractTrailingRoleTitle(beforeDate);

    return {
      dateRange,
      workMode,
      companyName,
      location: repairedTitle?.location ?? inferredLocation,
      title:
        title && !hasPollutedTitleSignals(title)
          ? title
          : (repairedTitle?.title ?? title),
    };
  }

  const combinedRole = beforeDate.match(
    /^(.+?)\s+at\s+(.+)$|^([^,]+),\s*(.+)$/i,
  );
  if (
    combinedRole &&
    (combinedRole[1] !== undefined ||
      (looksLikeRoleTitle(combinedRole[3] ?? "") &&
        (!companyContext ||
          /\b(?:Inc|LLC|Ltd|GmbH|Corp|Co|University|College|Company|Corporation)\b/i.test(
            combinedRole[4] ?? "",
          ))))
  ) {
    const employer = parseCompanyAndLocation(
      combinedRole[2] ?? combinedRole[4] ?? "",
    );
    return {
      dateRange,
      workMode,
      companyName: employer.companyName,
      location: employer.location ?? inferredLocation,
      title: normalizeHeadlineText(combinedRole[1] ?? combinedRole[3] ?? ""),
    };
  }
  if (companyContext) {
    const repairedTitle = extractTrailingRoleTitle(beforeDate);

    return {
      dateRange,
      workMode,
      companyName: companyContext.companyName,
      location: repairedTitle?.location ?? companyContext.location,
      title:
        repairedTitle?.title ??
        (beforeDate ? normalizeHeadlineText(beforeDate) : null),
    };
  }

  const repairedTitle = extractTrailingRoleTitle(beforeDate);

  return {
    dateRange,
    workMode,
    companyName: null,
    location: repairedTitle?.location ?? inferredLocation,
    title:
      repairedTitle?.title ??
      (beforeDate ? normalizeHeadlineText(beforeDate) : null),
  };
}

function looksLikeStandaloneLocationHeader(value: string): boolean {
  const cleaned = cleanLine(value.replace(/^[-|,]+\s*/, ""));

  return (
    /^(?:remote|hybrid|onsite|on-site)$/i.test(cleaned) ||
    looksLikeInlineLocation(cleaned)
  );
}

function findExperienceHeaderStart(
  lines: readonly string[],
  dateLineIndex: number,
): number {
  const dateLine = cleanLine(lines[dateLineIndex] ?? "");
  const dateMatch = dateLine.match(dateRangePattern);
  const inlinePrefix = cleanLine(
    dateMatch?.index === undefined ? "" : dateLine.slice(0, dateMatch.index),
  ).replace(/[|,()–—-]+\s*$/g, "");

  if (inlinePrefix) {
    const previous = cleanLine(lines[dateLineIndex - 1] ?? "");
    return isCompanyMarkerLine(previous) ? dateLineIndex - 1 : dateLineIndex;
  }

  const previous = cleanLine(lines[dateLineIndex - 1] ?? "");
  const twoBack = cleanLine(lines[dateLineIndex - 2] ?? "");
  const threeBack = cleanLine(lines[dateLineIndex - 3] ?? "");

  // A short role line followed by an employer and its city is a dated
  // record even when the occupation is outside the parser's vocabulary.
  if (
    previous.split(",").length >= 3 &&
    twoBack &&
    twoBack.length <= 80 &&
    !isBulletLine(twoBack) &&
    !dateRangePattern.test(twoBack) &&
    !isLocationOnlyLine(twoBack) &&
    !/[.!?;:]$/.test(twoBack)
  )
    return dateLineIndex - 2;

  if (
    looksLikeStandaloneLocationHeader(previous) &&
    ((looksLikeRoleTitle(twoBack) && looksLikeCompanyHeader(threeBack)) ||
      (looksLikeCompanyHeader(twoBack) && looksLikeRoleTitle(threeBack)))
  ) {
    return dateLineIndex - 3;
  }

  if (
    looksLikeRoleTitle(previous) &&
    (isCompanyMarkerLine(twoBack) || looksLikeCompanyHeader(twoBack))
  ) {
    return dateLineIndex - 2;
  }

  if (looksLikeCompanyHeader(previous) && looksLikeRoleTitle(twoBack)) {
    return dateLineIndex - 2;
  }

  if (
    previous &&
    (looksLikeRoleTitle(previous) ||
      isCompanyMarkerLine(previous) ||
      /\s+[–—-]\s+/.test(previous))
  ) {
    return dateLineIndex - 1;
  }

  return dateLineIndex;
}

export function splitExperienceBlocks(lines: readonly string[]): string[][] {
  const dateLineIndexes = lines.flatMap((line, index) =>
    dateRangePattern.test(line) &&
    !isCompanyTenureHeaderLine(line, lines[index + 1])
      ? [index]
      : [],
  );
  const headerStarts = dateLineIndexes.map((dateLineIndex) =>
    Math.max(0, findExperienceHeaderStart(lines, dateLineIndex)),
  );

  return dateLineIndexes.map((dateLineIndex, index) => {
    const startIndex = headerStarts[index] ?? dateLineIndex;
    const endIndex = headerStarts[index + 1] ?? lines.length;
    return lines.slice(startIndex, endIndex);
  });
}

export function parseStackedExperienceHeader(
  headerLines: readonly string[],
  dateLine: string,
) {
  const normalizedHeaderLines = headerLines.map(cleanLine).filter(Boolean);
  if (
    normalizedHeaderLines.length === 2 &&
    (normalizedHeaderLines[1]?.split(",").length ?? 0) >= 3
  ) {
    const employer = parseCompanyAndLocation(normalizedHeaderLines[1] ?? "");
    if (employer.companyName && employer.location)
      return parseExperienceHeader(
        normalizedHeaderLines[0] ?? "",
        dateLine,
        employer,
      );
  }
  const trailingLocation = looksLikeStandaloneLocationHeader(
    normalizedHeaderLines.at(-1) ?? "",
  )
    ? normalizeLocationLabel(normalizedHeaderLines.at(-1) ?? null)
    : null;
  const identityLines = trailingLocation
    ? normalizedHeaderLines.slice(0, -1)
    : normalizedHeaderLines;

  if (identityLines.length < 2) {
    return null;
  }

  let roleIndex = identityLines.findIndex(isStandaloneTitle);
  if (roleIndex === -1) {
    roleIndex = identityLines.findIndex(looksLikeRoleTitle);
  }

  if (roleIndex === -1) {
    return null;
  }

  const companyIndex = identityLines.findIndex(
    (line, index) =>
      index !== roleIndex &&
      (isCompanyMarkerLine(line) || looksLikeCompanyHeader(line)),
  );

  if (companyIndex === -1) {
    return null;
  }

  const companyLine = identityLines[companyIndex] ?? "";
  const companyContext = isCompanyMarkerLine(companyLine)
    ? parseCompanyMarker(companyLine)
    : {
        companyName: cleanCompanyName(companyLine) || null,
        location: trailingLocation,
      };

  return parseExperienceHeader(identityLines[roleIndex] ?? dateLine, dateLine, {
    companyName: companyContext.companyName,
    location: trailingLocation ?? companyContext.location,
  });
}
