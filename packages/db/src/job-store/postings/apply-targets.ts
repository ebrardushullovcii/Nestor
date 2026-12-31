import type { FoundJob } from "@nestor/contracts";
import { stripUrlCredentials } from "@nestor/core/run-trace";
import type { Statements } from "../shared/statements";
import {
  stripTrackingInPlace,
  withoutTracking,
  normalizeUrl,
  LOCALE_SEGMENT_RE,
  isSpecificCleanedUrl,
  isSpecificApplyUrl,
  boardOf,
  hasUniquePostingTarget,
} from "./urls";
import { UNSTATED, distinctSpecificPlaces } from "./locations";
import {
  employerName,
  compatibleApplyTargetEmployer,
  roleRangeEnd,
} from "./employer-names";
import { normalizeText } from "./normalize-text";
import {
  isNonPostingApplyParsed,
  isNonPostingApplyUrl,
} from "./non-posting-urls";
import { hasPostingIdentifierSegment } from "./unique-posting-target";

/**
 * Compares two URLs by actual navigation destination (scheme/host/path/query/SPA-hash),
 * ignoring tracking parameters and trailing slashes while preserving route
 * differences such as `/job/123` vs `/job/123/apply`.
 */
export function sameNavigationUrl(left: string, right: string): boolean {
  try {
    const a = withoutTracking(left);
    const b = withoutTracking(right);
    a.searchParams.sort();
    b.searchParams.sort();
    const normPath = (pathname: string) => pathname.replace(/\/+$/u, "") || "/";
    return (
      a.protocol.toLowerCase() === b.protocol.toLowerCase() &&
      a.host.toLowerCase() === b.host.toLowerCase() &&
      normPath(a.pathname) === normPath(b.pathname) &&
      a.search === b.search &&
      a.hash === b.hash
    );
  } catch {
    return left.trim() === right.trim();
  }
}

export type ListingIdentity = Pick<FoundJob, "company" | "title" | "url"> & {
  location?: string;
};

/** A send can reveal a previously unknown employer posting. Sending through
 * the very form supplied by the listing adds no independent identity. */
export function sendRevealsPosting(
  sql: Statements,
  id: number,
  target: string,
): boolean {
  const rows = sql(
    "SELECT apply_url FROM job_sightings WHERE job_id=? AND apply_url IS NOT NULL",
  ).all(id) as { apply_url: string }[];
  return !rows.some(({ apply_url }) => normalizeUrl(apply_url) === target);
}

/**
 * Decides whether two listings sharing normalized apply target `target` are the
 * same underlying posting.
 *
 * - An exact unique ATS posting target (UUID, `/jobs/<id>`, `/p/<hex-id>`,
 *   Workday req code, or unique posting-ID query param) identifies one opening
 *   even when boards use different titles or agency/client alias names.
 * - An ambiguous/shared destination without a unique posting ID (such as a
 *   regional `/apply/europe` or `/intake/shared-42` form) NEVER collapses
 *   different titles or employers, even when `recorded` is true.
 */
export function sameApplyPosting(
  left: ListingIdentity,
  right: ListingIdentity,
  target: string,
  recorded = false,
): boolean {
  // Even a recorded send must never collapse different titles on an ambiguous
  // non-ID destination; keep parameter in signature for callers and tests.
  void recorded;
  const leftOwnPosting = normalizeUrl(left.url) === target;
  const rightOwnPosting = normalizeUrl(right.url) === target;
  if (hasUniquePostingTarget(target)) {
    if (leftOwnPosting || rightOwnPosting) return true;
    if (boardOf(left.url) !== boardOf(right.url)) return true;
    return (
      compatibleApplyTargetEmployer(left.company, right.company) &&
      normalizeText(left.title) === normalizeText(right.title)
    );
  }
  if (!compatibleApplyTargetEmployer(left.company, right.company)) return false;
  if (
    isSpecificApplyUrl(`https://${target}`) &&
    (leftOwnPosting || rightOwnPosting)
  )
    return true;
  if (normalizeText(left.title) !== normalizeText(right.title)) return false;
  return (
    !left.location ||
    !right.location ||
    !distinctSpecificPlaces(left.location, right.location)
  );
}

// Only a unique destination can double as a known URL. Once shared, keep
// each owner indexed separately so another copy can find either role.
export const applyPrefix = (target: string) =>
  `apply:${target.length}:${target}|`;

export function sharedOwners(sql: Statements, target: string): number[] {
  const prefix = applyPrefix(target);
  return (
    sql("SELECT DISTINCT job_id FROM job_keys WHERE key >= ? AND key < ?").all(
      prefix,
      roleRangeEnd(prefix),
    ) as { job_id: number }[]
  ).map(({ job_id }) => job_id);
}

