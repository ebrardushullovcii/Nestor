const UUID_PATTERN =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/iu;

export const NUMERIC_ID_PATTERN = /^\d{5,}$/u;

const SLUG_WITH_ID_PATTERN = /(?:^(\d{5,})-|-(\d{5,})$)/u;

const EXPLICIT_REQ_CODE_PATTERN =
  /(?:^|[_-])(?:jr|req|job)[_-]?\d{2,}(?:-\d+)?$|^r[_-]?\d{3,}(?:-\d+)?$|_[a-z]{1,4}\d{4,}(?:-\d+)?$/iu;

const VACANCY_QUERY_ID_PARAMS = new Set([
  "ashby_jid",
  "gh_jid",
  "jid",
  "job_id",
  "jobid",
  "opening_id",
  "openingid",
  "position_id",
  "positionid",
  "posting_id",
  "postingid",
  "req_id",
  "reqid",
  "requisition_id",
  "requisitionid",
  "vacancy_id",
  "vacancyid",
]);

export const VACANCY_PATH_CONTAINERS = new Set([
  "apply",
  "career",
  "careers",
  "carrieres",
  "empleo",
  "empleos",
  "emploi",
  "emplois",
  "job",
  "jobb",
  "jobs",
  "karriere",
  "konkurse",
  "lavoro",
  "ledige-stillinger",
  "listing",
  "listings",
  "offer",
  "offers",
  "offre",
  "offres",
  "ofertas",
  "oferty",
  "opening",
  "openings",
  "opportunities",
  "opportunity",
  "position",
  "positions",
  "posting",
  "postings",
  "praca",
  "pune",
  "requisition",
  "requisitions",
  "role",
  "roles",
  "stelle",
  "stellen",
  "stellenangebote",
  "stillinger",
  "tyopaikat",
  "vacancies",
  "vacancy",
  "vacature",
  "vacatures",
  "vaga",
  "vagas",
]);

export const SHORT_ATS_PATH_CONTAINERS = new Set(["j", "o", "p"]);

export const CAREER_HOST_HINT =
  /(?:^|[.-])(?:jobs?|careers?|hiring|hire|recruit|talent|work|ats)(?:$|[.-])/iu;

const NON_VACANCY_PATH_SEGMENTS = new Set([
  "about",
  "about-us",
  "auth",
  "author",
  "authors",
  "benefits",
  "blog",
  "changelog",
  "company",
  "contact",
  "cookies",
  "culture",
  "customers",
  "departments",
  "diversity",
  "docs",
  "early-careers",
  "events",
  "faq",
  "faqs",
  "features",
  "graduates",
  "handbook",
  "help",
  "inclusion",
  "internships",
  "legal",
  "life",
  "locations",
  "login",
  "logout",
  "member",
  "members",
  "news",
  "perks",
  "podcast",
  "podcasts",
  "press",
  "pricing",
  "privacy",
  "profile",
  "profiles",
  "security",
  "signin",
  "signup",
  "status",
  "statuses",
  "students",
  "support",
  "teams",
  "terms",
  "tweet",
  "tweets",
  "university",
  "user",
  "users",
  "values",
  "video",
  "videos",
  "webinar",
  "webinars",
]);

const GENERIC_INDEX_LEAVES = new Set([
  "all",
  "all-jobs",
  "all-roles",
  "apply",
  "career",
  "careers",
  "current-openings",
  "en",
  "eu",
  "index",
  "job",
  "jobs",
  "list",
  "open-positions",
  "open-roles",
  "openings",
  "opportunities",
  "positions",
  "postings",
  "roles",
  "search",
  "us",
  "vacancies",
]);

/**
 * Canonical comparison key for portal / index URL deduplication.
 * Ignores trailing slashes and non-SPA fragments while preserving query params
 * and SPA hash routes (`#/...`, `#!...`).
 */
export function canonicalPortalUrlKey(raw: string): string {
  const parsed = URL.parse(raw.trim());
  if (!parsed) return raw.trim().toLowerCase();
  if (
    parsed.hash &&
    !parsed.hash.startsWith("#/") &&
    !parsed.hash.startsWith("#!")
  ) {
    parsed.hash = "";
  }
  const pathname = parsed.pathname.replace(/\/+$/u, "") || "/";
  return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${pathname}${parsed.search}${parsed.hash}`;
}

export function sameCanonicalPortalUrl(left: string, right: string): boolean {
  return canonicalPortalUrlKey(left) === canonicalPortalUrlKey(right);
}

/** Deduplicate portal URLs canonically while dropping self-links. */
export function deduplicatePortalUrls(
  urls: readonly string[],
  selfUrls: readonly string[],
): string[] {
  const selfKeys = new Set(selfUrls.map(canonicalPortalUrlKey));
  const seen = new Set<string>();
  const result: string[] = [];
  for (const href of urls) {
    const key = canonicalPortalUrlKey(href);
    if (selfKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    result.push(href);
  }
  return result;
}

export type VacancyHrefKind = "strong_id" | "career_path" | null;

export function classifyVacancyHref(
  href: string,
  pageUrl: string,
): VacancyHrefKind {
  if (sameCanonicalPortalUrl(href, pageUrl)) return null;
  const parsed = URL.parse(href);
  if (!parsed || !/^https?:$/u.test(parsed.protocol)) return null;

  const rawSegments = parsed.pathname.split("/").filter(Boolean);
  const lowerSegments = rawSegments.map((segment) => segment.toLowerCase());

  if (lowerSegments.some((segment) => NON_VACANCY_PATH_SEGMENTS.has(segment))) {
    return null;
  }

  for (const [rawKey, rawValue] of parsed.searchParams.entries()) {
    if (!VACANCY_QUERY_ID_PARAMS.has(rawKey.toLowerCase())) continue;
    const value = rawValue.trim();
    if (
      value &&
      (UUID_PATTERN.test(value) ||
        NUMERIC_ID_PATTERN.test(value) ||
        EXPLICIT_REQ_CODE_PATTERN.test(value))
    ) {
      return "strong_id";
    }
  }

  const effectiveSegments = [...rawSegments];
  const tail = effectiveSegments.at(-1)?.toLowerCase();
  if (
    effectiveSegments.length >= 3 &&
    (tail === "apply" || tail === "application")
  ) {
    effectiveSegments.pop();
  }
  const leaf = effectiveSegments.at(-1);
  if (!leaf || effectiveSegments.length < 2) return null;
  const lowerLeaf = leaf.toLowerCase();
  if (GENERIC_INDEX_LEAVES.has(lowerLeaf)) return null;

  if (
    UUID_PATTERN.test(leaf) ||
    NUMERIC_ID_PATTERN.test(leaf) ||
    SLUG_WITH_ID_PATTERN.test(leaf) ||
    EXPLICIT_REQ_CODE_PATTERN.test(leaf)
  ) {
    return "strong_id";
  }

  const parentSegments = effectiveSegments
    .slice(0, -1)
    .map((segment) => segment.toLowerCase());
  if (parentSegments.some((segment) => VACANCY_PATH_CONTAINERS.has(segment))) {
    return "career_path";
  }
  return null;
}
