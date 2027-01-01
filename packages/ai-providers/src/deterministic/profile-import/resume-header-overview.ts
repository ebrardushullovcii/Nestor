import {
  contactOrMetaPattern,
  headlineKeywordPattern,
  summarySectionAliases,
} from "../constants";
import {
  cleanLine,
  extractAllUrls,
  extractRegexMatch,
  findSectionBodyLinesByAliases,
  isResumeSectionHeading,
} from "../utils";
import { normalizeHeadlineText } from "../experience-import/experience-header-text";
import { trimTrailingContactFragments } from "./resume-header-location";

export function inferPhone(
  resumeText: string,
  existingPhone: string | null,
): string | null {
  const labeledMatch = resumeText.match(
    /Phone:\s*([^\n|·•●]+?)(?:\s+Email:|\s+Website:|\s+Address:|\s+Location:|$)/i,
  );

  if (labeledMatch?.[1]) {
    const cleaned = cleanLine(
      labeledMatch[1].replace(/\s*\((?:mobile|home|work)\)\s*$/i, ""),
    );

    if (cleaned) {
      return cleaned;
    }
  }

  return (
    extractRegexMatch(resumeText, /(\(?\+?\d[\d\s().-]{7,}\d\)?)/) ??
    existingPhone
  );
}

export function inferPortfolioUrl(
  resumeText: string,
  personalWebsiteUrl?: string | null,
): string | null {
  const trimmedPersonalWebsiteUrl = personalWebsiteUrl?.trim() ?? "";
  if (trimmedPersonalWebsiteUrl) {
    return trimmedPersonalWebsiteUrl;
  }

  const portfolioSignals = [
    "portfolio",
    "showcase",
    "projects",
    "website",
    "site",
    "github",
    "gitlab",
    "behance",
    "dribbble",
    "codepen",
  ];
  const excludedDomains = [
    "linkedin.com",
    "coursera.org",
    "udemy.com",
    "skillshare.com",
    "pluralsight.com",
    "indeed.com",
    "glassdoor.com",
    "monster.com",
    "ziprecruiter.com",
  ];

  return (
    extractAllUrls(resumeText).find((url) => {
      try {
        const parsedUrl = new URL(url);
        const hostname = parsedUrl.hostname.toLowerCase();
        const haystack = `${hostname}${parsedUrl.pathname}`.toLowerCase();

        if (
          excludedDomains.some(
            (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
          )
        ) {
          return false;
        }

        return portfolioSignals.some((signal) => haystack.includes(signal));
      } catch {
        return false;
      }
    }) ?? null
  );
}

function isHeadlineCandidate(line: string): boolean {
  const sanitized = trimTrailingContactFragments(line);

  return (
    !sanitized.includes("@") &&
    !/^https?:\/\//i.test(sanitized) &&
    !contactOrMetaPattern.test(sanitized) &&
    headlineKeywordPattern.test(sanitized) &&
    sanitized.length <= 72 &&
    sanitized.split(/\s+/).length <= 10
  );
}

type HeadlineExperience = {
  isCurrent: boolean;
  title: string | null;
};

export function inferHeadline(
  lines: readonly string[],
  experiences: readonly HeadlineExperience[],
): string | null {
  const firstSectionIndex = lines.findIndex((line) =>
    isResumeSectionHeading(line),
  );
  const headerLines =
    firstSectionIndex === -1
      ? lines.slice(0, 12)
      : lines.slice(0, firstSectionIndex);
  const headerCandidate = headerLines.find(isHeadlineCandidate);

  if (headerCandidate) {
    return normalizeHeadlineText(trimTrailingContactFragments(headerCandidate));
  }

  const primaryCurrentExperience =
    experiences.find(
      (experience) =>
        experience.isCurrent &&
        experience.title &&
        !/\b(?:consultant|part[ -]?time)\b/i.test(experience.title),
    ) ??
    experiences.find((experience) => experience.isCurrent && experience.title);
  const canonicalRoleTitle =
    primaryCurrentExperience?.title ??
    experiences.find((experience) => experience.title)?.title;

  return canonicalRoleTitle ? normalizeHeadlineText(canonicalRoleTitle) : null;
}

export function inferSummary(lines: readonly string[]): string | null {
  const aboutLines = findSectionBodyLinesByAliases(
    lines,
    summarySectionAliases,
  ).filter(
    (line) =>
      !/date of birth|nationality|phone|email|website|address/i.test(line) &&
      !/^https?:\/\//i.test(line),
  );

  if (aboutLines.length > 0) {
    return cleanLine(aboutLines.join(" "));
  }

  const firstSectionIndex = lines.findIndex((line) =>
    isResumeSectionHeading(line),
  );
  const fallbackSearchLines =
    firstSectionIndex === -1 ? lines : lines.slice(0, firstSectionIndex);
  const fallbackStartIndex = fallbackSearchLines.findIndex(
    (line) =>
      line.length >= 48 &&
      !line.includes("@") &&
      !/^https?:\/\//i.test(line) &&
      !/date of birth|nationality|phone|email|website|address/i.test(line) &&
      !isResumeSectionHeading(line),
  );

  if (fallbackStartIndex === -1) {
    return null;
  }

  const collectedLines = [fallbackSearchLines[fallbackStartIndex]!];

  for (const line of fallbackSearchLines.slice(
    fallbackStartIndex + 1,
    fallbackStartIndex + 4,
  )) {
    if (
      isResumeSectionHeading(line) ||
      line.includes("@") ||
      /^https?:\/\//i.test(line) ||
      /date of birth|nationality|phone|email|website|address/i.test(line)
    ) {
      break;
    }

    if (line.length < 24) {
      break;
    }

    collectedLines.push(line);
  }

  return cleanLine(collectedLines.join(" "));
}
