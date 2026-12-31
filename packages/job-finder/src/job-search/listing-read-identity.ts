import type { JobDetail, JobPosting } from "@nestor/contracts";
import { isSpecificApplyUrl } from "@nestor/db/job-store";

export function normalizeListingUrlKey(
  value: string | null | undefined,
): string | null {
  if (!value?.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    const pathname = parsed.pathname.replace(/\/+$/u, "") || "/";
    const hash = parsed.hash.length > 1 ? parsed.hash : "";
    return `${parsed.origin.toLowerCase()}${pathname}${parsed.search}${hash}`;
  } catch {
    return value.trim().replace(/\/+$/u, "");
  }
}

export function listingIdentity(job: JobDetail) {
  const knownListingUrlKeys = new Set(
    [job.url, ...job.sightings.map((entry) => entry.url)]
      .map(normalizeListingUrlKey)
      .filter((key): key is string => Boolean(key)),
  );
  const knownSpecificApplyUrlKeys = new Set(
    [job.applyUrl, ...job.sightings.map((entry) => entry.applyUrl)]
      .filter((url): url is string => Boolean(url && isSpecificApplyUrl(url)))
      .map(normalizeListingUrlKey)
      .filter((key): key is string => Boolean(key)),
  );
  const matchesKnownUrl = (candidate: JobPosting) => {
    const canonicalKey = normalizeListingUrlKey(candidate.canonicalUrl);
    const specificApplyKey =
      candidate.applicationUrl && isSpecificApplyUrl(candidate.applicationUrl)
        ? normalizeListingUrlKey(candidate.applicationUrl)
        : null;
    return Boolean(
      (canonicalKey &&
        (knownListingUrlKeys.has(canonicalKey) ||
          knownSpecificApplyUrlKeys.has(canonicalKey))) ||
      (specificApplyKey &&
        (knownSpecificApplyUrlKeys.has(specificApplyKey) ||
          knownListingUrlKeys.has(specificApplyKey))),
    );
  };
  return { knownListingUrlKeys, knownSpecificApplyUrlKeys, matchesKnownUrl };
}

export function findLast<T>(
  items: readonly T[],
  predicate: (item: T) => boolean,
): T | undefined {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (predicate(item)) return item;
  }
  return undefined;
}
