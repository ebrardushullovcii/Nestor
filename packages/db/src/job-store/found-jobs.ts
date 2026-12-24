import { URL as NodeURL } from "node:url";
import {
  UUID_SEGMENT,
  hasUniquePostingTargetWithCheck,
} from "./unique-posting-target";

import type {
  EmployerPageLocationEvidence,
  FoundJob,
  JobStage,
  SaveFoundJobsResult,
  SourcePostingDate,
} from "@nestor/contracts";
import {
  sanitizeRecordedUrl,
  stripUrlCredentials,
} from "@nestor/core/run-trace";
import { toWorkModeMask } from "./job-list";
import {
  descriptionsMateriallyEqual,
  locationsMateriallyEqual,
  normalizeCompactFieldForCompare,
  normalizeListingWhitespace,
  normalizeSyncedEmployerLocation,
  sameListingCardText,
} from "./listing-text-normalize";
import { listingPath, postingNumberLinks } from "./posting-numbers";
import {
  compatibleRequisitionEmployer,
  extractUrlRequisitionId,
  namesEmployerRequisition,
  normalizeRequisitionId,
  requisitionIdsConflict,
  requisitionKeyPrefix,
  requisitionKeyRangeEnd,
  unreadSlugNumbers,
} from "./requisition-ids";
import {
  classifyPostingDateSource,
  extractSourcePostingDatesFromJob,
  mergeSourcePostingDates,
  selectAuthoritativePostedAtMs,
} from "./source-posting-dates";
import { joinSavedJobs } from "./same-postings";
import {
  hasSentApplication,
  sentElsewhere,
  sentJobIdsForUrl,
  sentPages,
  sentThrough,
  sentThroughPosting,
} from "./sent-postings";
import type { Statements } from "./statements";

const TRACKING_PARAMETERS = new Set([
  "_ga",
  "_gl",
  "fbclid",
  "gclid",
  "gh_src",
  "lever-source",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src",
  "referrer",
  "source",
  "sourceid",
  "trackingid",
  "trk",
]);

/**
 * Per-session redirect query parameters (e.g. ATS redirect `sid=<uuid>`) that
 * rotate across browser sessions without changing the target requisition.
 * Only stripped when the value is UUID-shaped or the URL path already carries
 * a posting identifier, so legacy query-keyed boards (`?sid=42`) stay distinct.
 */
const VOLATILE_SESSION_PARAMETERS = new Set([
  "dcr_sid",
  "session_id",
  "sessionid",
  "sid",
]);

export { sanitizeRecordedUrl };

function stripTrackingInPlace(url: URL): URL {
  if (url.username || url.password || url.search || url.hash) {
    stripUrlCredentials(url);
  }
  if (url.hash && !url.hash.startsWith("#/") && !url.hash.startsWith("#!")) {
    url.hash = "";
  }
  if (url.search) {
    const rawSegments = url.pathname.split("/").filter(Boolean);
    const leafPostingSegment =
      rawSegments.length >= 2 &&
      CANONICAL_POSTING_TAIL_SEGMENTS.has(rawSegments.at(-1)!.toLowerCase())
        ? rawSegments.at(-2)
        : rawSegments.at(-1);
    const leafIsUuid =
      leafPostingSegment !== undefined && UUID_SEGMENT.test(leafPostingSegment);
    for (const name of [...url.searchParams.keys()]) {
      const lower = name.toLowerCase();
      if (lower.startsWith("utm_") || TRACKING_PARAMETERS.has(lower)) {
        url.searchParams.delete(name);
        continue;
      }
      if (VOLATILE_SESSION_PARAMETERS.has(lower)) {
        const values = url.searchParams.getAll(name);
        const isVolatileSession =
          leafIsUuid ||
          (values.length > 0 &&
            values.every((val) => UUID_SEGMENT.test(val.trim())));
        if (isVolatileSession) {
          url.searchParams.delete(name);
        }
      }
    }
  }
  return url;
}

/** The URL without its ordinary anchor, credentials, and tracking/session parameters. */
function withoutTracking(value: string): URL {
  return stripTrackingInPlace(new URL(value.trim()));
}

/**
 * Compares two URLs by actual navigation destination (scheme/host/path/query/SPA-hash),
 * ignoring tracking parameters and trailing slashes while preserving route
 * differences such as `/job/123` vs `/job/123/apply`.
 */
function sameNavigationUrl(left: string, right: string): boolean {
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

const REPOST_MIN_ADVANCE_MS = 7 * 24 * 60 * 60 * 1000;
const REPOST_MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;

const CANONICAL_POSTING_TAIL_SEGMENTS = new Set([
  "application",
  "apply",
  "confirmation",
]);

function formatNormalizedUrl(url: URL): string {
  if (url.search) url.searchParams.sort();
  const segments = url.pathname.replace(/\/+$/u, "").split("/").filter(Boolean);
  // Treat a trailing `/application`, `/apply`, or `/confirmation` suffix as
  // the same canonical posting ONLY when the preceding segment carries an
  // actual posting/requisition identifier (never plain route words like
  // `/tenant/openings/application`).
  if (
    segments.length >= 3 &&
    CANONICAL_POSTING_TAIL_SEGMENTS.has(segments.at(-1)!.toLowerCase()) &&
    hasPostingIdentifierSegment(segments.at(-2)!)
  ) {
    segments.pop();
  }
  // Lowercase route/organization prefix segments (e.g. `/ElevenLabs/...`) and
  // hex UUID leaf IDs while preserving case on opaque short leaf tokens (e.g. `/jobs/ABC`).
  const normalizedSegments = segments.map((segment, index) =>
    index < segments.length - 1 || UUID_SEGMENT.test(segment)
      ? segment.toLowerCase()
      : segment,
  );
  const path = normalizedSegments.length
    ? `/${normalizedSegments.join("/")}`
    : "/";
  const host = url.host.toLowerCase().replace(/^www\.(?=[^/])/u, "");
  return `${host}${path}${url.search}${url.hash}`;
}

export function normalizeUrl(value: string): string {
  try {
    return formatNormalizedUrl(withoutTracking(value));
  } catch {
    return value.trim().toLowerCase();
  }
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, " ")
    .trim();
}

/** A site is its host and first path segment: several boards share a host. */
function siteOf(url: string): string {
  try {
    const parsed = new URL(url);
    const first = parsed.pathname.split("/").find(Boolean) ?? "";
    return `${parsed.host.toLowerCase()}/${first.toLowerCase()}`;
  } catch {
    return url.toLowerCase();
  }
}

const LOCALE_SEGMENT_RE = /^[a-z]{2}(?:-[a-z]{2})?$/iu;

/**
 * Host and tenant segment ignoring an optional leading locale segment
 * (e.g. `/en-US/WP_Engine/...` and `/WP_Engine/...` share tenant site
 * `<host>/wp_engine`).
 */
function tenantSiteOf(url: string): string {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").filter(Boolean);
    const tenant =
      segments.length >= 2 && LOCALE_SEGMENT_RE.test(segments[0]!)
        ? segments[1]!
        : (segments[0] ?? "");
    return `${parsed.host.toLowerCase()}/${tenant.toLowerCase()}`;
  } catch {
    return url.toLowerCase();
  }
}

/**
 * True when a URL path segment carries an actual posting/requisition
 * identifier (UUID, numeric ID, or alphanumeric/hyphen/underscore requisition
 * ID containing digits) rather than a plain route word like `openings`.
 */
export function hasPostingIdentifierSegment(segment: string): boolean {
  if (UUID_SEGMENT.test(segment)) return true;
  if (/^\d+$/u.test(segment)) return true;
  if (/^[a-z0-9][a-z0-9_-]*$/iu.test(segment) && /\d/u.test(segment)) {
    if (/^(?:v\d{1,2}|step[_-]?\d+|page[_-]?\d+)$/iu.test(segment)) {
      return false;
    }
    return true;
  }
  return false;
}

const GENERIC_PORTAL_PATH_SEGMENTS = new Set([
  "apply",
  "application",
  "applications",
  "career",
  "careers",
  "en",
  "en-gb",
  "en-us",
  "eu",
  "de",
  "fr",
  "uk",
  "us",
  "hiring",
  "job",
  "jobs",
  "join",
  "join-us",
  "openings",
  "positions",
  "work",
]);

const NON_POSTING_ERROR_SEGMENTS = new Set([
  "oops",
  "404",
  "404.html",
  "not-found",
  "not_found",
  "page-not-found",
  "job-not-found",
]);

const NON_POSTING_AUTH_SEGMENTS = new Set([
  "login",
  "log-in",
  "log_in",
  "signin",
  "sign-in",
  "sign_in",
  "signup",
  "sign-up",
  "sign_up",
  "logout",
  "log-out",
  "oauth",
  "cdn-cgi",
  "challenge-platform",
  "captcha",
  "checkpoint",
]);

const NON_POSTING_AUTH_PAIRS = new Set([
  "account/register",
  "account/login",
  "account/signin",
  "account/signup",
  "auth/register",
  "users/register",
  "user/register",
  "session/new",
  "sessions/new",
]);

const NON_POSTING_SHARED_LIST_SEGMENTS = new Set([
  "userhome",
  "my-applications",
  "my_applications",
  "applied-jobs",
  "applied_jobs",
]);

const NON_POSTING_SHARED_LIST_PAIRS = new Set([
  "jobs/applications",
  "jobs/applied",
  "candidate/applications",
  "applicant/applications",
  "account/applications",
  "profile/applications",
  "dashboard/applications",
  "my/applications",
  "jobtasks/completed",
]);

const NON_POSTING_AUTH_HOST_PREFIXES = [
  "account.",
  "accounts.",
  "auth.",
  "login.",
  "signin.",
  "sso.",
];

const NON_POSTING_REDIRECT_PARAMS = new Set([
  "continue",
  "redirect",
  "redirect_uri",
  "redirect_url",
  "return_to",
  "returnto",
  "next",
  "destination",
  "callback",
  "service",
]);

const NON_POSTING_AUTH_HOST_SEGMENTS = new Set([
  "authorize",
  "authenticate",
  "servicelogin",
]);

function isNonPostingApplyParsed(parsed: URL): boolean {
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.toLowerCase().split("/").filter(Boolean);
  if (
    host.startsWith("challenges.") ||
    host.startsWith("captcha.") ||
    (segments.at(-1) === "challenge" &&
      !segments.some(hasPostingIdentifierSegment))
  ) {
    return true;
  }
  // A generic wizard step has no requisition of its own. A step inside a
  // specific posting still belongs to that posting.
  if (
    /^step[_-]?\d+$/iu.test(segments.at(-1) ?? "") &&
    !segments.some(hasPostingIdentifierSegment)
  ) {
    return true;
  }
  if (segments.some((segment) => NON_POSTING_ERROR_SEGMENTS.has(segment))) {
    return true;
  }
  if (segments.includes("blog")) {
    return true;
  }
  if (segments.some((segment) => NON_POSTING_AUTH_SEGMENTS.has(segment))) {
    return true;
  }
  if (segments[0] === "auth") {
    return true;
  }
  if (segments[0] === "register" && segments.length <= 2) {
    return true;
  }
  if (
    segments.length >= 2 &&
    NON_POSTING_AUTH_PAIRS.has(segments.slice(-2).join("/"))
  ) {
    return true;
  }
  if (
    segments.some((segment) => NON_POSTING_SHARED_LIST_SEGMENTS.has(segment))
  ) {
    return true;
  }
  for (let index = 0; index + 1 < segments.length; index += 1) {
    if (
      NON_POSTING_SHARED_LIST_PAIRS.has(
        `${segments[index]}/${segments[index + 1]}`,
      )
    ) {
      return true;
    }
  }
  let hasRedirectParam = false;
  if (parsed.search) {
    const searchParams =
      typeof parsed.searchParams?.entries === "function"
        ? parsed.searchParams
        : new NodeURL(`https://example.invalid/${parsed.search}`).searchParams;
    for (const [rawKey, rawVal] of searchParams.entries()) {
      const key = rawKey.toLowerCase();
      const val = rawVal.trim().toLowerCase();
      if (
        (key === "not_found" || key === "notfound" || key === "error") &&
        (val === "true" || val === "1")
      ) {
        return true;
      }
      if (NON_POSTING_REDIRECT_PARAMS.has(key)) {
        hasRedirectParam = true;
      }
    }
  }
  if (
    NON_POSTING_AUTH_HOST_PREFIXES.some((prefix) => host.startsWith(prefix)) &&
    (segments.length === 0 ||
      hasRedirectParam ||
      segments.some((segment) => NON_POSTING_AUTH_HOST_SEGMENTS.has(segment)))
  ) {
    return true;
  }
  return false;
}

