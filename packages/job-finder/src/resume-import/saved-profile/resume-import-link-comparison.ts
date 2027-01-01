import type { CandidateProfile } from "@nestor/contracts";

export function savedProfileLinkUrls(profile: CandidateProfile): Set<string> {
  const urls = [
    ...profile.links.map((entry) => entry.url),
    profile.githubUrl,
    profile.linkedinUrl,
    profile.portfolioUrl,
    profile.personalWebsiteUrl,
  ]
    .map((entry) => normalizeLinkForComparison(entry))
    .filter((entry): entry is string => Boolean(entry));
  return new Set(urls);
}

export function normalizeLinkForComparison(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) {
    return null;
  }
  return trimmed
    .replace(/^https?:\/\//u, "")
    .replace(/^www\./u, "")
    .replace(/\/+$/u, "");
}
