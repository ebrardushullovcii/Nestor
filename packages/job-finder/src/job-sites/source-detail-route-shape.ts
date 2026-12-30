import {
  isAuthOrAccountRoutePath,
  isApplicationRoutePath,
} from "./source-route-reuse";

export const TRAILING_PATTERN_PUNCTUATION = /[.,;:!?)\]"']+$/u;

const BROAD_HUB_ROUTE_SEGMENTS = new Set([
  "category",
  "categories",
  "collection",
  "collections",
  "location",
  "locations",
  "company",
  "companies",
  "employer",
  "employers",
  "department",
  "departments",
  "team",
  "teams",
  "tag",
  "tags",
  "skill",
  "skills",
  "topic",
  "topics",
  "hub",
  "hubs",
  "directory",
  "directories",
  "browse",
  "explore",
  "blog",
  "articles",
  "news",
  "help",
  "faq",
  "about",
  "pricing",
  "contact",
  "privacy",
  "terms",
  "remote-jobs",
]);

const BROAD_LISTING_LEAF_SEGMENTS = new Set([
  "remote",
  "remote-jobs",
  "hybrid",
  "onsite",
  "all",
  "featured",
  "latest",
  "recent",
  "new",
  "trending",
  "popular",
  "browse",
  "categories",
  "category",
  "locations",
  "location",
  "companies",
  "company",
  "departments",
  "department",
  "teams",
  "team",
  "tags",
  "tag",
  "skills",
  "skill",
  "collections",
  "collection",
  "search",
  "filter",
  "filters",
  "results",
]);

const BROAD_FACET_PLACEHOLDERS = new Set([
  "category",
  "categories",
  "location",
  "locations",
  "country",
  "city",
  "region",
  "tag",
  "tags",
  "skill",
  "skills",
  "department",
  "team",
  "company",
  "company-slug",
  "employer",
  "page",
  "filter",
  "query",
  "locale",
  "lang",
  "language",
  "topic",
  "collection",
  "hub",
]);

const JOB_DETAIL_NAMESPACE_SEGMENTS = new Set([
  "job",
  "jobs",
  "opening",
  "openings",
  "position",
  "positions",
  "role",
  "roles",
  "vacancy",
  "vacancies",
  "offer",
  "offers",
  "posting",
  "postings",
  "listing",
  "listings",
  "career",
  "careers",
  "at",
  "view",
  "detail",
  "details",
]);

const STATIC_DETAIL_SUBSEGMENTS = new Set([
  "view",
  "detail",
  "details",
  "job",
  "jobs",
  "listing",
  "listings",
  "posting",
  "postings",
  "opening",
  "openings",
  "position",
  "positions",
  "role",
  "roles",
  "vacancy",
  "vacancies",
  "en",
  "de",
  "fr",
  "es",
  "pt",
  "us",
  "eu",
  "uk",
]);

function cleanDetailSegmentToken(raw: string): string {
  return raw.trim().replace(TRAILING_PATTERN_PUNCTUATION, "").trim();
}

function isBroadHubOrCategoryPath(segments: readonly string[]): boolean {
  if (segments.length === 0) {
    return true;
  }
  const lower = segments.map((segment) => segment.toLowerCase());
  const first = lower[0]!;
  // A 2-segment path under a hub/category/editorial namespace (e.g. /categories/{slug},
  // /locations/{slug}, /companies/{slug}, /blog/{slug}) is a directory or hub page,
  // whereas deeper paths containing a job-detail segment (e.g. /companies/{slug}/jobs/{id})
  // are valid job detail patterns.
  if (segments.length === 2 && BROAD_HUB_ROUTE_SEGMENTS.has(first)) {
    return true;
  }
  if (
    segments.length >= 2 &&
    BROAD_HUB_ROUTE_SEGMENTS.has(first) &&
    !lower
      .slice(1)
      .some((segment) => JOB_DETAIL_NAMESPACE_SEGMENTS.has(segment))
  ) {
    return true;
  }
  // A path like /jobs/category/{slug} or /jobs/location/{slug} is a filtered listing hub.
  const hasHubMidSegment = lower
    .slice(1, -1)
    .some((segment) => BROAD_HUB_ROUTE_SEGMENTS.has(segment));
  if (
    hasHubMidSegment &&
    !lower
      .slice(2)
      .some((segment) => JOB_DETAIL_NAMESPACE_SEGMENTS.has(segment))
  ) {
    return true;
  }
  return false;
}

