import { dateRangePattern } from "../constants";
import { cleanLine, isBulletLine, normalizeLocationLabel } from "../utils";
import {
  looksLikeRoleTitle,
  stripMarkdownEmphasis,
  cleanCompanyName,
  normalizeHeadlineText,
  isLocationOnlyLine,
} from "./experience-header-text";

export function parseDateRange(line: string) {
  const match = line.match(dateRangePattern);

  if (!match) {
    return { startDate: null, endDate: null, isCurrent: false };
  }

  const startDate = match[1] ?? null;
  const rawEndDate = match[2] ?? null;
  const isCurrent = rawEndDate
    ? /current|present|ongoing|now/i.test(rawEndDate)
    : false;

  return { startDate, endDate: isCurrent ? null : rawEndDate, isCurrent };
}

export function looksLikeInlineLocation(value: string): boolean {
  return /^[A-Z][A-Z\s.'-]+,\s*[A-Z][A-Z\s.'-]+$/i.test(value);
}

function extractLeadingInlineLocation(value: string): {
  location: string | null;
  remainder: string;
} | null {
  const cleaned = cleanLine(value.replace(/\s*[.]+\s*$/g, ""));
  const match = cleaned.match(
    /^([A-Z][A-Z\s.'-]+,\s*[A-Z][A-Z\s.'-]+)\s+(.+)$/i,
  );

  if (!match) {
    return null;
  }

  const location = normalizeLocationLabel(match[1] ?? null);
  const remainder = cleanLine(match[2] ?? "");

  if (!location || !remainder) {
    return null;
  }

  return { location, remainder };
}

export function extractTrailingRoleTitle(value: string): {
  title: string;
  prefix: string;
  location: string | null;
} | null {
  const leadingLocation = extractLeadingInlineLocation(value);
  const cleaned = cleanLine(leadingLocation?.remainder ?? value);

  if (!leadingLocation && !hasPollutedTitleSignals(cleaned)) {
    return null;
  }

  const tokens = cleaned.split(/\s+/).filter(Boolean);
  let best: { title: string; prefix: string; location: string | null } | null =
    null;

  for (
    let start = Math.max(0, tokens.length - 8);
    start < tokens.length;
    start += 1
  ) {
    const candidate = cleanLine(tokens.slice(start).join(" "));
    const normalizedCandidate = normalizeHeadlineText(candidate);

    if (!candidate || candidate.length > 72 || /[,:]/.test(candidate)) {
      continue;
    }

    if (!looksLikeRoleTitle(normalizedCandidate)) {
      continue;
    }

    best = {
      title: normalizedCandidate,
      prefix: cleanLine(tokens.slice(0, start).join(" ")),
      location: leadingLocation?.location ?? null,
    };
  }

  return best;
}

export function hasPollutedTitleSignals(value: string): boolean {
  const cleaned = cleanLine(value);

  return (
    cleaned.length > 72 ||
    /[,:]/.test(cleaned) ||
    /\d/.test(cleaned) ||
    /%/.test(cleaned) ||
    /\.\./.test(cleaned) ||
    looksLikeInlineLocation(cleaned)
  );
}

function stripTrailingCompanyTenureDates(line: string): string {
  return cleanLine(
    stripMarkdownEmphasis(line)
      .replace(
        new RegExp(`\\s*\\(\\s*${dateRangePattern.source}\\s*\\)\\s*$`, "i"),
        "",
      )
      .replace(
        new RegExp(`\\s*[|·•–—-]\\s*${dateRangePattern.source}\\s*$`, "i"),
        "",
      ),
  );
}

export function isCompanyMarkerLine(line: string): boolean {
  if (isBulletLine(line)) return false;
  const cleaned = cleanLine(
    stripTrailingCompanyTenureDates(line).replace(/^[^A-Za-z0-9]+/, ""),
  );
  if (!cleaned || /[.!?]$/.test(cleaned)) {
    return false;
  }
  if (looksLikeRoleTitle(cleaned.split(/\s+[–—-]\s+|,/)[0] ?? "")) return false;
  if (
    /^[A-Za-z0-9&.'()/-]+(?:\s+[A-Za-z0-9&.'()/-]+)*\s*[–—|-]\s*[A-Z][A-Za-z\s.'-]+,\s*[A-Z][A-Za-z\s.'-]+$/.test(
      cleaned,
    )
  ) {
    return true;
  }
  if (isLocationOnlyLine(cleaned)) {
    return false;
  }
  const commaParts = cleaned
    .split(",")
    .map((part) => cleanLine(part))
    .filter(Boolean);
  if (commaParts.length === 3) {
    const companyCandidate = commaParts[0] ?? "";
    const locationCandidate = commaParts.slice(1).join(", ");
    return (
      companyCandidate.length > 0 &&
      companyCandidate.split(/\s+/).length <= 6 &&
      !looksLikeRoleTitle(companyCandidate) &&
      !isLocationOnlyLine(companyCandidate) &&
      isLocationOnlyLine(locationCandidate)
    );
  }
  return false;
}

export function isCompanyTenureHeaderLine(
  line: string,
  nextLine: string | undefined,
): boolean {
  if (!nextLine || !dateRangePattern.test(line)) {
    return false;
  }
  const withoutDates = stripTrailingCompanyTenureDates(line);
  if (
    !withoutDates ||
    withoutDates === cleanLine(stripMarkdownEmphasis(line))
  ) {
    return false;
  }
  return (
    isCompanyMarkerLine(withoutDates) &&
    dateRangePattern.test(nextLine) &&
    looksLikeRoleTitle(nextLine.replace(dateRangePattern, ""))
  );
}

export function parseCompanyMarker(line: string) {
  const cleaned = cleanLine(
    stripTrailingCompanyTenureDates(line).replace(/^[^A-Za-z0-9]+/, ""),
  );
  const match = cleaned.match(
    /^([A-Za-z0-9&.'()/-]+(?:\s+[A-Za-z0-9&.'()/-]+)*)\s*[–—|-]\s*([A-Z][A-Za-z\s.'-]+,\s*[A-Z][A-Za-z\s.'-]+)$/,
  );

  if (match) {
    return {
      companyName: cleanCompanyName(match[1] ?? "") || null,
      location: normalizeLocationLabel(match[2] ?? null),
    };
  }

  const commaParts = cleaned
    .split(",")
    .map((part) => cleanLine(part))
    .filter(Boolean);
  if (commaParts.length >= 3) {
    const locationCandidate = commaParts.slice(1).join(", ");
    if (isLocationOnlyLine(locationCandidate)) {
      return {
        companyName: cleanCompanyName(commaParts[0] ?? "") || null,
        location: normalizeLocationLabel(locationCandidate),
      };
    }
  }

  return { companyName: null, location: null };
}
