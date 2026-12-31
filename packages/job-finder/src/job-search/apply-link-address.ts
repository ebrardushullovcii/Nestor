import { isSpecificApplyUrl } from "@nestor/db/job-store";

const NON_SPECIFIC_QUERY_PARAMS = new Set([
  "campaign",
  "fbclid",
  "gclid",
  "ref",
  "ref_src",
  "referrer",
  "source",
  "trk",
]);

export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./u, "") || null;
  } catch {
    return null;
  }
}

const GENERIC_JOBS_INDEX_SEGMENTS = new Set([
  "all",
  "all-jobs",
  "all-roles",
  "apply",
  "application",
  "applications",
  "board",
  "career",
  "careers",
  "current-openings",
  "de",
  "en",
  "en-gb",
  "en-us",
  "eu",
  "fr",
  "hiring",
  "home",
  "index",
  "job",
  "job-board",
  "job-search",
  "jobs",
  "join",
  "join-us",
  "list",
  "open-positions",
  "open-roles",
  "openings",
  "opportunities",
  "positions",
  "postings",
  "roles",
  "search",
  "search-jobs",
  "uk",
  "us",
  "vacancies",
  "work",
]);

export function isGenericJobsIndexUrl(url: string): boolean {
  if (!isSpecificApplyUrl(url)) return true;
  const parsed = URL.parse(url.trim());
  if (!parsed) return true;
  const hasSpecificParam =
    parsed.search.length > 1 &&
    [...parsed.searchParams.keys()].some((key) => {
      const lower = key.toLowerCase();
      return !NON_SPECIFIC_QUERY_PARAMS.has(lower) && !lower.startsWith("utm_");
    });
  if (hasSpecificParam) return false;
  const segments = parsed.pathname.toLowerCase().split("/").filter(Boolean);
  return (
    segments.length === 0 ||
    segments.every((segment) => GENERIC_JOBS_INDEX_SEGMENTS.has(segment))
  );
}