/**
 * Source-generic check for non-posting URLs that boards or redirects emit as
 * apply links: generic login/auth/account redirects, error/not-found pages, and
 * blog articles. These must never be stored as `apply_url` or used as canonical
 * `job_keys` dedupe keys.
 */
export function isNonPostingApplyUrl(value: string): boolean {
  try {
    return isNonPostingApplyParsed(new URL(value.trim()));
  } catch {
    return false;
  }
}

/**
 * Drops generic non-posting auth/error/blog/mailbox links and strips userinfo
 * and credential/token query parameters so they are never saved as `apply_url`.
 */
export function sanitizeApplyUrl(
  value: string | null | undefined,
): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (isNonPostingApplyUrl(trimmed)) return null;
  if (/^https?:\/\//iu.test(trimmed)) {
    return sanitizeRecordedUrl(trimmed);
  }
  return trimmed;
}

function isSpecificCleanedUrl(parsed: URL): boolean {
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const hasSpecificParam =
    parsed.search.length > 1 &&
    [...parsed.searchParams.keys()].some(
      (key) => key.toLowerCase() !== "campaign",
    );
  const segments = parsed.pathname.toLowerCase().split("/").filter(Boolean);
  // A bare /apply/<label> (a region, department or other grouping)
  // can host many openings. Keep the URL for navigation without using
  // the label as a posting ID.
  const sharedApplyPath =
    segments.length === 2 &&
    segments[0] === "apply" &&
    !hasPostingIdentifierSegment(segments[1]!);
  const hasSpecificPath =
    segments.length >= 2 &&
    !sharedApplyPath &&
    !segments.every((segment) => GENERIC_PORTAL_PATH_SEGMENTS.has(segment));
  return hasSpecificParam || hasSpecificPath;
}

/**
 * An apply link identifies a job only when it points at one form, not at a
 * careers home page or a generic login/error/blog page that every job shares.
 * Tracking parameters name the board that sent the person, not the form.
 */
export function isSpecificApplyUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    if (isNonPostingApplyParsed(parsed)) return false;
    stripTrackingInPlace(parsed);
    return isSpecificCleanedUrl(parsed);
  } catch {
    return false;
  }
}

/** Our own stand-ins for an unknown employer or title; they name nobody. */
const UNSTATED = new Set([
  "company not stated",
  "company not stated on card",
  "title not stated",
]);

const UNSTATED_LOCATIONS = new Set([
  "location not stated",
  "not stated",
  "unknown",
  "n a",
  "none",
]);

const BROAD_LOCATION_TOKENS = new Set([
  "remote",
  "anywhere",
  "worldwide",
  "global",
  "world",
  "international",
  "distributed",
  "fully",
  "in",
  "the",
  "of",
  "from",
  "work",
  "time",
  "zone",
  "timezone",
  "hours",
  "hour",
  "hrs",
  "cet",
  "cest",
  "gmt",
  "utc",
  "est",
  "edt",
  "pst",
  "pdt",
  "cst",
  "mst",
  "bst",
  "eet",
  "eest",
  "wet",
  "ist",
  "aest",
  "emea",
  "apac",
  "latam",
  "americas",
  "europe",
  "eu",
  "eea",
  "north",
  "south",
  "central",
  "east",
  "west",
  "america",
  "and",
  "or",
  "nearby",
  "plus",
  "minus",
  "within",
  "+",
]);

export function normalizeLocationKey(value: string): string {
  return normalizeText(value);
}

function specificLocationTokens(value: string): string[] {
  const normalized = normalizeLocationKey(value);
  if (!normalized || UNSTATED_LOCATIONS.has(normalized)) return [];
  return normalized
    .split(" ")
    .filter(
      (token) =>
        token.length > 0 &&
        !/^\d+$/u.test(token) &&
        !BROAD_LOCATION_TOKENS.has(token),
    );
}

/**
 * True when two listings' locations are compatible for generic-portal or
 * agency-alias collapse. Distinct specific places (e.g. Berlin vs London)
 * never collapse together when they only share a generic `/apply` portal.
 */
export function locationsCompatibleForPortalCollapse(
  left: string,
  right: string,
): boolean {
  const a = normalizeLocationKey(left);
  const b = normalizeLocationKey(right);
  if (!a || !b || UNSTATED_LOCATIONS.has(a) || UNSTATED_LOCATIONS.has(b)) {
    return true;
  }
  if (a === b) return true;
  const tokensA = specificLocationTokens(left);
  const tokensB = specificLocationTokens(right);
  if (tokensA.length === 0 && tokensB.length === 0) return true;
  if (tokensA.length === 0 || tokensB.length === 0) return false;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  const [shorter, longer] =
    setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const token of shorter) {
    if (!longer.has(token)) return false;
  }
  return true;
}

function distinctSpecificPlaces(left: string, right: string): boolean {
  return (
    specificLocationTokens(left).length > 0 &&
    specificLocationTokens(right).length > 0 &&
    !locationsCompatibleForPortalCollapse(left, right)
  );
}

/**
 * The prefix every role key of one employer and title shares. A role key is
 * this prefix plus the job id, so one role can name several saved jobs and a
 * key range finds them all. Normalizes legal-form suffixes so "Proxify" and
 * "Proxify AB" share one employer role prefix.
 */
export function rolePrefix(company: string, title: string): string | null {
  const rawEmployer = normalizeText(company);
  const employer = employerName(company);
  const role = normalizeText(title);
  if (
    !rawEmployer ||
    !employer ||
    !role ||
    UNSTATED.has(rawEmployer) ||
    UNSTATED.has(role)
  )
    return null;
  return `role:${employer}|${role}|`;
}

/** One employer, or one side does not name it. */
// A legal form names how an employer is registered, not which employer it is:
// "CircuitHub" and "Circuithub Ltd" are one company.
const LEGAL_FORMS = new Set([
  "ag",
  "ab",
  "aps",
  "as",
  "asa",
  "bv",
  "co",
  "company",
  "corp",
  "corporation",
  "gmbh",
  "inc",
  "incorporated",
  "kg",
  "limited",
  "llc",
  "llp",
  "ltd",
  "nv",
  "oy",
  "oyj",
  "plc",
  "pty",
  "sa",
  "sarl",
  "sas",
  "se",
  "sl",
  "spa",
  "srl",
  "ug",
]);

const EMPLOYER_DESCRIPTORS = new Set([
  "operations",
  "research",
  "systems",
  "technologies",
]);

function employerName(value: string, stripDescriptors = false): string {
  const words = normalizeText(value).split(" ").filter(Boolean);
  while (
    words.length > 1 &&
    (LEGAL_FORMS.has(words.at(-1)!) ||
      (stripDescriptors && EMPLOYER_DESCRIPTORS.has(words.at(-1)!)))
  ) {
    words.pop();
  }
  return words.join(" ");
}

export function sameEmployer(left: string, right: string): boolean {
  const [a, b] = [normalizeText(left), normalizeText(right)];
  if (!a || !b || UNSTATED.has(a) || UNSTATED.has(b) || a === b) return true;
  return employerName(left) === employerName(right);
}

/** Employer spellings on listings already linked to the same specific form. */
export function compatibleApplyTargetEmployer(
  left: string,
  right: string,
): boolean {
  if (sameEmployer(left, right)) return true;
  const a = employerName(left, true).replace(/[^\p{L}\p{N}]/gu, "");
  const b = employerName(right, true).replace(/[^\p{L}\p{N}]/gu, "");
  return a !== "" && a === b;
}

/** The end of a role prefix's key range: "|" is followed by "}". */
export const roleRangeEnd = (prefix: string) => `${prefix.slice(0, -1)}}`;

