import { normalizeFactText } from "./profile-edit-review";

export function trimNonEmptyString(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function extractRequestUrls(request: string): string[] {
  return [...request.matchAll(/https?:\/\/[^\s)]+/gi)]
    .map((match) => match[0]?.replace(/[.,!?]+$/g, "") ?? "")
    .filter((value) => value.length > 0);
}

export type IdentityUrlField =
  | "githubUrl"
  | "linkedinUrl"
  | "portfolioUrl"
  | "personalWebsiteUrl";

export function inferIdentityUrlField(
  request: string,
  url: string,
): IdentityUrlField | null {
  const normalized = normalizeFactText(request);

  if (/github\.com/i.test(url)) {
    return "githubUrl";
  }

  if (/linkedin\.com/i.test(url)) {
    return "linkedinUrl";
  }

  if (
    /(behance\.net|dribbble\.com|artstation\.com|adobe\.com\/portfolio)/i.test(
      url,
    )
  ) {
    return "portfolioUrl";
  }

  if (/\bportfolio\b|\bshowcase\b/.test(normalized)) {
    return "portfolioUrl";
  }

  if (
    /\b(personal website|website|site|homepage|personal page)\b/.test(
      normalized,
    )
  ) {
    return "personalWebsiteUrl";
  }

  return null;
}

export function formatIdentityFieldLabel(
  field:
    | IdentityUrlField
    | "timeZone"
    | "requiresVisaSponsorship"
    | "remoteEligible",
): string {
  switch (field) {
    case "githubUrl":
      return "GitHub URL";
    case "linkedinUrl":
      return "LinkedIn URL";
    case "portfolioUrl":
      return "portfolio URL";
    case "personalWebsiteUrl":
      return "personal website";
    case "timeZone":
      return "time zone";
    case "requiresVisaSponsorship":
      return "visa sponsorship preference";
    case "remoteEligible":
      return "remote eligibility";
  }
}

export function looksLikeExplicitAnswer(request: string): boolean {
  const normalized = request.trim().toLowerCase();

  if (normalized.length === 0) {
    return false;
  }

  return (
    normalized.includes(":") ||
    /^set\b/.test(normalized) ||
    /^update\b/.test(normalized) ||
    /^change\b/.test(normalized) ||
    /^make\b/.test(normalized) ||
    /^use\b/.test(normalized) ||
    /^mark\b/.test(normalized) ||
    /^it should be\b/.test(normalized) ||
    /^this should be\b/.test(normalized) ||
    /^my .* should be\b/.test(normalized)
  );
}

export function sanitizeDerivedDetail(
  value: string | null | undefined,
): string | null {
  return trimNonEmptyString(value);
}

export function deriveRequestedDetail(request: string): string | null {
  const colonIndex = request.indexOf(":");

  if (colonIndex >= 0) {
    return sanitizeDerivedDetail(request.slice(colonIndex + 1));
  }

  const quoted = request.match(/["“](.+?)["”]/);

  if (quoted) {
    return sanitizeDerivedDetail(quoted[1] ?? "");
  }

  const explicitAssignmentMatch = request.match(
    /\b(?:to|as|should be|use)\s+(.+)$/i,
  );

  return explicitAssignmentMatch
    ? sanitizeDerivedDetail(explicitAssignmentMatch[1] ?? "")
    : null;
}
