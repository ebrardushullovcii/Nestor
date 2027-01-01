import type { SourceIntelligenceArtifact } from "@nestor/contracts";
import { tryParseUrl } from "./source-observed-urls";
import { normalizeText } from "../../shared/job-finder-text-and-ids";

export type ReusableRouteKind =
  SourceIntelligenceArtifact["collection"]["startingRoutes"][number]["kind"];

const LISTING_ROUTE_KEYWORDS = [
  "job",
  "jobs",
  "career",
  "careers",
  "opening",
  "openings",
  "position",
  "positions",
  "vacancy",
  "vacancies",
  "konkurs",
  "pune",
  "pozit",
  "karriere",
  "apliko",
];

export function decodeRoutePathname(pathname: string): string {
  try {
    return decodeURIComponent(pathname).toLowerCase();
  } catch {
    return pathname.toLowerCase();
  }
}

const AUTH_OR_ACCOUNT_PATH_SEGMENTS = new Set([
  "sign-up",
  "signup",
  "sign-in",
  "signin",
  "log-in",
  "login",
  "log-out",
  "logout",
  "register",
  "registration",
  "auth",
  "oauth",
  "sso",
  "account",
  "accounts",
  "password",
  "forgot-password",
  "reset-password",
  "verify-email",
  "session",
  "sessions",
  "onboarding",
]);

const PAGINATION_QUERY_KEYS = new Set([
  "page",
  "p",
  "pg",
  "pagenumber",
  "page_number",
  "offset",
  "cursor",
]);

const APPLICATION_PATH_SEGMENTS = new Set([
  "apply",
  "application",
  "applications",
]);

export function isAuthOrAccountRoutePath(pathname: string): boolean {
  const segments = pathname
    .split("/")
    .map((segment) => segment.trim().toLowerCase())
    .filter(Boolean);
  return segments.some((segment) => AUTH_OR_ACCOUNT_PATH_SEGMENTS.has(segment));
}

function isAuthOrAccountRouteUrl(url: string): boolean {
  const parsed = tryParseUrl(url);
  if (!parsed) {
    return false;
  }
  return isAuthOrAccountRoutePath(decodeRoutePathname(parsed.pathname));
}

export function isApplicationRoutePath(pathname: string): boolean {
  const segments = pathname
    .split("/")
    .map((segment) => segment.trim().toLowerCase())
    .filter(Boolean);
  return segments.some((segment) => APPLICATION_PATH_SEGMENTS.has(segment));
}

function isApplicationRouteUrl(url: string): boolean {
  const parsed = tryParseUrl(url);
  if (!parsed) {
    return false;
  }
  const pathname = decodeRoutePathname(parsed.pathname);
  return isApplicationRoutePath(pathname) || pathname.includes("apply");
}

function decodeQueryValueForPlaceholderCheck(value: string): string {
  let decoded = value;
  for (let pass = 0; pass < 2; pass += 1) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) {
        break;
      }
      decoded = next;
    } catch {
      break;
    }
  }
  return decoded;
}