type ListingIdentity = Pick<FoundJob, "company" | "title" | "url"> & {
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
 * True when a normalized destination URL structurally carries a unique
 * requisition/posting identifier (UUID leaf, posting container + strong ID
 * leaf such as `/jobs/7776635`, `/p/<hex-id>-slug`, Workday `_JR102884`, or an
 * explicit unique posting-ID query parameter). Shared or regional portals such
 * as `/apply/europe` or `/intake/shared-42` return false.
 */
export function hasUniquePostingTarget(target: string): boolean {
  return hasUniquePostingTargetWithCheck(target, isNonPostingApplyParsed);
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

/**
 * Whether two applications that reached the same form `target` belong to
 * one employer, by the rule `sameApplyPosting` uses: a unique posting target
 * names one opening whatever each board calls its employer ("Helios" and
 * "Helios Operations Limited", or an agency and its client). A form without
 * a posting ID (a regional `/apply/europe` or an agency `/intake/shared-42`)
 * serves many employers, so it counts only for compatible employer names.
 * An unknown employer (null) never matches on such a form: the URL alone
 * cannot say whose answers or decisions these are.
 */
export function sameFormEmployer(
  target: string,
  left: string | null,
  right: string | null,
): boolean {
  if (hasUniquePostingTarget(target)) return true;
  return (
    left !== null && right !== null && compatibleApplyTargetEmployer(left, right)
  );
}

// Only a unique destination can double as a known URL. Once shared, keep
// each owner indexed separately so another copy can find either role.
const applyPrefix = (target: string) => `apply:${target.length}:${target}|`;

function sharedOwners(sql: Statements, target: string): number[] {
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
function sameHostSite(left: string, right: string): boolean {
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
function boardListingsOf(company: string, urls: Iterable<string>): string[] {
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

interface CompanyUrlTokens {
  compact: string;
  firstWord: string;
  firstTwoWords: string;
}

function companyUrlTokens(company: string): CompanyUrlTokens | null {
  const normalized = employerName(company);
  if (!normalized || UNSTATED.has(normalized)) return null;
  const compact = normalized.replace(/[^\p{L}\p{N}]/gu, "");
  if (compact.length < 3) return null;
  const words = normalized.split(" ").filter(Boolean);
  const firstWord = words[0] ?? "";
  const firstTwoWords =
    words.length >= 2 ? `${words[0]}${words[1]}` : "";
  return { compact, firstWord, firstTwoWords };
}

function matchesCompanyUrlParsed(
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
  const firstSegment = rawFirst
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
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

export interface RecordedApplicationUrlSource {
  executionJson?: string | null | undefined;
  reviewJson?: string | null | undefined;
  outcomeJson?: string | null | undefined;
}

export function isApiEndpointPath(url: string): boolean {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    return pathname.startsWith("/api/") || pathname.includes("/api/v");
  } catch {
    return false;
  }
}

type ParsedOutcomeJson = {
  outcome?: string;
  evidence?: { destination?: { origin?: string; safePath?: string } }[];
};

type ParsedExecutionJson = {
  stepReceipts?: { kind?: string; url?: string | null }[];
  replay?: { lastUrl?: string | null } | null;
  blocker?: { url?: string | null } | null;
};

type ParsedReviewJson = {
  pageUrl?: string | null;
};

function parseRecordedJsonObject<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as T) : null;
  } catch {
    // Ignore malformed legacy JSON.
    return null;
  }
}

function collectAuthoritativeSendUrlsFromParsed(
  outcome: ParsedOutcomeJson | null,
  execution: ParsedExecutionJson | null,
  review: ParsedReviewJson | null,
): string[] {
  const authoritative: string[] = [];
  if (outcome?.outcome === "submitted" && Array.isArray(outcome.evidence)) {
    for (let i = outcome.evidence.length - 1; i >= 0; i--) {
      const entry = outcome.evidence[i];
      const origin = entry?.destination?.origin?.trim();
      const safePath = entry?.destination?.safePath?.trim();
      if (origin && safePath) authoritative.push(`${origin}${safePath}`);
    }
  }
  if (Array.isArray(execution?.stepReceipts)) {
    for (let i = execution.stepReceipts.length - 1; i >= 0; i--) {
      const step = execution.stepReceipts[i];
      if (step?.kind === "final" && typeof step.url === "string")
        authoritative.push(step.url);
    }
  }
  if (typeof review?.pageUrl === "string") {
    authoritative.push(review.pageUrl);
  }
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const raw of authoritative) {
    const sanitized = sanitizeRecordedUrl(raw);
    if (!sanitized || !isSpecificApplyUrl(sanitized)) continue;
    const norm = normalizeUrl(sanitized);
    if (seen.has(norm)) continue;
    seen.add(norm);
    valid.push(sanitized);
  }
  return valid;
}

function pickAuthoritativeSendUrl(candidates: readonly string[]): string | null {
  if (!candidates.length) return null;
  return candidates.find((url) => !isApiEndpointPath(url)) ?? candidates[0]!;
}

/**
 * Extracts the single authoritative send URL for a submitted application
 * (confirmed/submitted send_outcomes destination, final stepReceipt, or
 * review_json.pageUrl), ignoring earlier intermediate navigation receipts.
 * Strips userinfo and sensitive/credential query parameters.
 */
export function extractAuthoritativeSendUrl(
  source: RecordedApplicationUrlSource,
): string | null {
  const outcome = parseRecordedJsonObject<ParsedOutcomeJson>(source.outcomeJson);
  const execution = parseRecordedJsonObject<ParsedExecutionJson>(
    source.executionJson,
  );
  const review = parseRecordedJsonObject<ParsedReviewJson>(source.reviewJson);
  return pickAuthoritativeSendUrl(
    collectAuthoritativeSendUrlsFromParsed(outcome, execution, review),
  );
}

/**
 * Extracts specific, non-junk, credential-stripped employer/form URLs recorded
 * during an application attempt (authoritative send URL first, followed by
 * additional observed step/outcome URLs), deduplicated by canonical URL.
 */
export function extractRecordedApplicationUrls(
  source: RecordedApplicationUrlSource,
): string[] {
  const outcome = parseRecordedJsonObject<ParsedOutcomeJson>(source.outcomeJson);
  const execution = parseRecordedJsonObject<ParsedExecutionJson>(
    source.executionJson,
  );
  const review = parseRecordedJsonObject<ParsedReviewJson>(source.reviewJson);
  const authoritativeCandidates = collectAuthoritativeSendUrlsFromParsed(
    outcome,
    execution,
    review,
  );
  const authoritative = pickAuthoritativeSendUrl(authoritativeCandidates);
  const candidates: string[] = authoritative ? [authoritative] : [];
  candidates.push(...authoritativeCandidates);
  if (execution) {
    if (
      typeof execution.replay?.lastUrl === "string" &&
      execution.replay.lastUrl
    ) {
      candidates.push(execution.replay.lastUrl);
    }
    if (typeof execution.blocker?.url === "string" && execution.blocker.url) {
      candidates.push(execution.blocker.url);
    }
    if (Array.isArray(execution.stepReceipts)) {
      for (const step of execution.stepReceipts) {
        if (step?.kind !== "final" && step?.url) candidates.push(step.url);
      }
    }
  }
  if (Array.isArray(outcome?.evidence)) {
    for (const entry of outcome.evidence) {
      const origin = entry?.destination?.origin?.trim();
      const safePath = entry?.destination?.safePath?.trim();
      if (origin && safePath) candidates.push(`${origin}${safePath}`);
    }
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of candidates) {
    const sanitized = sanitizeRecordedUrl(raw);
    if (!sanitized || !isSpecificApplyUrl(sanitized)) continue;
    const norm = normalizeUrl(sanitized);
    if (seen.has(norm)) continue;
    seen.add(norm);
    result.push(sanitized);
  }
  return result;
}

/**
 * Submitted jobs whose authoritative send URL (from application_details final
 * receipt / review_json or submitted send_outcomes) normalizes to this employer
 * posting target, even when the submitted job stored `apply_url = NULL` and a
 * slightly different title. Earlier intermediate receipts never link a job.
 */
export function findSentJobsByRecordedUrl(
  sql: Statements,
  targetNormUrl: string,
  company: string,
): number[] {
  // employerApplyTarget can only return null or the same normalized URL.
  // Read the employer here because a merge can change it between targets.
  const ids = sentJobIdsForUrl(sql, targetNormUrl);
  if (!ids) return [];
  const uniqueTarget = hasUniquePostingTarget(targetNormUrl);
  const jobLookup = sql("SELECT company FROM jobs WHERE id = ?");
  return [...ids]
    .filter((id) => {
      const job = jobLookup.get(id) as { company: string } | undefined;
      if (!job) return false;
      return uniqueTarget || compatibleApplyTargetEmployer(job.company, company);
    })
    .sort((a, b) => a - b);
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

/**
 * Two postings carrying distinct non-empty source requisition IDs (`id:` keys)
 * on the same source/board are distinct requisitions and must never collapse.
 */
export function sourceIdsConflict(
  left: ReadonlyMap<string, ReadonlySet<string>>,
  right: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  for (const [sourceId, leftIds] of left) {
    const rightIds = right.get(sourceId);
    if (!leftIds.size || !rightIds?.size) continue;
    let overlaps = false;
    for (const reqId of leftIds) {
      if (rightIds.has(reqId)) {
        overlaps = true;
        break;
      }
    }
    if (!overlaps) return true;
  }
  return false;
}

/**
 * The board a listing URL belongs to, across its country and "www" hosts:
 * "al.linkedin.com" and "nl.linkedin.com" are one board, where two listings
 * with one title are two openings.
 */
export function boardOf(url: string): string {
  try {
    const labels = new URL(url).hostname
      .toLowerCase()
      .replace(/^www\./u, "")
      .split(".");
    return (labels.length >= 3 ? labels.slice(1) : labels).join(".");
  } catch {
    return url.toLowerCase();
  }
}

interface PostingFacts {
  location: string;
  boards: Set<string>;
  listings: Set<string>;
  employerListings: Set<string>;
  targets: Set<string>;
  portals: Set<string>;
  portalPostingKeys: Set<string>;
  sourceIds: Map<string, Set<string>>;
  requisitionIds: Set<string>;
  listingRequisitionIds: Set<string>;
  formRequisitionIds: Set<string>;
  sent: Set<string>;
}

interface CachedPostingFacts {
  facts: PostingFacts;
  companyTokens: CompanyUrlTokens | null;
  jobUrl: string;
  sites: Set<string>;
}

function trackPostingFactsChanges(
  table: string,
  options: {
    updateColumns: string;
    when?: { insert?: string; update?: string; delete?: string };
  },
): string {
  const trigger = (
    event: "INSERT" | "DELETE" | "UPDATE",
    action: string,
    condition?: string,
  ) =>
    `CREATE TEMP TRIGGER IF NOT EXISTS posting_facts_${table}_${event}
      AFTER ${action} ON main.${table}${condition ? `\n      WHEN ${condition}` : ""}
      BEGIN UPDATE posting_facts_revision SET revision = total_changes() + 1, writes = writes + 1; END;`;
  return [
    trigger("INSERT", "INSERT", options.when?.insert),
    trigger("DELETE", "DELETE", options.when?.delete),
    trigger(
      "UPDATE",
      `UPDATE OF ${options.updateColumns}`,
      options.when?.update,
    ),
  ].join("\n");
}

/**
 * Tracks changes to saved posting identity inputs (`jobs`, `job_sightings`,
 * and `id:` `job_keys`) using a TEMP revision table so `savedPostingFacts`
 * can reuse cached per-job facts across merges while automatically invalidating
 * on direct SQL, rollbacks, resets, or other-connection writes.
 */
export const POSTING_FACTS_INDEX_SCHEMA = `
  CREATE TEMP TABLE IF NOT EXISTS posting_facts_revision(revision INTEGER NOT NULL, writes INTEGER NOT NULL);
  DELETE FROM temp.posting_facts_revision;
  INSERT INTO temp.posting_facts_revision VALUES (total_changes() + 1, 0);
  ${trackPostingFactsChanges("jobs", {
    updateColumns: "id, company, location, url, apply_url, rowid, _rowid_, oid",
    when: {
      update:
        "OLD.id IS NOT NEW.id OR OLD.company IS NOT NEW.company OR OLD.location IS NOT NEW.location OR OLD.url IS NOT NEW.url OR OLD.apply_url IS NOT NEW.apply_url",
    },
  })}
  ${trackPostingFactsChanges("job_sightings", {
    updateColumns: "job_id, url, site, apply_url",
    when: {
      update:
        "OLD.job_id IS NOT NEW.job_id OR OLD.url IS NOT NEW.url OR OLD.site IS NOT NEW.site OR OLD.apply_url IS NOT NEW.apply_url",
    },
  })}
  ${trackPostingFactsChanges("job_keys", {
    updateColumns: "key, job_id",
    when: {
      insert:
        "(NEW.key >= 'id:' AND NEW.key < 'id;') OR (NEW.key >= 'req:' AND NEW.key < 'req;')",
      delete:
        "(OLD.key >= 'id:' AND OLD.key < 'id;') OR (OLD.key >= 'req:' AND OLD.key < 'req;')",
      update:
        "(OLD.key >= 'id:' AND OLD.key < 'id;') OR (NEW.key >= 'id:' AND NEW.key < 'id;') OR (OLD.key >= 'req:' AND OLD.key < 'req;') OR (NEW.key >= 'req:' AND NEW.key < 'req;')",
    },
  })}
`;

// Count all retained rows, including sightings and source IDs of a single
// widely syndicated opening. An oversized result is still used for this read.
const MAX_CACHED_ROWS = 8192;

interface PostingRevision {
  version: string;
  writes: number;
}

interface PostingFactsCache {
  revision: PostingRevision;
  rows: number;
  entries: Map<number, CachedPostingFacts>;
}

const postingFactsCaches = new WeakMap<Statements, PostingFactsCache>();

function postingFactsRevision(sql: Statements): PostingRevision | undefined {
  if (
    !postingFactsCaches.has(sql) &&
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='table' AND name='posting_facts_revision'",
    ).get()
  )
    return undefined;
  return sql(`SELECT revision || ':' || data_version AS version, writes
    FROM temp.posting_facts_revision, pragma_data_version`).get() as
    | PostingRevision
    | undefined;
}

function syncPostingFactsCache(sql: Statements): PostingFactsCache | undefined {
  const revision = postingFactsRevision(sql);
  if (!revision) return undefined;
  const existing = postingFactsCaches.get(sql);
  if (existing?.revision.version === revision.version) return existing;
  const fresh = {
    revision,
    rows: 0,
    entries: new Map<number, CachedPostingFacts>(),
  };
  postingFactsCaches.set(sql, fresh);
  return fresh;
}

function reserveRows(cache: PostingFactsCache, rows: number): boolean {
  if (cache.rows + rows > MAX_CACHED_ROWS) {
    cache.entries.clear();
    cache.rows = 0;
    return false;
  }
  cache.rows += rows;
  return true;
}

function addPostingSourceId(
  sourceIds: Map<string, Set<string>>,
  key: string,
): void {
  const sep = key.indexOf(":", 3);
  if (sep <= 3 || sep === key.length - 1) return;
  const sourceId = key.slice(3, sep);
  const reqId = key.slice(sep + 1);
  let ids = sourceIds.get(sourceId);
  if (!ids) {
    ids = new Set<string>();
    sourceIds.set(sourceId, ids);
  }
  ids.add(reqId);
}

function addPostingRequisitionKey(
  requisitionIds: Set<string>,
  key: string,
): void {
  const sep = key.indexOf("|", 4);
  if (sep <= 4) return;
  const reqId = key.slice(4, sep);
  if (reqId) requisitionIds.add(reqId);
}

function addPostingRow(
  facts: PostingFacts,
  tokens: CompanyUrlTokens | null,
  row: { url: string; apply_url: string | null },
  boardListings: readonly string[] = [],
): void {
  let parsed: URL | null = null;
  try {
    parsed = new URL(row.url.trim());
  } catch {
    parsed = null;
  }
  if (parsed) {
    const labels = parsed.hostname
      .toLowerCase()
      .replace(/^www\./u, "")
      .split(".");
    facts.boards.add((labels.length >= 3 ? labels.slice(1) : labels).join("."));
    const nonPosting = isNonPostingApplyParsed(parsed);
    stripTrackingInPlace(parsed);
    const listing = formatNormalizedUrl(parsed);
    facts.listings.add(listing);
    const isEmployerListing =
      tokens !== null &&
      !nonPosting &&
      isSpecificCleanedUrl(parsed) &&
      matchesCompanyUrlParsed(parsed, tokens);
    if (isEmployerListing) {
      facts.employerListings.add(listing);
    }
    if (!nonPosting) {
      const urlReq = extractUrlRequisitionId(row.url);
      if (urlReq && namesEmployerRequisition(urlReq, isEmployerListing)) {
        facts.requisitionIds.add(urlReq.id);
        facts.listingRequisitionIds.add(urlReq.id);
      }
    }
  } else {
    facts.boards.add(row.url.toLowerCase());
    facts.listings.add(row.url.trim().toLowerCase());
  }
  if (row.apply_url) {
    const target = employerApplyTarget(row.url, row.apply_url);
    const applyReq = isNonPostingApplyUrl(row.apply_url)
      ? null
      : extractUrlRequisitionId(row.apply_url);
    if (applyReq) facts.formRequisitionIds.add(applyReq.id);
    if (target) {
      facts.targets.add(target);
      if (
        applyReq &&
        (applyReq.explicitAtsParam ||
          !isBoardRedirect(row.apply_url, boardListings))
      )
        facts.requisitionIds.add(applyReq.id);
    }
    const portal = offBoardApplyPortal(row.url, row.apply_url);
    if (portal) facts.portals.add(portal);
    const portalPostingKey = offBoardPortalPostingKey(row.url, row.apply_url);
    if (portalPostingKey) facts.portalPostingKeys.add(portalPostingKey);
  }
}

// Keep the listing separate from the off-board form. A board's own apply
// route is not an employer form, but a direct employer listing can itself
// be the posting another board points to.
function postingFacts(
  job: {
    company: string;
    location: string;
    url: string;
    apply_url: string | null;
  },
  boardListings: readonly string[] = [],
): CachedPostingFacts {
  const { company, location } = job;
  const facts: PostingFacts = {
    location,
    boards: new Set<string>(),
    listings: new Set<string>(),
    employerListings: new Set<string>(),
    targets: new Set<string>(),
    portals: new Set<string>(),
    portalPostingKeys: new Set<string>(),
    sourceIds: new Map(),
    requisitionIds: new Set<string>(),
    listingRequisitionIds: new Set<string>(),
    formRequisitionIds: new Set<string>(),
    sent: new Set(),
  };
  const companyTokens = companyUrlTokens(company);
  addPostingRow(facts, companyTokens, job, boardListings);
  return { facts, companyTokens, jobUrl: job.url, sites: new Set() };
}

function loadCachedPostingFacts(
  sql: Statements,
  id: number,
  cache = syncPostingFactsCache(sql),
): CachedPostingFacts {
  const hit = cache?.entries.get(id);
  if (hit) return hit;

  const job = sql(
    "SELECT company, location, url, apply_url FROM jobs WHERE id = ?",
  ).get(id) as {
    company: string;
    location: string;
    url: string;
    apply_url: string | null;
  };
  const sightings = sql(
    "SELECT url, site, apply_url FROM job_sightings WHERE job_id = ?",
  ).all(id) as { url: string; site: string; apply_url: string | null }[];
  // The saved job's listing and application link can come from two boards.
  const boards = boardListingsOf(job.company, [
    job.url,
    ...sightings.map((sighting) => sighting.url),
  ]);
  const entry = postingFacts(job, boards);
  for (const sighting of sightings) {
    entry.sites.add(sighting.site);
    addPostingRow(entry.facts, entry.companyTokens, sighting, boards);
  }
  const keys = sql(
    `SELECT key FROM job_keys
     WHERE job_id = ?
       AND ((key >= 'id:' AND key < 'id;') OR (key >= 'req:' AND key < 'req;'))`,
  ).all(id) as { key: string }[];
  for (const row of keys) {
    if (row.key.startsWith("req:"))
      addPostingRequisitionKey(entry.facts.requisitionIds, row.key);
    else addPostingSourceId(entry.facts.sourceIds, row.key);
  }
  if (cache && reserveRows(cache, 1 + sightings.length + keys.length))
    cache.entries.set(id, entry);
  return entry;
}

// Reconciliation callers get a snapshot. The hot matching path only reads
// these sets and can share them without copying every prior sighting.
export function savedPostingFacts(sql: Statements, id: number): PostingFacts {
  return structuredClone(postingFactsForMatch(sql, id));
}

function postingFactsForMatch(sql: Statements, id: number): PostingFacts {
  const { facts: base, jobUrl } = loadCachedPostingFacts(sql, id);
  const sent = sentPages(sql, id);
  let targets = base.targets;
  if (sent.size > 0) {
    targets = new Set(base.targets);
    // A board redirect can leave the final send as the only record of the
    // employer requisition. Don't treat intermediate pages as destinations.
    for (const page of sent) {
      const url = `https://${page}`;
      const leaf = URL.parse(url)?.pathname.split("/").at(-1);
      if (
        leaf &&
        hasPostingIdentifierSegment(leaf) &&
        employerApplyTarget(jobUrl, url) &&
        sentJobIdsForUrl(sql, page)?.has(id)
      )
        targets.add(page);
    }
  }
  return { ...base, targets, sent };
}

function hasSetIntersection(
  left: ReadonlySet<string> | undefined,
  right: ReadonlySet<string> | undefined,
): boolean {
  if (!left?.size || !right?.size) return false;
  for (const value of left) {
    if (right.has(value)) return true;
  }
  return false;
}

// A target on the other side can identify an ATS tenant even when its
// name differs from the employer or one URL carries a locale prefix. Compare
// the complete normalized posting, never just the tenant or host.
function postingUrls(own: PostingFacts, other: PostingFacts): Set<string> {
  const urls = new Set([...own.targets, ...own.employerListings]);
  for (const target of other.targets) {
    const targetSite = siteOf(`https://${target}`);
    const targetTenant = tenantSiteOf(`https://${target}`);
    for (const listing of own.listings) {
      const listingSite = siteOf(`https://${listing}`);
      if (
        targetSite === listingSite ||
        targetTenant === tenantSiteOf(`https://${listing}`)
      ) {
        urls.add(listing);
      }
    }
  }
  return urls;
}

function distinctSameTenantUniqueListings(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  const rightByTenant = new Map<string, Set<string>>();
  for (const url of right) {
    if (!hasUniquePostingTarget(url)) continue;
    const tenant = tenantSiteOf(`https://${url}`);
    let set = rightByTenant.get(tenant);
    if (!set) {
      set = new Set();
      rightByTenant.set(tenant, set);
    }
    set.add(url);
  }
  if (!rightByTenant.size) return false;
  for (const url of left) {
    if (!hasUniquePostingTarget(url)) continue;
    const tenant = tenantSiteOf(`https://${url}`);
    const otherUrls = rightByTenant.get(tenant);
    if (!otherUrls) continue;
    if (!otherUrls.has(url)) return true;
  }
  return false;
}

/**
 * Different employer forms are different postings, and so are different
 * posting pages on one board. An employer's careers page and its ATS posting
 * are pages on two boards that can present one posting: they do not prove a
 * difference, and the other facts decide.
 */
function employerPagesConflict(
  left: PostingFacts,
  right: PostingFacts,
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
): boolean {
  if (!targetsConflict(a, b)) return false;
  if (targetsConflict(left.targets, right.targets)) return true;
  const boards = new Set([...a].map((page) => boardOf(`https://${page}`)));
  return [...b].some((page) => boards.has(boardOf(`https://${page}`)));
}

// Neither matching place nor a unique role can override different postings.
function compatiblePostings(left: PostingFacts, right: PostingFacts): boolean {
  if (sourceIdsConflict(left.sourceIds, right.sourceIds)) return false;
  if (requisitionIdsConflict(left, right)) return false;
  if (distinctSameTenantUniqueListings(left.listings, right.listings))
    return false;
  const a = postingUrls(left, right);
  const b = postingUrls(right, left);
  if (
    employerPagesConflict(left, right, a, b) ||
    sentElsewhere(left.sent, b) ||
    sentElsewhere(right.sent, a)
  )
    return false;
  // A rejected match on a shared intake URL must not be re-merged by
  // employer/title fallback. Preserve the same location distinction as
  // sameApplyPosting unless there is an actual shared posting identifier.
  if (
    hasSetIntersection(left.targets, right.targets) &&
    distinctSpecificPlaces(left.location, right.location) &&
    ![...left.targets].some(
      (target) => right.targets.has(target) && hasUniquePostingTarget(target),
    )
  )
    return false;
  if (
    !left.targets.size &&
    !right.targets.size &&
    hasSetIntersection(left.portals, right.portals)
  ) {
    return (
      hasSetIntersection(left.portalPostingKeys, right.portalPostingKeys) &&
      locationsCompatibleForPortalCollapse(left.location, right.location)
    );
  }
  return true;
}

// A mirror can point at another saved listing without making their owners
// duplicates. Compare the owners before a URL, card, or form joins them.
export function savedRequisitionsConflict(
  sql: Statements,
  left: number,
  right: number,
): boolean {
  return requisitionConflicts(sql)(left, right);
}

/**
 * The same for many pairs in a row. The saved facts are checked for changes
 * once, here, so nothing may be written while the answer is in use.
 */
export function requisitionConflicts(
  sql: Statements,
): (left: number, right: number) => boolean {
  const cache = syncPostingFactsCache(sql);
  return (left, right) => {
    const a = loadCachedPostingFacts(sql, left, cache).facts;
    const b = loadCachedPostingFacts(sql, right, cache).facts;
    return (
      sourceIdsConflict(a.sourceIds, b.sourceIds) ||
      requisitionIdsConflict(a, b)
    );
  };
}

// A board redirect alone cannot tie two different specific places to one
// employer posting. Keep broad or missing location labels inconclusive.
function conflictingPlaces(left: PostingFacts, right: PostingFacts): boolean {
  if (
    !left.employerListings.size ||
    right.targets.size ||
    right.employerListings.size
  )
    return false;
  for (const listing of left.employerListings)
    if (sentThrough(right.sent, listing)) return false;
  return distinctSpecificPlaces(left.location, right.location);
}

/** Only a unique compatible role on another board can be a mirror. */
export function samePostingCandidates(
  sql: Statements,
  prefix: string,
  own: PostingFacts,
  except?: number,
): number[] {
  const ids = sql(
    "SELECT DISTINCT job_id FROM job_keys WHERE key >= ? AND key < ? ORDER BY job_id",
  ).all(prefix, roleRangeEnd(prefix)) as { job_id: number }[];
  const candidates = new Map<number, PostingFacts>();
  for (const { job_id: id } of ids) {
    if (id === except) continue;
    const saved = postingFactsForMatch(sql, id);
    if (hasSetIntersection(own.boards, saved.boards)) continue;
    if (compatiblePostings(own, saved)) candidates.set(id, saved);
  }
  if (candidates.size > 1 && own.portalPostingKeys.size) {
    const linked = [...candidates.keys()].filter((id) =>
      hasSetIntersection(
        own.portalPostingKeys,
        candidates.get(id)!.portalPostingKeys,
      ),
    );
    if (linked.length) return linked;
  }
  // Location alone must not select one of several same-title openings.
  for (const saved of candidates.values()) {
    if (conflictingPlaces(own, saved) || conflictingPlaces(saved, own))
      return [];
  }
  return [...candidates.keys()];
}

/**
 * True when a saved board listing on the application link's site carries
 * the number the link names: the link is that board's redirect to the
 * posting, so the number is the board's (`board.example/l/1137410` for
 * `board.example/remote-jobs/frontend-engineer-acme-1137410`).
 */
function savedBoardCarriesNumber(
  sql: Statements,
  applyUrl: string,
  number: string,
  company: string,
): boolean {
  const form = normalizeUrl(applyUrl);
  const host = form.split("/", 1)[0];
  if (!host || !form.includes("/")) return false;
  const rows = sql(
    `SELECT key FROM job_keys
     WHERE key >= ? AND key < ? AND instr(lower(key), ?) > 0`,
  ).all(`url:${host}/`, `url:${host}0`, number) as { key: string }[];
  return rows.some(({ key }) => {
    const listing = key.slice("url:".length);
    return (
      listing !== form &&
      listingPath(listing)?.tokens.has(number) === true &&
      !isEmployerOrAtsListingUrl(`https://${listing}`, company)
    );
  });
}

/**
 * Removes the job's requisition keys that an earlier reading of its
 * addresses made and the current reading does not: a date or the digits of
 * a code at the end of a title slug (`deadline-301126`, `_R-060671`), or a
 * board's own number in its listing or redirect (`/l/1137410`). A key stays
 * when any of the job's addresses, forms, or the source's and employer's own
 * facts still give it, and when no address of the job shows the number at
 * all, since a source reported it. Returns the IDs dropped.
 */
export function dropMisreadRequisitionKeys(
  sql: Statements,
  jobId: number,
): string[] {
  const reqKeys = sql(
    "SELECT key FROM job_keys WHERE job_id = ? AND key >= 'req:' AND key < 'req;'",
  ).all(jobId) as { key: string }[];
  if (!reqKeys.length) return [];
  const job = sql("SELECT company, url, apply_url FROM jobs WHERE id = ?").get(
    jobId,
  ) as { company: string; url: string; apply_url: string | null } | undefined;
  if (!job) return [];
  const sightings = sql(
    "SELECT url, apply_url, source_id FROM job_sightings WHERE job_id = ?",
  ).all(jobId) as {
    url: string;
    apply_url: string | null;
    source_id: string;
  }[];
  const stored = sql(
    `SELECT json_extract(facts_json, '$.atsProvider') AS ats,
            json_extract(facts_json, '$.employerPosting.pageUrl') AS page_url,
            json_extract(facts_json, '$.employerPosting.sourceJobId') AS page_id
     FROM job_details WHERE job_id = ? AND json_valid(facts_json)`,
  ).get(jobId) as
    | { ats: unknown; page_url: unknown; page_id: unknown }
    | undefined;
  const text = (value: unknown) =>
    typeof value === "string" && value.trim() ? value : null;
  const hasAtsFact = text(stored?.ats) !== null;
  // As on save: a listing an ATS feed reported is the employer's own page.
  const employerPage = (url: string) =>
    hasAtsFact || isEmployerOrAtsListingUrl(url, job.company);
  const savedUrls = (
    sql(
      `SELECT key FROM job_keys WHERE job_id = ?
       AND ((key >= 'url:' AND key < 'url;') OR (key >= 'alias:' AND key < 'alias;'))`,
    ).all(jobId) as { key: string }[]
  ).map(({ key }) => `https://${key.slice(key.indexOf(":") + 1)}`);
  const rows = [job, ...sightings];
  const boards = boardListingsOf(
    job.company,
    rows.map((row) => row.url),
  );
  const given = new Set<string>();
  const misread = new Set<string>();
  const read = (url: string, trusted: boolean) => {
    if (isNonPostingApplyUrl(url)) return;
    const extracted = extractUrlRequisitionId(url);
    if (extracted)
      (namesEmployerRequisition(extracted, trusted) ? given : misread).add(
        extracted.id,
      );
    for (const number of unreadSlugNumbers(url)) misread.add(number);
  };
  for (const url of [...rows.map((row) => row.url), ...savedUrls])
    read(url, employerPage(url));
  for (const row of rows) {
    if (!row.apply_url || isNonPostingApplyUrl(row.apply_url)) continue;
    const target = employerApplyTarget(row.url, row.apply_url);
    const redirect = target !== null && isBoardRedirect(row.apply_url, boards);
    read(
      row.apply_url,
      (target !== null && !redirect) ||
        isEmployerOrAtsListingUrl(row.apply_url, job.company),
    );
  }
  const pageUrl = text(stored?.page_url);
  if (pageUrl) read(pageUrl, true);
  const pageId = normalizeRequisitionId(text(stored?.page_id));
  if (pageId) given.add(pageId);
  // A source's own ID names the employer's requisition on its own pages.
  const employerSources = new Set(
    sightings.filter((s) => employerPage(s.url)).map((s) => s.source_id),
  );
  for (const { key } of sql(
    "SELECT key FROM job_keys WHERE job_id = ? AND key >= 'id:' AND key < 'id;'",
  ).all(jobId) as { key: string }[]) {
    const sep = key.indexOf(":", 3);
    if (sep <= 3 || !employerSources.has(key.slice(3, sep))) continue;
    const id = normalizeRequisitionId(key.slice(sep + 1));
    if (id) given.add(id);
  }
  const dropped: string[] = [];
  const remove = sql("DELETE FROM job_keys WHERE key = ?");
  for (const { key } of reqKeys) {
    const sep = key.indexOf("|", 4);
    const id = sep > 4 ? key.slice(4, sep) : "";
    if (!id || !misread.has(id) || given.has(id)) continue;
    remove.run(key);
    dropped.push(id);
  }
  return dropped;
}

interface JobKeys {
  /** Each one alone proves the same job, strongest first. */
  strong: string[];
  /** Normalized listing URLs (canonical and any observed redirect/card aliases). */
  listingUrls: Set<string>;
  /** Canonical employer/ATS requisition IDs extracted from URLs, targets, and employer facts. */
  requisitionIds: Set<string>;
  /** Those read only from the application link, which can be a board's redirect. */
  formOnlyRequisitionIds: Set<string>;
  /** Same title, employer and place: the same job only across sites. */
  facts: string | null;
  /** Same employer and title on another board, decided with its apply target. */
  role: string | null;
  target: string | null;
  site: string;
}

function factsKey(
  job: Pick<FoundJob, "title" | "company" | "location">,
): string | null {
  const title = normalizeText(job.title);
  const company = employerName(job.company);
  const location = normalizeText(job.location);
  return title && company && location
    ? `facts:${title}|${company}|${location}`
    : null;
}

function keysOf(job: FoundJob): JobKeys {
  const listing = normalizeUrl(job.url);
  const strong: string[] = [];
  if (job.sourceJobId?.trim()) {
    strong.push(`id:${job.sourceId}:${job.sourceJobId.trim().toLowerCase()}`);
  }
  strong.push(`url:${listing}`);
  const listingUrls = new Set<string>([listing]);
  for (const raw of [
    ...(job.alternateUrls ?? []),
    ...(job.listingCardEvidence ? [job.listingCardEvidence.url] : []),
  ]) {
    const normalized = normalizeUrl(raw);
    if (!normalized || listingUrls.has(normalized)) continue;
    listingUrls.add(normalized);
    strong.push(`url:${normalized}`);
  }
  // A destination is candidate evidence, never a standalone listing key.
  const hasAtsFact = Boolean(job.facts?.atsProvider?.trim());
  const ownEmployerUrl =
    hasAtsFact || isEmployerOrAtsListingUrl(job.url, job.company);
  const offBoardTarget = employerApplyTarget(job.url, job.applyUrl);
  const target =
    offBoardTarget ??
    (ownEmployerUrl &&
    job.applyUrl &&
    isSpecificApplyUrl(job.applyUrl) &&
    normalizeUrl(job.applyUrl) !== listing
      ? normalizeUrl(job.applyUrl)
      : null);
  const requisitionIds = new Set<string>();
  const formRequisitionIds = new Set<string>();
  const addUrlReq = (
    raw: string,
    trustedEmployer: boolean,
    into: Set<string> = requisitionIds,
  ) => {
    if (isNonPostingApplyUrl(raw)) return;
    const extracted = extractUrlRequisitionId(raw);
    if (extracted && namesEmployerRequisition(extracted, trustedEmployer)) {
      // An ATS parameter names the employer's posting wherever it appears.
      (extracted.explicitAtsParam ? requisitionIds : into).add(extracted.id);
    }
  };
  addUrlReq(job.url, ownEmployerUrl);
  if (job.applyUrl)
    addUrlReq(job.applyUrl, offBoardTarget !== null, formRequisitionIds);
  for (const alt of job.alternateUrls ?? []) {
    addUrlReq(alt, hasAtsFact || isEmployerOrAtsListingUrl(alt, job.company));
  }
  if (ownEmployerUrl && job.sourceJobId?.trim()) {
    const id = normalizeRequisitionId(job.sourceJobId);
    if (id) requisitionIds.add(id);
  }
  if (job.facts?.employerPosting) {
    addUrlReq(job.facts.employerPosting.pageUrl, true);
    const empId = normalizeRequisitionId(job.facts.employerPosting.sourceJobId);
    if (empId) requisitionIds.add(empId);
  }
  const formOnlyRequisitionIds = new Set<string>();
  for (const id of formRequisitionIds) {
    if (!requisitionIds.has(id)) formOnlyRequisitionIds.add(id);
    requisitionIds.add(id);
  }
  return {
    strong,
    listingUrls,
    requisitionIds,
    formOnlyRequisitionIds,
    facts: factsKey(job),
    role: rolePrefix(job.company, job.title),
    target,
    site: siteOf(job.url),
  };
}

type KeyMatch = { job_id: number; stage: JobStage; found_by: string | null };

// Only the mirror's listing evidence changes owner. A move, fit, resume,
// application or send belongs to the job on which it was recorded.
function moveMirror(sql: Statements, from: number, to: number, keys: JobKeys) {
  const moveKey = sql("UPDATE job_keys SET job_id=? WHERE job_id=? AND key=?");
  for (const key of keys.strong) moveKey.run(to, from, key);
  const original = sql(
    "SELECT title, company, location FROM jobs WHERE id=?",
  ).get(from) as Pick<FoundJob, "title" | "company" | "location">;
  if (keys.facts && keys.facts !== factsKey(original))
    moveKey.run(to, from, keys.facts);
  for (const url of keys.listingUrls) {
    moveKey.run(to, from, `alias:${url}`);
    sql(
      "UPDATE listing_card_evidence SET job_id=? WHERE job_id=? AND url=?",
    ).run(to, from, url);
  }
  const rows = sql("SELECT url FROM job_sightings WHERE job_id=?").all(
    from,
  ) as {
    url: string;
  }[];
  for (const { url } of rows) {
    if (!keys.listingUrls.has(normalizeUrl(url))) continue;
    sql(
      "UPDATE OR IGNORE job_sightings SET job_id=? WHERE job_id=? AND url=?",
    ).run(to, from, url);
    sql("DELETE FROM job_sightings WHERE job_id=? AND url=?").run(from, url);
  }
  sql(
    "UPDATE jobs SET source_count=(SELECT count(DISTINCT site) FROM job_sightings WHERE job_id=?) WHERE id=?",
  ).run(from, from);
}

function toMs(iso: string | null): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Writes one batch of found jobs in the caller's transaction. A job that
 * shares a key with a saved one is merged into it and keeps its stage, so a
 * repeat search adds only new jobs and never brings back a hidden one.
 */
export function writeFoundJobs(
  sql: Statements,
  searchId: string | null,
  jobs: readonly FoundJob[],
  now: number,
): SaveFoundJobsResult & { mergedStages: Set<JobStage> } {
  const added: number[] = [];
  const hidden: number[] = [];
  const merged = new Set<number>();
  const alreadySaved = new Set<number>();
  const mergedStages = new Set<JobStage>();
  const ids: number[] = [];
  const findKey = sql(
    "SELECT k.job_id, j.stage, j.found_by, j.company FROM job_keys k JOIN jobs j ON j.id = k.job_id WHERE k.key = ?",
  );
  const sameSite = sql(
    "SELECT 1 FROM job_sightings WHERE job_id = ? AND site = ? LIMIT 1",
  );
  const jobMatch = sql(
    "SELECT id AS job_id, stage, found_by FROM jobs WHERE id = ?",
  );
  const addKey = sql(
    "INSERT OR IGNORE INTO job_keys (key, job_id) VALUES (?, ?)",
  );
  const addSighting = sql(
    `INSERT INTO job_sightings (job_id, url, site, source_id, source_label, apply_url, seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (job_id, url) DO UPDATE SET seen_at = excluded.seen_at,
       apply_url = CASE WHEN ? THEN excluded.apply_url ELSE coalesce(excluded.apply_url, apply_url) END`,
  );
  const insertJob = sql(
    `INSERT INTO jobs (stage, stage_at, stage_note, title, company, location, work_modes,
       salary_text, posted_at, found_at, seen_at, found_by, source_label, url, apply_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertDetails = sql(
    `INSERT INTO job_details (job_id, description, summary, seniority, employment_type,
       salary_min, salary_max, salary_currency, facts_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const refreshJob = (count: string) =>
    sql(
      `UPDATE jobs SET seen_at = max(seen_at, ?), last_seen_by = coalesce(?, last_seen_by),
       salary_text = coalesce(salary_text, ?),
       posted_at = CASE WHEN posted_at = 0 OR ? THEN ? ELSE posted_at END,
       apply_url = CASE WHEN ? THEN ? ELSE coalesce(apply_url, ?) END,
       work_modes = CASE WHEN work_modes = 0 THEN ? ELSE work_modes END,
       source_count = ${count}
     WHERE id = ?`,
    );
  const recountSources = refreshJob(
    "(SELECT count(DISTINCT site) FROM job_sightings WHERE job_id = ?)",
  );
  const knownSources = refreshJob("?");
  const existingSightingStmt = sql(
    "SELECT 1 FROM job_sightings WHERE job_id = ? AND url = ?",
  );
  const rebindListing = sql(
    `UPDATE jobs SET title=?, company=?, location=?, work_modes=?, salary_text=?, apply_url=? WHERE id=?`,
  );
  const oldListing = sql("SELECT url, apply_url FROM jobs WHERE id=?");
  const refreshDetails = sql(
    `UPDATE job_details SET
       description = CASE WHEN ? THEN ?
         WHEN coalesce(json_extract(facts_json, '$.fullListingRead'), 0) = 0 AND length(?) > length(description) THEN ?
         ELSE description END,
       facts_json = CASE WHEN ? THEN json_patch(
         CASE WHEN ? THEN json_set(facts_json, '$.employerPosting', json(?))
           ELSE facts_json END, ?
       ) ELSE facts_json END,
       summary = CASE WHEN ? THEN ? ELSE coalesce(summary, ?) END,
       seniority = CASE WHEN ? THEN ? ELSE coalesce(seniority, ?) END,
       employment_type = CASE WHEN ? THEN ? ELSE coalesce(employment_type, ?) END,
       salary_min = CASE WHEN ? THEN ? ELSE coalesce(salary_min, ?) END,
       salary_max = CASE WHEN ? THEN ? ELSE coalesce(salary_max, ?) END,
       salary_currency = CASE WHEN ? THEN ? ELSE coalesce(salary_currency, ?) END
     WHERE job_id = ?`,
  );

  for (const job of jobs) {
    const cache = syncPostingFactsCache(sql);
    let joinedOtherJobs = false;
    const applyUrl = sanitizeApplyUrl(job.applyUrl);
    const fullRead = job.facts?.fullListingRead === true ? 1 : 0;
    const keys = keysOf({ ...job, applyUrl });
    // A board's redirect carried by another board names the board's
    // number: it neither finds nor keys the employer's requisition.
    for (const reqId of keys.formOnlyRequisitionIds)
      if (
        applyUrl &&
        savedBoardCarriesNumber(sql, applyUrl, reqId, job.company)
      )
        keys.requisitionIds.delete(reqId);
    let match: KeyMatch | undefined;
    const targetOwner = keys.target
      ? (findKey.get(`url:${keys.target}`) as KeyMatch | undefined)
      : undefined;
    const mirrors = new Map<number, KeyMatch>();
    let incomingEntry: CachedPostingFacts | undefined;
    const incomingFacts = () => {
      if (!incomingEntry) {
        incomingEntry = postingFacts({ ...job, apply_url: applyUrl });
        if (job.sourceJobId?.trim())
          incomingEntry.facts.sourceIds.set(
            job.sourceId,
            new Set([job.sourceJobId.trim().toLowerCase()]),
          );
        for (const reqId of keys.requisitionIds)
          incomingEntry.facts.requisitionIds.add(reqId);
      }
      return incomingEntry.facts;
    };
    const otherMatches = new Set<number>();
    for (const key of keys.strong) {
      const found = findKey.get(key) as
        | (KeyMatch & { company: string })
        | undefined;
      if (!found) continue;
      // A board's repeated number can represent multiple employers.
      if (key.startsWith("id:") && !sameEmployer(found.company, job.company))
        continue;
      if (mirrors.has(found.job_id) || found.job_id === match?.job_id) continue;
      if (keys.target && found.job_id !== targetOwner?.job_id) {
        const { jobUrl, facts } = loadCachedPostingFacts(sql, found.job_id);
        // An earlier cross-board match was provisional. Its new destination
        // can identify a different requisition even before that job is saved.
        if (
          !keys.listingUrls.has(normalizeUrl(jobUrl)) &&
          boardOf(jobUrl) !== boardOf(job.url) &&
          !facts.listings.has(keys.target) &&
          ((targetOwner &&
            savedRequisitionsConflict(sql, found.job_id, targetOwner.job_id)) ||
            (!facts.targets.has(keys.target) &&
              siteOf(jobUrl) === siteOf(`https://${keys.target}`)))
        ) {
          mirrors.set(found.job_id, found);
          continue;
        }
      }
      if (!match) match = found;
      else otherMatches.add(found.job_id);
    }
    // A board can keep its posting number when the employer retitles the
    // posting: an earlier address of it differs only in its title words.
    for (const link of postingNumberLinks(sql, job)) {
      if (mirrors.has(link.jobId) || link.jobId === match?.job_id) continue;
      const found = jobMatch.get(link.jobId) as KeyMatch | undefined;
      if (!found) continue;
      if (!match) match = found;
      else otherMatches.add(link.jobId);
    }
    // Cross-domain exact requisition ID / UUID match for compatible employers
    // (collapses e.g. `linear.app/careers/<uuid>` <-> `jobs.ashbyhq.com/linear/<uuid>`,
    // `vercel.com/careers/<slug>-<id>` <-> `job-boards.greenhouse.io/vercel/jobs/<id>`,
    // `careers.nebius.com/?gh_jid=<id>` <-> `boards.greenhouse.io/nebius/jobs/<id>`).
    if (keys.requisitionIds.size > 0) {
      const incoming = incomingFacts();
      const reqScan = sql(
        `SELECT DISTINCT k.job_id, j.stage, j.found_by, j.company
         FROM job_keys k JOIN jobs j ON j.id = k.job_id
         WHERE k.key >= ? AND k.key < ?
         ORDER BY k.job_id`,
      );
      for (const reqId of keys.requisitionIds) {
        for (const found of reqScan.all(
          requisitionKeyPrefix(reqId),
          requisitionKeyRangeEnd(reqId),
        ) as (KeyMatch & { company: string })[]) {
          if (mirrors.has(found.job_id) || found.job_id === match?.job_id)
            continue;
          if (!compatibleRequisitionEmployer(found.company, job.company, reqId))
            continue;
          const savedFacts = loadCachedPostingFacts(sql, found.job_id).facts;
          if (
            sourceIdsConflict(incoming.sourceIds, savedFacts.sourceIds) ||
            requisitionIdsConflict(incoming, savedFacts)
          )
            continue;
          if (!match) match = found;
          else otherMatches.add(found.job_id);
        }
      }
    }
    if (match) {
      for (const other of otherMatches) {
        if (other === match.job_id) continue;
        const kept = joinSavedJobs(sql, match.job_id, other);
        if (kept !== null) {
          joinedOtherJobs = true;
          match = jobMatch.get(kept) as KeyMatch;
        }
      }
    }
    // A redirect may now tie a known listing to an earlier send or runtime-
    // observed form. Resolve the actual posting before weaker cross-board facts.
    if (keys.target) {
      const target = keys.target;
      const shared = sharedOwners(sql, target);
      const recorded = findSentJobsByRecordedUrl(sql, target, job.company);
      const owners = new Set([
        ...shared,
        ...sentThroughPosting(sql, keys.role, target),
        ...recorded,
      ]);
      if (targetOwner) owners.add(targetOwner.job_id);
      for (const other of owners) {
        if (other === match?.job_id || mirrors.has(other)) continue;
        const saved = sql(
          "SELECT company, title, url, location FROM jobs WHERE id=?",
        ).get(other) as ListingIdentity | undefined;
        if (
          !saved ||
          !sameApplyPosting(
            saved,
            job,
            target,
            !shared.length &&
              recorded.includes(other) &&
              sendRevealsPosting(sql, other, target),
          )
        )
          continue;
        // A board may publish multiple copies of one employer posting.
        // Distinct requisitions on the employer's own listings or distinct
        // same-board IDs on non-unique targets stay separate.
        if (!match && incomingFacts().requisitionIds.size) {
          const savedFacts = loadCachedPostingFacts(sql, other).facts;
          if (requisitionIdsConflict(incomingFacts(), savedFacts)) continue;
        }
        if (
          !match &&
          job.sourceJobId &&
          (!hasUniquePostingTarget(target) ||
            incomingFacts().employerListings.size > 0)
        ) {
          const savedFacts = loadCachedPostingFacts(sql, other).facts;
          if (
            sourceIdsConflict(incomingFacts().sourceIds, savedFacts.sourceIds) &&
            (!hasUniquePostingTarget(target) ||
              targetsConflict(
                incomingFacts().employerListings,
                savedFacts.employerListings,
              ))
          )
            continue;
        }
        if (!match) match = jobMatch.get(other) as KeyMatch;
        else {
          const kept = joinSavedJobs(sql, match.job_id, other);
          if (kept !== null) {
            joinedOtherJobs = true;
            match = jobMatch.get(kept) as KeyMatch;
          }
        }
      }
    }
    // Facts and role matches join another board's sighting of the posting.
    // That board's page never rewrites the saved listing's own facts.
    let otherBoard = false;
    if (!match && (keys.facts || keys.role)) {
      const incoming = incomingFacts();
      if (keys.facts) {
        const candidate = findKey.get(keys.facts) as KeyMatch | undefined;
        if (candidate && !sameSite.get(candidate.job_id, keys.site)) {
          const savedFacts = postingFactsForMatch(sql, candidate.job_id);
          // Two sources can share a parent domain. Use the posting and
          // tenant IDs to separate their openings, not the domain alone.
          if (compatiblePostings(incoming, savedFacts)) match = candidate;
        }
      }
      if (!match && keys.role) {
        const candidates = samePostingCandidates(sql, keys.role, incoming);
        if (candidates.length === 1)
          match = jobMatch.get(candidates[0]!) as KeyMatch;
      }
      otherBoard = Boolean(match);
    }

    // A job with a sent application keeps the employer, role and posting it
    // was applied to. Only its own listing's read rewrites them; any other
    // listing of it adds its sighting.
    const storedListingRow = match
      ? (oldListing.get(match.job_id) as {
          url: string;
          apply_url: string | null;
        })
      : undefined;
    const held =
      match !== undefined &&
      storedListingRow !== undefined &&
      hasSentApplication(sql, match.job_id) &&
      normalizeUrl(storedListingRow.url) !== normalizeUrl(job.url);
    if (held) otherBoard = true;
    // Even after a strong-key match (such as a repeat sighting of an
    // aggregator URL already linked to a canonical ATS job), treat an
    // incoming sighting from a different board as otherBoard unless it owns
    // the saved listing URL/alias or upgrades an aggregator row whose
    // apply_url already points at this employer board.
    if (match && storedListingRow && !otherBoard) {
      const normalizedStoredUrl = normalizeUrl(storedListingRow.url);
      const normalizedIncomingUrl = normalizeUrl(job.url);
      const ownUrlMatch =
        normalizedStoredUrl === normalizedIncomingUrl ||
        keys.listingUrls.has(normalizedStoredUrl) ||
        Boolean(
          sql("SELECT 1 FROM job_keys WHERE job_id=? AND key=?").get(
            match.job_id,
            `alias:${normalizedIncomingUrl}`,
          ),
        );
      const upgradingFromAggregatorApplyTarget =
        storedListingRow.apply_url !== null &&
        (normalizeUrl(storedListingRow.apply_url) === normalizedIncomingUrl ||
          (boardOf(storedListingRow.url) !==
            boardOf(storedListingRow.apply_url) &&
            boardOf(storedListingRow.apply_url) === boardOf(job.url)));
      if (
        !ownUrlMatch &&
        !upgradingFromAggregatorApplyTarget &&
        boardOf(storedListingRow.url) !== boardOf(job.url)
      ) {
        otherBoard = true;
      }
    }

    const incomingSourceDates = extractSourcePostingDatesFromJob({
      url: job.url,
      company: job.company,
      sourceId: job.sourceId,
      sourceLabel: job.sourceLabel,
      postedAt: job.postedAt,
      facts: job.facts,
      isEmployerOrAtsUrl: isEmployerOrAtsListingUrl,
    });
    const initialSourceDates = incomingSourceDates.length
      ? mergeSourcePostingDates({
          existing: [],
          incoming: incomingSourceDates,
          normalizeUrl,
          now,
          repostMinAdvanceMs: REPOST_MIN_ADVANCE_MS,
          repostMaxFutureSkewMs: REPOST_MAX_FUTURE_SKEW_MS,
        })
      : [];
    const postedAt = initialSourceDates.length
      ? selectAuthoritativePostedAtMs(initialSourceDates)
      : toMs(job.postedAt);
    const workModes = toWorkModeMask(job.workModes);
    let id = match?.job_id ?? 0;
    const cachedEntry =
      match && cache && !joinedOtherJobs ? cache.entries.get(id) : undefined;
    const existingSighting =
      cachedEntry && existingSightingStmt.get(id, job.url);
    if (!match) {
      const insertFacts = initialSourceDates.length
        ? { ...(job.facts ?? {}), sourcePostingDates: initialSourceDates }
        : (job.facts ?? {});
      id = Number(
        insertJob.run(
          job.hiddenReason ? "hidden" : "found",
          now,
          job.hiddenReason?.trim() || null,
          job.title,
          job.company,
          job.location,
          workModes,
          job.salaryText,
          postedAt,
          now,
          now,
          searchId,
          job.sourceLabel,
          job.url,
          applyUrl,
        ).lastInsertRowid,
      );
      insertDetails.run(
        id,
        job.description,
        job.summary,
        job.seniority,
        job.employmentType,
        job.salaryMin,
        job.salaryMax,
        job.salaryCurrency,
        JSON.stringify(insertFacts),
      );
      if (job.hiddenReason)
        sql("UPDATE jobs SET hide_owner=? WHERE id=?").run(
          job.hideOwner ?? "person",
          id,
        );
      if (job.hiddenReason) hidden.push(id);
      else added.push(id);
    }
    ids.push(id);
    for (const previous of mirrors.values()) {
      if (previous.job_id === id) continue;
      moveMirror(sql, previous.job_id, id, keys);
      mergedStages.add(previous.stage);
    }
    addSighting.run(
      id,
      job.url,
      keys.site,
      job.sourceId,
      job.sourceLabel,
      applyUrl,
      now,
      fullRead,
    );
    let addedKey: string | undefined;
    const addedReqKeys: string[] = [];
    for (const key of keys.strong) {
      const inserted = addKey.run(key, id);
      if (inserted.changes > 0 && key.startsWith("id:")) addedKey = key;
    }
    for (const reqId of keys.requisitionIds) {
      const reqKey = `${requisitionKeyPrefix(reqId)}${id}`;
      const inserted = addKey.run(reqKey, id);
      if (inserted.changes > 0) addedReqKeys.push(reqId);
    }
    // This listing can show that a link the job already had is its board's
    // redirect. Any key that drops forces the facts cache to reload.
    if (match) dropMisreadRequisitionKeys(sql, id);
    const insertedRows =
      Number(!match) +
      Number(!existingSighting) +
      Number(addedKey !== undefined) +
      addedReqKeys.length;
    const expectedWrites = cache && cache.revision.writes + insertedRows;
    if (keys.target) recordApplyTarget(sql, keys.target, id);
    // Record proven URL aliases (e.g. a listing card URL that redirected to a
    // new canonical URL, or an intentionally collapsed same-board repost) so
    // startup untangling keeps both sightings tied.
    if (keys.listingUrls.size > 1)
      for (const url of keys.listingUrls) addKey.run(`alias:${url}`, id);
    if (keys.facts) addKey.run(keys.facts, id);
    if (keys.role && (!match || !otherBoard)) {
      // Its own page names the role now; another board's wording joins it
      // only through that board's sighting.
      if (match && fullRead)
        sql(
          "DELETE FROM job_keys WHERE job_id=? AND key >= 'role:' AND key < 'role;'",
        ).run(id);
      addKey.run(`${keys.role}${id}`, id);
    }
    if (match) {
      const existingRecord = sql(
        `SELECT j.title, j.company, j.location, j.work_modes, j.salary_text,
                j.apply_url, j.posted_at, j.url, j.source_label,
                d.description, d.summary, d.seniority, d.employment_type,
                d.salary_min, d.salary_max, d.salary_currency, d.facts_json
         FROM jobs j
         JOIN job_details d ON d.job_id = j.id
         WHERE j.id = ?`,
      ).get(id) as
        | {
            title: string;
            company: string;
            location: string;
            work_modes: number;
            salary_text: string | null;
            apply_url: string | null;
            posted_at: number;
            url: string;
            source_label: string;
            description: string;
            summary: string | null;
            seniority: string | null;
            employment_type: string | null;
            salary_min: number | null;
            salary_max: number | null;
            salary_currency: string | null;
            facts_json: string;
          }
        | undefined;
      let existingFacts: Record<string, unknown> = {};
      if (existingRecord?.facts_json) {
        try {
          const parsed: unknown = JSON.parse(existingRecord.facts_json);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            existingFacts = parsed as Record<string, unknown>;
          }
        } catch {
          existingFacts = {};
        }
      }
      const existingFullRead = existingFacts.fullListingRead === true ? 1 : 0;
      const sameCanonicalApplyUrl =
        existingRecord !== undefined &&
        ((existingRecord.apply_url === null && applyUrl === null) ||
          (existingRecord.apply_url !== null &&
            applyUrl !== null &&
            sameNavigationUrl(existingRecord.apply_url, applyUrl)));
      const existingStoredSourceDates: SourcePostingDate[] = Array.isArray(
        existingFacts.sourcePostingDates,
      )
        ? (existingFacts.sourcePostingDates as SourcePostingDate[])
        : [];
      const existingBaselineDates: SourcePostingDate[] =
        existingStoredSourceDates.length > 0
          ? existingStoredSourceDates
          : existingRecord
            ? extractSourcePostingDatesFromJob({
                url: existingRecord.url,
                company: existingRecord.company,
                sourceId: existingRecord.source_label,
                sourceLabel: existingRecord.source_label,
                postedAt:
                  existingRecord.posted_at > 0
                    ? new Date(existingRecord.posted_at).toISOString()
                    : null,
                facts: {
                  atsProvider:
                    typeof existingFacts.atsProvider === "string"
                      ? existingFacts.atsProvider
                      : null,
                  employerPosting:
                    existingFacts.employerPosting &&
                    typeof existingFacts.employerPosting === "object"
                      ? (existingFacts.employerPosting as {
                          pageUrl: string;
                          postedAt?: string;
                        })
                      : undefined,
                },
                isEmployerOrAtsUrl: isEmployerOrAtsListingUrl,
              })
            : [];
      const mergedSourceDates =
        incomingSourceDates.length > 0 || existingBaselineDates.length > 0
          ? mergeSourcePostingDates({
              existing: existingBaselineDates,
              incoming: incomingSourceDates,
              normalizeUrl,
              now,
              repostMinAdvanceMs: REPOST_MIN_ADVANCE_MS,
              repostMaxFutureSkewMs: REPOST_MAX_FUTURE_SKEW_MS,
            })
          : [];
      const authoritativePostedAt = mergedSourceDates.length
        ? selectAuthoritativePostedAtMs(mergedSourceDates)
        : postedAt;
      // Employer ATS dates strictly beat board dates regardless of ingest order,
      // while same-source refreshes still respect the multi-week repost guard.
      const sourceDateUpgradesPostedAt =
        existingRecord !== undefined &&
        authoritativePostedAt > 0 &&
        authoritativePostedAt !== existingRecord.posted_at &&
        (existingRecord.posted_at === 0 ||
          mergedSourceDates.some(
            (entry) =>
              entry.sourceKind === "employer_ats" &&
              Date.parse(entry.postedAt) === authoritativePostedAt,
          ) ||
          (classifyPostingDateSource({
            url: existingRecord.url,
            company: existingRecord.company,
            atsProvider:
              typeof existingFacts.atsProvider === "string"
                ? existingFacts.atsProvider
                : null,
            isEmployerOrAtsUrl: isEmployerOrAtsListingUrl,
          }) === "board" &&
            mergedSourceDates.some(
              (entry) =>
                entry.sourceKind === "employer_direct" &&
                Date.parse(entry.postedAt) === authoritativePostedAt,
            )));
      // Advance posted_at on genuine multi-week same-board reposts while ignoring
      // ±1–2 day relative-age clock jitter ("9 days ago" shifting by minutes/hours).
      const verifiedRepostDateUpdate =
        !otherBoard &&
        fullRead === 1 &&
        existingRecord !== undefined &&
        existingRecord.posted_at > 0 &&
        postedAt > existingRecord.posted_at + REPOST_MIN_ADVANCE_MS &&
        postedAt <= now + REPOST_MAX_FUTURE_SKEW_MS;
      // The display can carry the employer's own label. A board read updates
      // its separate evidence without replacing that label.
      const employerLocation =
        job.facts?.employerPageLocation ??
        (existingFacts.employerPageLocation as
          | EmployerPageLocationEvidence
          | undefined);
      const displayLocation = employerLocation
        ? (normalizeSyncedEmployerLocation(employerLocation) ??
          (job.facts?.listingLocation || job.location))
        : job.location;
      const repeatFullReadCoreUnchanged =
        Boolean(fullRead && !otherBoard && existingFullRead === 1) &&
        existingRecord !== undefined &&
        normalizeListingWhitespace(job.title) ===
          normalizeListingWhitespace(existingRecord.title) &&
        normalizeListingWhitespace(job.company) ===
          normalizeListingWhitespace(existingRecord.company) &&
        (existingRecord.location === displayLocation ||
          locationsMateriallyEqual(existingRecord.location, displayLocation)) &&
        sameCanonicalApplyUrl &&
        descriptionsMateriallyEqual(
          existingRecord.description,
          job.description,
        );

      // Another board's sighting must not overwrite or backfill an already-complete
      // saved listing's own fields (and spuriously fire fit triggers).
      const preserveOwnFacts = held || (otherBoard && existingFullRead === 1);
      const cardText = job.facts?.listingCardText;
      const cardChanged =
        !preserveOwnFacts &&
        cardText !== undefined &&
        cardText !== existingFacts.listingCardText &&
        !sameListingCardText(
          typeof existingFacts.listingCardText === "string"
            ? existingFacts.listingCardText
            : "",
          cardText,
          repeatFullReadCoreUnchanged,
        );
      // A complete card snapshot includes an explicit empty string when
      // nothing remains. A partial read or a body-only refresh is a patch.
      const cardSnapshot = Boolean(fullRead && cardText !== undefined);
      const listingLocation =
        job.facts?.listingLocation ||
        (cardSnapshot && employerLocation ? job.location : undefined);
      const locationChanged =
        !preserveOwnFacts &&
        (cardSnapshot || listingLocation !== undefined) &&
        listingLocation !== existingFacts.listingLocation &&
        !(
          typeof existingFacts.listingLocation === "string" &&
          listingLocation &&
          locationsMateriallyEqual(
            existingFacts.listingLocation,
            listingLocation,
          )
        );
      const posting = fullRead && !preserveOwnFacts
        ? job.facts?.employerPosting
        : undefined;
      const postingChanged = posting !== undefined &&
        JSON.stringify(posting) !== JSON.stringify(existingFacts.employerPosting);
      let locationEvidenceChanged = cardChanged || locationChanged || postingChanged;
      let effectiveSalaryText = job.salaryText;
      let effectiveApplyUrl = applyUrl;
      let effectiveWorkModes = workModes;
      if (fullRead && !otherBoard) {
        const previous = oldListing.get(id) as {
          url: string;
          apply_url: string | null;
        };
        if (
          previous.apply_url &&
          normalizeUrl(previous.apply_url) !== normalizeUrl(applyUrl ?? job.url)
        ) {
          // An obsolete application link must not keep binding other postings
          // to this row after its own page corrected it.
          const previousTarget = normalizeUrl(previous.apply_url);
          const obsoleteKey = `url:${previousTarget}`;
          const prefix = applyPrefix(previousTarget);
          sql(
            "DELETE FROM job_keys WHERE job_id=? AND key >= ? AND key < ?",
          ).run(id, prefix, roleRangeEnd(prefix));
          sql(
            "UPDATE job_sightings SET apply_url=NULL WHERE job_id=? AND apply_url=? AND url<>?",
          ).run(id, previous.apply_url, job.url);
          if (
            obsoleteKey !== `url:${normalizeUrl(previous.url)}` &&
            obsoleteKey !== `url:${normalizeUrl(job.url)}` &&
            !keys.listingUrls.has(normalizeUrl(previous.apply_url))
          )
            sql("DELETE FROM job_keys WHERE job_id=? AND key=?").run(
              id,
              obsoleteKey,
            );
        }
        const nextTitle =
          repeatFullReadCoreUnchanged && existingRecord
            ? existingRecord.title
            : job.title;
        const nextCompany =
          repeatFullReadCoreUnchanged && existingRecord
            ? existingRecord.company
            : job.company;
        const nextLocation =
          repeatFullReadCoreUnchanged && existingRecord
            ? existingRecord.location
            : displayLocation;
        // An exact card read owns the current modes, including a withdrawn
        // last mode. Unbound legacy refreshes can omit this field's evidence.
        effectiveWorkModes =
          repeatFullReadCoreUnchanged &&
          existingRecord &&
          !job.listingCardEvidence &&
          !locationEvidenceChanged &&
          !workModes
            ? existingRecord.work_modes
            : workModes;
        locationEvidenceChanged ||=
          nextLocation !== existingRecord?.location ||
          effectiveWorkModes !== existingRecord?.work_modes;
        effectiveSalaryText =
          repeatFullReadCoreUnchanged && existingRecord
            ? job.salaryText !== null &&
              normalizeCompactFieldForCompare(job.salaryText) !==
                normalizeCompactFieldForCompare(
                  existingRecord.salary_text ?? "",
                )
              ? job.salaryText
              : existingRecord.salary_text
            : job.salaryText;
        effectiveApplyUrl =
          repeatFullReadCoreUnchanged && existingRecord
            ? existingRecord.apply_url
            : applyUrl;

        const rowChanged =
          !existingRecord ||
          nextTitle !== existingRecord.title ||
          nextCompany !== existingRecord.company ||
          nextLocation !== existingRecord.location ||
          effectiveWorkModes !== existingRecord.work_modes ||
          effectiveSalaryText !== existingRecord.salary_text ||
          effectiveApplyUrl !== existingRecord.apply_url;
        if (rowChanged) {
          rebindListing.run(
            nextTitle,
            nextCompany,
            nextLocation,
            effectiveWorkModes,
            effectiveSalaryText,
            effectiveApplyUrl,
            id,
          );
        }
        sql(
          "DELETE FROM job_keys WHERE job_id=? AND key LIKE 'facts:%' AND key IS NOT ?",
        ).run(id, keys.facts);
      }
      // The employer's form replaces a board's own link the job had.
      const stored = oldListing.get(id) as {
        url: string;
        apply_url: string | null;
      };
      const upgradeApplyUrlFromOtherBoard =
        keys.target !== null &&
        employerApplyTarget(stored.url, stored.apply_url) === null;
      const nextSourceCount =
        cachedEntry && postingFactsRevision(sql)?.writes === expectedWrites
          ? cachedEntry.sites.size +
            (existingSighting || cachedEntry.sites.has(keys.site) ? 0 : 1)
          : null;
      const updatePostedAt =
        sourceDateUpgradesPostedAt ||
        (!preserveOwnFacts && verifiedRepostDateUpdate);
      const nextPostedAt = sourceDateUpgradesPostedAt
        ? authoritativePostedAt
        : postedAt;
      (nextSourceCount === null ? recountSources : knownSources).run(
        now,
        searchId,
        preserveOwnFacts ? null : effectiveSalaryText,
        updatePostedAt ? 1 : 0,
        nextPostedAt,
        upgradeApplyUrlFromOtherBoard ? 1 : 0,
        upgradeApplyUrlFromOtherBoard ? effectiveApplyUrl : null,
        preserveOwnFacts
          ? upgradeApplyUrlFromOtherBoard
            ? effectiveApplyUrl
            : null
          : effectiveApplyUrl,
        preserveOwnFacts ? 0 : effectiveWorkModes,
        nextSourceCount ?? id,
        id,
      );
      const replaces = preserveOwnFacts ? 0 : fullRead;
      const rawFactsPatch: Record<string, unknown> = replaces
        ? { ...job.facts }
        : fullRead && job.facts?.applyLinkFollowedUrl !== undefined
          ? { applyLinkFollowedUrl: job.facts.applyLinkFollowedUrl }
          : {};
      // Preserve labeled per-source dates across boards regardless of ingest order.
      if (mergedSourceDates.length > 0 && incomingSourceDates.length > 0) {
        rawFactsPatch.sourcePostingDates = mergedSourceDates;
      }
      // Preserve typed employer ATS availability / redirect observations even when
      // a mirror sighting arrives after the primary read. Conversely, a fresh
      // live employer posting snapshot, a changed apply target URL, or a fresh
      // open read of an employer/ATS listing clears stale 404 or redirect
      // observations from earlier reads.
      const applyTargetChanged =
        !preserveOwnFacts &&
        !job.hiddenReason &&
        Boolean(existingRecord?.apply_url) &&
        Boolean(effectiveApplyUrl) &&
        !sameNavigationUrl(existingRecord!.apply_url!, effectiveApplyUrl!);
      const freshOpenEmployerRead =
        !preserveOwnFacts &&
        fullRead === 1 &&
        !job.hiddenReason &&
        isEmployerOrAtsListingUrl(job.url, job.company);
      const clearsStaleAvailability =
        Boolean(job.facts?.employerPosting) ||
        applyTargetChanged ||
        freshOpenEmployerRead;
      if (job.facts?.atsAvailabilityEvidence) {
        rawFactsPatch.atsAvailabilityEvidence =
          job.facts.atsAvailabilityEvidence;
      } else if (
        clearsStaleAvailability &&
        existingFacts.atsAvailabilityEvidence !== undefined
      ) {
        rawFactsPatch.atsAvailabilityEvidence = null;
      }
      if (job.facts?.applyLinkRedirectEvidence) {
        rawFactsPatch.applyLinkRedirectEvidence =
          job.facts.applyLinkRedirectEvidence;
      } else if (
        clearsStaleAvailability &&
        existingFacts.applyLinkRedirectEvidence !== undefined
      ) {
        rawFactsPatch.applyLinkRedirectEvidence = null;
      }
      // A later card can carry an age even without another full body read.
      // Merge it independently, leaving the detail page's dated quote intact.
      if (!preserveOwnFacts && job.facts?.postingDateEvidence)
        rawFactsPatch.postingDateEvidence = job.facts.postingDateEvidence;
      if (existingRecord) {
        if (
          typeof existingFacts.applyLinkFollowedUrl === "string" &&
          typeof rawFactsPatch.applyLinkFollowedUrl === "string" &&
          sameNavigationUrl(
            existingFacts.applyLinkFollowedUrl,
            rawFactsPatch.applyLinkFollowedUrl,
          )
        ) {
          delete rawFactsPatch.applyLinkFollowedUrl;
        }
        if (cardChanged) rawFactsPatch.listingCardText = cardText;
        else delete rawFactsPatch.listingCardText;
        if (locationChanged)
          rawFactsPatch.listingLocation = listingLocation ?? null;
        else delete rawFactsPatch.listingLocation;
      }
      // Each successful read is a complete employer snapshot. A merge patch
      // would retain an office or a custom field removed by the employer.
      delete rawFactsPatch.employerPosting;
      const effectiveFactsPatch = Object.fromEntries(
        Object.entries(rawFactsPatch).filter(
          ([key, value]) =>
            JSON.stringify(existingFacts[key]) !== JSON.stringify(value),
        ),
      );
      const hasFactsPatch = Object.keys(effectiveFactsPatch).length > 0;

      const nextDescription =
        preserveOwnFacts && existingRecord && existingFullRead === 1
          ? existingRecord.description
          : repeatFullReadCoreUnchanged && existingRecord
            ? existingRecord.description
            : job.description;
      const nextSummary = preserveOwnFacts
        ? null
        : repeatFullReadCoreUnchanged && existingRecord
          ? existingRecord.summary !== null
            ? existingRecord.summary
            : job.summary
          : job.summary;
      const nextSeniority = preserveOwnFacts
        ? null
        : repeatFullReadCoreUnchanged && existingRecord
          ? job.seniority !== null &&
            normalizeCompactFieldForCompare(job.seniority) !==
              normalizeCompactFieldForCompare(existingRecord.seniority ?? "")
            ? job.seniority
            : existingRecord.seniority
          : job.seniority;
      const nextEmploymentType = preserveOwnFacts
        ? null
        : repeatFullReadCoreUnchanged && existingRecord
          ? job.employmentType !== null &&
            normalizeCompactFieldForCompare(job.employmentType) !==
              normalizeCompactFieldForCompare(
                existingRecord.employment_type ?? "",
              )
            ? job.employmentType
            : existingRecord.employment_type
          : job.employmentType;
      const nextSalaryMin = preserveOwnFacts
        ? null
        : repeatFullReadCoreUnchanged && existingRecord
          ? (job.salaryMin ?? existingRecord.salary_min)
          : job.salaryMin;
      const nextSalaryMax = preserveOwnFacts
        ? null
        : repeatFullReadCoreUnchanged && existingRecord
          ? (job.salaryMax ?? existingRecord.salary_max)
          : job.salaryMax;
      const nextSalaryCurrency = preserveOwnFacts
        ? null
        : repeatFullReadCoreUnchanged && existingRecord
          ? (job.salaryCurrency ?? existingRecord.salary_currency)
          : job.salaryCurrency;

      const detailsChanged = preserveOwnFacts
        ? hasFactsPatch
        : !repeatFullReadCoreUnchanged ||
          postingChanged ||
          !existingRecord ||
          nextDescription !== existingRecord.description ||
          hasFactsPatch ||
          nextSummary !== existingRecord.summary ||
          nextSeniority !== existingRecord.seniority ||
          nextEmploymentType !== existingRecord.employment_type ||
          nextSalaryMin !== existingRecord.salary_min ||
          nextSalaryMax !== existingRecord.salary_max ||
          nextSalaryCurrency !== existingRecord.salary_currency;
      if (detailsChanged) {
        const patch = hasFactsPatch ? JSON.stringify(effectiveFactsPatch) : "{}";
        refreshDetails.run(
          replaces,
          nextDescription,
          nextDescription,
          nextDescription,
          hasFactsPatch || postingChanged ? 1 : 0,
          postingChanged ? 1 : 0,
          postingChanged ? JSON.stringify(posting) : null,
          patch,
          ...[
            nextSummary,
            nextSeniority,
            nextEmploymentType,
            nextSalaryMin,
            nextSalaryMax,
            nextSalaryCurrency,
          ].flatMap((value) => [replaces, value, value]),
          id,
        );
      }
      // Stage and application locks clear fit_stale. Keep the pending edit
      // through those locks until setFit records a replacement judgment.
      if (locationEvidenceChanged)
        sql(
          "UPDATE jobs SET location_fit_pending=1 WHERE id=? AND location_fit_pending=0",
        ).run(id);
      merged.add(id);
      if (searchId === null || match.found_by !== searchId)
        alreadySaved.add(id);
      mergedStages.add(match.stage);
    }

    // Only advance through the inserts we can reproduce exactly. A changed
    // application link, a rebind, a join or an extra trigger write forces a
    // reload on the next read. The revision rolls back with the transaction.
    if (!cache || mirrors.size || (match && !cachedEntry)) continue;
    const next = postingFactsRevision(sql);
    if (!next || next.writes !== expectedWrites) continue;
    cache.revision = next;
    if (!reserveRows(cache, insertedRows)) continue;
    const entry =
      cachedEntry ??
      incomingEntry ??
      postingFacts({ ...job, apply_url: applyUrl });
    if (!match) {
      // An id key can have been ignored because another employer owns it.
      entry.facts.sourceIds.clear();
      cache.entries.set(id, entry);
    } else if (!existingSighting) {
      // A board listing turns the links on its site into its redirects.
      if (
        !isEmployerOrAtsListingUrl(job.url, job.company) &&
        [...entry.facts.targets].some((target) =>
          sameHostSite(job.url, `https://${target}`),
        )
      ) {
        cache.entries.delete(id);
        continue;
      }
      addPostingRow(entry.facts, entry.companyTokens, {
        url: job.url,
        apply_url: applyUrl,
      });
    }
    if (!existingSighting) entry.sites.add(keys.site);
    if (addedKey) addPostingSourceId(entry.facts.sourceIds, addedKey);
    for (const reqId of addedReqKeys) entry.facts.requisitionIds.add(reqId);
  }
  // A second sighting in this batch is a duplicate too. alreadySaved alone
  // distinguishes jobs that predate the current search.
  return {
    added,
    hidden,
    merged: [...merged],
    alreadySaved: [...alreadySaved],
    ids,
    mergedStages,
  };
}