export function isBroadFacetOnlyDetailPattern(pattern: string): boolean {
  const segments = pattern.split("/").filter(Boolean);
  if (segments.length !== 2) {
    return false;
  }
  const leaf = segments[1]!;
  if (!/^\{[^{}]+\}$/u.test(leaf)) {
    return false;
  }
  const placeholderName = leaf.slice(1, -1).trim().toLowerCase();
  return BROAD_FACET_PLACEHOLDERS.has(placeholderName);
}

export function normalizeDetailPatternPath(rawPath: string): string | null {
  const cleaned = rawPath
    .trim()
    .split(/[?#]/u)[0]!
    .replace(TRAILING_PATTERN_PUNCTUATION, "")
    .replace(/\/+$/u, "")
    .replace(TRAILING_PATTERN_PUNCTUATION, "");
  if (!cleaned.startsWith("/") || cleaned === "/") {
    return null;
  }
  const normalizedSegments: string[] = [];
  for (const rawSegment of cleaned.split("/").filter(Boolean)) {
    const segment = cleanDetailSegmentToken(rawSegment);
    if (!segment) {
      continue;
    }
    if (/^<[^<>]+>$/u.test(segment)) {
      const inner = cleanDetailSegmentToken(segment.slice(1, -1));
      if (!inner) return null;
      normalizedSegments.push(`{${inner}}`);
      continue;
    }
    if (/^\{[^{}]+\}$/u.test(segment)) {
      const inner = cleanDetailSegmentToken(segment.slice(1, -1));
      if (!inner) return null;
      normalizedSegments.push(`{${inner}}`);
      continue;
    }
    if (/^:[A-Za-z0-9._-]+$/u.test(segment)) {
      const inner = cleanDetailSegmentToken(segment.slice(1));
      if (!inner) return null;
      normalizedSegments.push(`{${inner}}`);
      continue;
    }
    normalizedSegments.push(segment);
  }
  if (normalizedSegments.length < 2) {
    return null;
  }
  const normalizedPath = `/${normalizedSegments.join("/")}`;
  const lowerPath = normalizedPath.toLowerCase();
  if (
    isAuthOrAccountRoutePath(lowerPath) ||
    isApplicationRoutePath(lowerPath) ||
    /(^|\/)(?:404|not-found|search|filter|filters|api)(?:\/|$)/u.test(
      lowerPath,
    ) ||
    /\.(?:json|xml|rss|txt|css|js|png|jpg|svg)$/iu.test(lowerPath) ||
    isBroadHubOrCategoryPath(normalizedSegments)
  ) {
    return null;
  }
  return normalizedPath;
}

export function detailPatternShapeKey(pattern: string): string {
  return pattern
    .replace(/\/+$/u, "")
    .split("/")
    .filter(Boolean)
    .map((segment) =>
      /^\{[^{}]+\}$/u.test(segment) ? "*" : segment.toLowerCase(),
    )
    .join("/");
}

export function generalizeConcreteDetailPathname(
  pathname: string,
): string | null {
  const cleanedPathname = pathname
    .trim()
    .replace(TRAILING_PATTERN_PUNCTUATION, "")
    .replace(/\/+$/u, "");
  const segments = cleanedPathname.split("/").filter(Boolean);
  if (segments.length < 2) {
    return null;
  }
  const lowerPath = cleanedPathname.toLowerCase();
  const leafLower = segments.at(-1)?.toLowerCase() ?? "";
  if (
    isAuthOrAccountRoutePath(lowerPath) ||
    isApplicationRoutePath(lowerPath) ||
    /(^|\/)(?:404|not-found|search|filter|filters|api)(?:\/|$)/u.test(
      lowerPath,
    ) ||
    /\.(?:json|xml|rss|txt|css|js|png|jpg|svg)$/iu.test(lowerPath) ||
    BROAD_LISTING_LEAF_SEGMENTS.has(leafLower) ||
    isBroadHubOrCategoryPath(segments)
  ) {
    return null;
  }
  let hasDynamic = false;
  const generalized = segments.map((segment, index) => {
    const lower = segment.toLowerCase();
    const isNumericOrUuid =
      /^\d+$/u.test(segment) ||
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(
        segment,
      ) ||
      /^[0-9a-f]{8,}$/iu.test(segment);
    if (isNumericOrUuid) {
      hasDynamic = true;
      return "{id}";
    }
    if (index === 0 || STATIC_DETAIL_SUBSEGMENTS.has(lower)) {
      return segment;
    }
    hasDynamic = true;
    return "{slug}";
  });
  return hasDynamic ? `/${generalized.join("/")}` : null;
}