export function recordApplyTarget(sql: Statements, target: string, id: number) {
  const add = sql("INSERT OR IGNORE INTO job_keys (key, job_id) VALUES (?, ?)");
  const key = `url:${target}`;
  const owner = sql("SELECT job_id FROM job_keys WHERE key=?").get(key) as
    | { job_id: number }
    | undefined;
  if (owner?.job_id === id) return;
  if (!owner && !sharedOwners(sql, target).length) {
    add.run(key, id);
    return;
  }
  const prefix = applyPrefix(target);
  if (owner) {
    add.run(`${prefix}${owner.job_id}`, owner.job_id);
    const listings = sql(
      "SELECT url FROM jobs WHERE id=? UNION ALL SELECT url FROM job_sightings WHERE job_id=?",
    ).all(owner.job_id, owner.job_id) as { url: string }[];
    if (
      !listings.some(({ url }) => normalizeUrl(url) === target) &&
      !sql("SELECT 1 FROM job_keys WHERE key=?").get(`alias:${target}`)
    )
      sql("DELETE FROM job_keys WHERE key=?").run(key);
  }
  add.run(`${prefix}${id}`, id);
}

/** One host within the other: "al.linkedin.com" and "www.linkedin.com" are one site. */
export function sameHostSite(left: string, right: string): boolean {
  try {
    const [a, b] = [left, right].map((url) =>
      new URL(url).hostname.toLowerCase().replace(/^www\./u, ""),
    ) as [string, string];
    return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
  } catch {
    return true;
  }
}

/**
 * Where a board sends the person to apply when that is somewhere else: the
 * employer's or its applicant system's own form. A board's own sign-in or
 * apply page is not an employer target.
 */
export function employerApplyTarget(
  listingUrl: string,
  applyUrl: string | null | undefined,
): string | null {
  if (!applyUrl || !isSpecificApplyUrl(applyUrl)) return null;
  return sameHostSite(listingUrl, applyUrl) ? null : normalizeUrl(applyUrl);
}

/**
 * A board's own redirect: an apply link on the site of one of the posting's
 * board listings, other than that listing itself (`/l/<n>`, `/job/go/<n>/`).
 * Another board or the saved job can carry it as the application link, but
 * the number in it is the board's, not the employer's (ADR 0030: a redirect
 * is a hand-off).
 */
export function isBoardRedirect(
  applyUrl: string,
  boardListings: Iterable<string>,
): boolean {
  const form = normalizeUrl(applyUrl);
  for (const listing of boardListings)
    if (sameHostSite(listing, applyUrl) && normalizeUrl(listing) !== form)
      return true;
  return false;
}

/** The posting's listings that are not the employer's or its ATS tenant's own pages. */
export function boardListingsOf(
  company: string,
  urls: Iterable<string>,
): string[] {
  return [...urls].filter((url) => !isEmployerOrAtsListingUrl(url, company));
}

/**
 * Off-board employer apply portal URL (even a single-segment path such as
 * `career.company.io/apply`). Never safe as a standalone cross-title key, but
 * meaningful when comparing two listings that already share one employer+title.
 */