function hasPlaceholderPaginationQuery(search: string): boolean {
  if (!search) {
    return false;
  }

  const params = new URLSearchParams(search);
  for (const [rawKey, rawValue] of params.entries()) {
    const value = rawValue.trim();
    if (!value) {
      continue;
    }

    const decoded = decodeQueryValueForPlaceholderCheck(value);
    // Closed, unclosed, or percent-encoded angle/curly/square-bracket
    // placeholders on any query parameter (e.g. ?page=<N>, ?query=%3Cterm,
    // ?q={query}, ?q=[query]) are documentation templates, not runnable URLs.
    if (
      /[<>{}]/.test(value) ||
      /[<>{}]/.test(decoded) ||
      /^\[/.test(value) ||
      /^\[/.test(decoded)
    ) {
      return true;
    }

    const key = rawKey.toLowerCase();
    if (!PAGINATION_QUERY_KEYS.has(key)) {
      continue;
    }

    if (/^\d+$/.test(value)) {
      continue;
    }

    if (
      key === "p"
        ? /^(?:n|x|#)$/i.test(value)
        : /^(?:[a-z]|num|number|page|offset|cursor|#)$/i.test(value)
    ) {
      return true;
    }
  }

  return false;
}

export function isBrokenOrTemplatedRoutePath(
  pathname: string,
  search: string,
): boolean {
  const normalizedSearch = search.toLowerCase();
  const routeText = `${pathname}${normalizedSearch}`;
  return (
    /(^|\/)404($|\/)/.test(pathname) ||
    routeText.includes("not-found") ||
    /(^|\/)\{[^/]*\}?($|\/)/.test(pathname) ||
    /(^|\/)<[^/]*>?($|\/)/.test(pathname) ||
    /(^|\/):[a-z0-9_-]+($|\/)/i.test(pathname) ||
    // A query placeholder ("?keywords=:keyword", "?q={query}", "?query=%3Cterm") is a template.
    /[?&][^=&]+=(?::|%3a|\{|%7b|<|%3c|\[|%5b)/i.test(normalizedSearch) ||
    hasPlaceholderPaginationQuery(search)
  );
}

export function inferRouteKind(url: string): ReusableRouteKind {
  const parsed = tryParseUrl(url);
  const pathname = decodeRoutePathname(parsed?.pathname ?? "");
  const rawSearch = parsed?.search ?? "";
  const search = rawSearch.toLowerCase();
  const normalized = normalizeText(`${pathname} ${search}`);
  const pathSegments = pathname.split("/").filter(Boolean);
  const leafSegment = pathSegments[pathSegments.length - 1] ?? "";
  const parentSegment = pathSegments[pathSegments.length - 2] ?? "";

  if (isBrokenOrTemplatedRoutePath(pathname, rawSearch)) {
    return "detail";
  }

  if (isAuthOrAccountRoutePath(pathname)) {
    return "anchor";
  }

  if (isApplicationRoutePath(pathname)) {
    return "apply";
  }

  if (
    pathname.includes("search") ||
    pathname.includes("filter") ||
    search.includes("search")
  ) {
    return "search";
  }

  if (
    pathname.includes("collection") ||
    pathname.includes("recommended") ||
    pathname.includes("recommendation")
  ) {
    return "collection";
  }

  if (pathname.includes("apply")) {
    return "apply";
  }

  if (looksLikeJobDetail(pathname, pathSegments, parentSegment, leafSegment))
    return "detail";

  if (LISTING_ROUTE_KEYWORDS.some((keyword) => normalized.includes(keyword))) {
    return "listing";
  }

  return "anchor";
}

/**
 * The kind the model gave a route stands (ADR 0041); the address only fills in
 * when nothing said what the route is.
 */
export function resolveRouteKindForReuse(
  url: string,
  preferredKind: ReusableRouteKind | null = null,
): ReusableRouteKind {
  return preferredKind ?? inferRouteKind(url);
}

export function canonicalizeRouteForReuse(
  value: string,
  anchorUrl: URL | null,
): string | null {
  const parsed = tryParseUrl(value);
  if (
    !parsed ||
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password
  ) {
    return null;
  }

  if (anchorUrl && parsed.hostname !== anchorUrl.hostname) {
    return null;
  }

  for (const key of [
    "currentJobId",
    "selectedJobId",
    "jobId",
    "trk",
    "trackingId",
  ]) {
    parsed.searchParams.delete(key);
  }

  parsed.hash = "";

  const pathname = decodeRoutePathname(parsed.pathname);
  if (isBrokenOrTemplatedRoutePath(pathname, parsed.search)) {
    return null;
  }

  return parsed.toString();
}

export function shouldKeepRouteForReuse(input: {
  url: string;
  kind: ReturnType<typeof inferRouteKind>;
  targetStartingUrl: string;
}): boolean {
  if (input.url === input.targetStartingUrl) {
    return true;
  }

  if (isAuthOrAccountRouteUrl(input.url) || isApplicationRouteUrl(input.url)) {
    return false;
  }

  return (
    input.kind === "search" ||
    input.kind === "collection" ||
    input.kind === "listing"
  );
}

export function uniqueRoutes(
  routes: Array<{
    url: string;
    label: string;
    kind: "anchor" | "listing" | "search" | "detail" | "apply" | "collection";
    confidence: number;
  }>,
) {
  const seen = new Set<string>();

  return routes.flatMap((route) => {
    if (seen.has(route.url)) {
      return [];
    }

    seen.add(route.url);
    return [route];
  });
}

function looksLikeJobDetail(
  pathname: string,
  pathSegments: string[],
  parentSegment: string,
  leafSegment: string,
): boolean {
  return (
    pathname.includes("/view/") ||
    ([
      "job",
      "jobs",
      "opening",
      "openings",
      "position",
      "positions",
      "role",
      "roles",
    ].includes(parentSegment) &&
      ![
        "search",
        "filter",
        "filters",
        "results",
        "recommended",
        "recommendations",
        "collection",
        "collections",
        "curated",
        "all",
        "list",
        "listing",
        "listings",
        "careers",
        "jobs",
        "openings",
        "positions",
        "roles",
      ].includes(leafSegment))
  );
}
