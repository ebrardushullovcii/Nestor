import type {
  CandidateLinkKind,
  CandidateProfile,
  JobSearchPreferences,
} from "@nestor/contracts";
import {
  cleanLine,
  extractAllUrls,
  isLikelyPersonalWebsiteUrl,
  uniqueStrings,
} from "../utils";

export function inferTimeZoneFromLocation(
  location: string | null,
): string | null {
  if (!location) {
    return null;
  }

  const normalizedLocation = location.toLowerCase();
  const knownMappings: Array<[RegExp, string]> = [
    [/prishtina|kosovo/, "Europe/Belgrade"],
    [/london|united kingdom|uk\b|england/, "Europe/London"],
    [/new york/, "America/New_York"],
    [/berlin|germany/, "Europe/Berlin"],
    [/paris|france/, "Europe/Paris"],
    [/toronto/, "America/Toronto"],
    [/zurich|switzerland/, "Europe/Zurich"],
    [/sydney|melbourne/, "Australia/Sydney"],
    [/tokyo|japan/, "Asia/Tokyo"],
    [/mumbai|delhi|bangalore|india/, "Asia/Kolkata"],
    [/sao paulo/, "America/Sao_Paulo"],
    [/singapore/, "Asia/Singapore"],
    [/hong kong/, "Asia/Hong_Kong"],
    [/dubai|uae/, "Asia/Dubai"],
    [/tel aviv|israel/, "Asia/Jerusalem"],
    [/amsterdam|netherlands/, "Europe/Amsterdam"],
    [/stockholm|sweden/, "Europe/Stockholm"],
    [/oslo|norway/, "Europe/Oslo"],
    [/copenhagen|denmark/, "Europe/Copenhagen"],
    [/helsinki|finland/, "Europe/Helsinki"],
  ];

  for (const [pattern, timeZone] of knownMappings) {
    if (pattern.test(normalizedLocation)) {
      return timeZone;
    }
  }

  return null;
}

export function inferSalaryCurrencyFromLocation(
  location: string | null,
): string | null {
  if (!location) {
    return null;
  }

  const normalizedLocation = location.toLowerCase();
  const knownMappings: Array<[RegExp, string]> = [
    [
      /prishtina|kosovo|germany|berlin|france|paris|spain|italy|netherlands|belgium|austria|portugal|finland|ireland|greece/,
      "EUR",
    ],
    [/london|united kingdom|uk\b|england/, "GBP"],
    [/switzerland|zurich|geneva/, "CHF"],
    [/toronto|canada/, "CAD"],
    [/new york|usa|united states/, "USD"],
    [/sydney|melbourne|australia/, "AUD"],
    [/tokyo|japan/, "JPY"],
    [/mumbai|delhi|bangalore|india/, "INR"],
    [/sao paulo|brazil/, "BRL"],
    [/singapore/, "SGD"],
    [/hong kong/, "HKD"],
    [/dubai|uae/, "AED"],
    [/tel aviv|israel/, "ILS"],
  ];

  for (const [pattern, currency] of knownMappings) {
    if (pattern.test(normalizedLocation)) {
      return currency;
    }
  }

  return null;
}

export function inferProfessionalSummary(
  summary: string | null,
  headline: string | null,
  skills: readonly string[],
) {
  const firstSentence =
    cleanLine(summary?.split(/(?<=[.!?])\s+/)[0] ?? "") || null;

  return {
    shortValueProposition: firstSentence,
    fullSummary: summary,
    careerThemes: uniqueStrings([headline ?? "", ...skills.slice(0, 3)]),
    leadershipSummary: null,
    domainFocusSummary: null,
    strengths: uniqueStrings(skills.slice(0, 5)),
  };
}

export function inferLinkKind(url: string): CandidateLinkKind {
  if (/linkedin\.com/i.test(url)) {
    return "linkedin";
  }

  if (/github\.com/i.test(url)) {
    return "github";
  }

  if (
    /(behance\.net|dribbble\.com|artstation\.com|adobe\.com\/portfolio)/i.test(
      url,
    )
  ) {
    return "portfolio";
  }

  if (
    /(gitlab\.com|bitbucket\.org)/i.test(url) ||
    /\/(?:repo|repository|tree|blob)\//i.test(url)
  ) {
    return "repository";
  }

  if (/\/(?:case[-_ ]study|case[-_ ]studies|work\/)/i.test(url)) {
    return "case_study";
  }

  if (/(portfolio|showcase|projects|my[-_ ]work)/i.test(url)) {
    return "portfolio";
  }

  if (/website|site/i.test(url)) {
    return "website";
  }

  return "other";
}

export function inferLinkLabel(url: string): string {
  if (/linkedin\.com/i.test(url)) {
    return "LinkedIn";
  }

  if (/github\.com/i.test(url)) {
    return "GitHub";
  }

  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return "Website";
  }
}

export function inferLinks(resumeText: string) {
  return extractAllUrls(resumeText).map((url) => ({
    label: inferLinkLabel(url),
    url,
    kind: inferLinkKind(url),
  }));
}

export function inferLocations(
  currentLocation: string | null,
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
): string[] {
  if (currentLocation) {
    return uniqueStrings([currentLocation]);
  }

  if (profile.locations.length > 0) {
    return uniqueStrings(profile.locations);
  }

  if (searchPreferences.locations.length > 0) {
    return uniqueStrings(searchPreferences.locations);
  }

  return profile.currentLocation
    ? uniqueStrings([profile.currentLocation])
    : [];
}

export function inferGithubUrl(resumeText: string): string | null {
  const match = extractAllUrls(resumeText).find((url) =>
    /^https?:\/\/(?:www\.)?github\.com\/[A-Za-z0-9_-]+\/?$/i.test(url),
  );
  if (match) {
    try {
      const url = new URL(match);
      const pathParts = url.pathname.split("/").filter(Boolean);
      if (pathParts.length === 1) {
        return match.replace(/\/$/, "");
      }
    } catch {
      // Ignore URL parsing errors
    }
  }
  return null;
}

export function inferPersonalWebsiteUrl(resumeText: string): string | null {
  return (
    extractAllUrls(resumeText).find((url) => isLikelyPersonalWebsiteUrl(url)) ??
    null
  );
}