export function offBoardApplyPortal(
  listingUrl: string,
  applyUrl: string | null | undefined,
): string | null {
  if (!applyUrl) return null;
  try {
    if (isNonPostingApplyUrl(applyUrl)) return null;
    const parsed = withoutTracking(applyUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      return null;
    if (sameHostSite(listingUrl, applyUrl)) return null;
    const hasPath = parsed.pathname.split("/").filter(Boolean).length >= 1;
    if (!hasPath && parsed.search.length <= 1) return null;
    for (const key of [...parsed.searchParams.keys()]) {
      if (key.toLowerCase() === "campaign") {
        parsed.searchParams.delete(key);
      }
    }
    return normalizeUrl(parsed.href);
  } catch {
    return null;
  }
}

const PORTAL_POSTING_PARAMS = [
  "role",
  "role_id",
  "position",
  "position_id",
  "job",
  "job_id",
  "jobid",
  "opening",
  "opening_id",
  "posting",
  "posting_id",
  "req",
  "req_id",
  "requisition",
  "requisition_id",
] as const;

const GENERIC_PORTAL_POSTING_VALUES = new Set([
  "apply",
  "careers",
  "default",
  "general",
  "hiring",
  "job",
  "job_posting",
  "jobs",
  "organic",
  "referral",
]);

/**
 * Extracts posting-level identity carried on an off-board apply portal URL
 * when explicit posting evidence is present: a posting/role/job/opening/req
 * identifier query parameter, or a canonical path / SPA hash route segment
 * containing a posting identifier.
 *
 * Bare marketing/campaign parameters (`utm_campaign`, `campaign`) alone never
 * qualify as posting-level identity, so two distinct roles sharing a generic
 * portal and marketing tag (e.g. `https://careers.co/apply?utm_campaign=...`)
 * stay separate unless corroborating posting-level evidence links them.
 */
export function offBoardPortalPostingKey(
  listingUrl: string,
  applyUrl: string | null | undefined,
): string | null {
  const portal = offBoardApplyPortal(listingUrl, applyUrl);
  if (!portal || !applyUrl) return null;
  try {
    const parsed = stripUrlCredentials(new URL(applyUrl.trim()));
    const withoutCampaign = new URL(parsed.href);
    for (const key of [...withoutCampaign.searchParams.keys()]) {
      if (key.toLowerCase() === "campaign") {
        withoutCampaign.searchParams.delete(key);
      }
    }
    const portalKey = normalizeUrl(withoutCampaign.href);
    for (const param of PORTAL_POSTING_PARAMS) {
      const raw = parsed.searchParams.get(param)?.trim().toLowerCase();
      if (
        !raw ||
        (raw.length < 3 && !/^\d+$/u.test(raw)) ||
        GENERIC_PORTAL_POSTING_VALUES.has(raw)
      ) {
        continue;
      }
      return `${portalKey}|${param}=${raw}`;
    }
    const pathSegments = parsed.pathname.split("/").filter(Boolean);
    if (pathSegments.some(hasPostingIdentifierSegment)) {
      return `${portalKey}|path=${portalKey}`;
    }
    if (parsed.hash.startsWith("#/") || parsed.hash.startsWith("#!")) {
      const hashSegments = parsed.hash.slice(2).split(/[/?#]/u).filter(Boolean);
      if (hashSegments.some(hasPostingIdentifierSegment)) {
        return `${portalKey}|hash=${parsed.hash.toLowerCase()}`;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export interface CompanyUrlTokens {
  compact: string;
  firstWord: string;
  firstTwoWords: string;
}

export function companyUrlTokens(company: string): CompanyUrlTokens | null {
  const normalized = employerName(company);
  if (!normalized || UNSTATED.has(normalized)) return null;
  const compact = normalized.replace(/[^\p{L}\p{N}]/gu, "");
  if (compact.length < 3) return null;
  const words = normalized.split(" ").filter(Boolean);
  const firstWord = words[0] ?? "";
  const firstTwoWords = words.length >= 2 ? `${words[0]}${words[1]}` : "";
  return { compact, firstWord, firstTwoWords };
}

export function matchesCompanyUrlParsed(
  parsed: URL,
  tokens: CompanyUrlTokens,
): boolean {
  const hostLabels = parsed.hostname
    .toLowerCase()
    .replace(/^www\./u, "")
    .split(".")
    .map((label) => label.replace(/[^\p{L}\p{N}]/gu, ""));
  const segments = parsed.pathname.split("/").filter(Boolean);
  const rawFirst =
    segments.length >= 2 && LOCALE_SEGMENT_RE.test(segments[0]!)
      ? segments[1]!
      : (segments[0] ?? "");
  const firstSegment = rawFirst.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const matchesToken = (token: string) =>
    token.length >= 3 &&
    (hostLabels.some((label) => label.includes(token)) ||
      (firstSegment.length >= 3 && firstSegment.includes(token)));
  return (
    matchesToken(tokens.compact) ||
    (tokens.firstTwoWords.length >= 4 && matchesToken(tokens.firstTwoWords)) ||
    (tokens.firstWord.length >= 4 && matchesToken(tokens.firstWord))
  );
}

/**
 * Source-generic check for whether a listing URL itself sits on the employer's
 * own site or an ATS tenant for that employer (host or first path segment names
 * the employer), where two URLs with the same title can be distinct requisitions.
 */
export function isEmployerOrAtsListingUrl(
  listingUrl: string,
  company: string,
): boolean {
  const tokens = companyUrlTokens(company);
  if (!tokens) return false;
  try {
    const parsed = new URL(listingUrl.trim());
    if (isNonPostingApplyParsed(parsed)) return false;
    stripTrackingInPlace(parsed);
    if (!isSpecificCleanedUrl(parsed)) return false;
    return matchesCompanyUrlParsed(parsed, tokens);
  } catch {
    return false;
  }
}

/** Two postings with different employer targets are different postings. */
export function targetsConflict(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  if (!left.size || !right.size) return false;
  for (const target of left) if (right.has(target)) return false;
  return true;
}
