import type {
  FoundJob,
  JobStage,
  SaveFoundJobsResult,
} from "@nestor/contracts";
import {
  sanitizeRecordedUrl,
  stripUrlCredentials,
} from "@nestor/core/run-trace";
import { toWorkModeMask } from "./job-list";
import {
  descriptionsMateriallyEqual,
  extractStructuredCardMetadataLines,
  locationsMateriallyEqual,
  normalizeCardText,
  normalizeCompactFieldForCompare,
  normalizeListingWhitespace,
} from "./listing-text-normalize";
import { joinSavedJobs } from "./same-postings";
import {
  effectiveSubmittedLedgerOutcomes,
  hasSentApplication,
  parseCanonicalJobId,
  sentElsewhere,
  sentPages,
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

/** The URL without its ordinary anchor, credentials, and tracking/session parameters. */
function withoutTracking(value: string): URL {
  const url = stripUrlCredentials(new URL(value.trim()));
  if (!url.hash.startsWith("#/") && !url.hash.startsWith("#!")) url.hash = "";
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
  return url;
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

const UUID_SEGMENT =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/iu;

const CANONICAL_POSTING_TAIL_SEGMENTS = new Set([
  "application",
  "apply",
  "confirmation",
]);

/**
 * True when a URL path segment carries an actual posting/requisition
 * identifier (UUID, numeric ID, or alphanumeric/hyphen/underscore requisition
 * ID containing digits) rather than a plain route word like `openings`.
 */
export function hasPostingIdentifierSegment(segment: string): boolean {
  if (UUID_SEGMENT.test(segment)) return true;
  if (/^\d+$/u.test(segment)) return true;
  if (/^[a-z0-9][a-z0-9_-]*$/iu.test(segment) && /\d/u.test(segment)) {
    if (/^v\d{1,2}$/iu.test(segment)) return false;
    return true;
  }
  return false;
}

export function normalizeUrl(value: string): string {
  try {
    const url = withoutTracking(value);
    url.searchParams.sort();
    const segments = url.pathname
      .replace(/\/+$/u, "")
      .split("/")
      .filter(Boolean);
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
    return `${url.host.toLowerCase()}${path}${url.search}${url.hash}`;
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

/**
 * Source-generic check for non-posting URLs that boards or redirects emit as
 * apply links: generic login/auth/account redirects, error/not-found pages, and
 * blog articles. These must never be stored as `apply_url` or used as canonical
 * `job_keys` dedupe keys.
 */
export function isNonPostingApplyUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    const segments = parsed.pathname.toLowerCase().split("/").filter(Boolean);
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
    for (const [rawKey, rawVal] of parsed.searchParams.entries()) {
      const key = rawKey.toLowerCase();
      const val = rawVal.trim().toLowerCase();
      if (
        (key === "not_found" || key === "notfound") &&
        (val === "true" || val === "1")
      ) {
        return true;
      }
      if (NON_POSTING_REDIRECT_PARAMS.has(key)) {
        hasRedirectParam = true;
      }
    }
    if (
      NON_POSTING_AUTH_HOST_PREFIXES.some((prefix) =>
        host.startsWith(prefix),
      ) &&
      (segments.length === 0 ||
        hasRedirectParam ||
        segments.some((segment) => NON_POSTING_AUTH_HOST_SEGMENTS.has(segment)))
    ) {
      return true;
    }
    return false;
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

/**
 * An apply link identifies a job only when it points at one form, not at a
 * careers home page or a generic login/error/blog page that every job shares.
 * Tracking parameters name the board that sent the person, not the form.
 */
export function isSpecificApplyUrl(url: string): boolean {
  try {
    if (isNonPostingApplyUrl(url)) return false;
    const parsed = withoutTracking(url);
    const hasSpecificParam = [...parsed.searchParams.keys()].some(
      (key) => key.toLowerCase() !== "campaign",
    );
    const segments = parsed.pathname.toLowerCase().split("/").filter(Boolean);
    const hasSpecificPath =
      segments.length >= 2 &&
      !segments.every((segment) => GENERIC_PORTAL_PATH_SEGMENTS.has(segment));
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (hasSpecificParam || hasSpecificPath)
    );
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

const EMPLOYER_DESCRIPTORS = new Set(["research", "systems", "technologies"]);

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

/**
 * Source-generic check for whether a listing URL itself sits on the employer's
 * own site or an ATS tenant for that employer (host or first path segment names
 * the employer), where two URLs with the same title can be distinct requisitions.
 */
export function isEmployerOrAtsListingUrl(
  listingUrl: string,
  company: string,
): boolean {
  if (!isSpecificApplyUrl(listingUrl)) return false;
  const normalized = employerName(company);
  if (!normalized || UNSTATED.has(normalized)) return false;
  const compact = normalized.replace(/[^\p{L}\p{N}]/gu, "");
  const firstWord = normalized.split(" ")[0] ?? "";
  if (compact.length < 3) return false;
  try {
    const parsed = new URL(listingUrl);
    const hostLabels = parsed.hostname
      .toLowerCase()
      .replace(/^www\./u, "")
      .split(".")
      .map((label) => label.replace(/[^\p{L}\p{N}]/gu, ""));
    const firstSegment = (parsed.pathname.split("/").find(Boolean) ?? "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, "");
    const matchesToken = (token: string) =>
      token.length >= 3 &&
      (hostLabels.some((label) => label.includes(token)) ||
        (firstSegment.length >= 3 && firstSegment.includes(token)));
    return (
      matchesToken(compact) ||
      (firstWord.length >= 4 && matchesToken(firstWord))
    );
  } catch {
    return false;
  }
}

export interface RecordedApplicationUrlSource {
  executionJson?: string | null | undefined;
  reviewJson?: string | null | undefined;
  outcomeJson?: string | null | undefined;
}

function isApiEndpointPath(url: string): boolean {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    return pathname.startsWith("/api/") || pathname.includes("/api/v");
  } catch {
    return false;
  }
}

function collectAuthoritativeSendUrls(
  source: RecordedApplicationUrlSource,
): string[] {
  const authoritative: string[] = [];
  if (source.outcomeJson) {
    try {
      const outcome = JSON.parse(source.outcomeJson) as {
        outcome?: string;
        evidence?: { destination?: { origin?: string; safePath?: string } }[];
      };
      if (outcome.outcome === "submitted") {
        for (const entry of [...(outcome.evidence ?? [])].reverse()) {
          const origin = entry.destination?.origin?.trim();
          const safePath = entry.destination?.safePath?.trim();
          if (origin && safePath) authoritative.push(`${origin}${safePath}`);
        }
      }
    } catch {
      // Ignore malformed legacy outcome JSON.
    }
  }
  if (source.executionJson) {
    try {
      const execution = JSON.parse(source.executionJson) as {
        stepReceipts?: { kind?: string; url?: string | null }[];
      };
      for (const step of [...(execution.stepReceipts ?? [])].reverse()) {
        if (step.kind === "final" && step.url) authoritative.push(step.url);
      }
    } catch {
      // Ignore malformed legacy execution JSON.
    }
  }
  if (source.reviewJson) {
    try {
      const review = JSON.parse(source.reviewJson) as {
        pageUrl?: string | null;
      };
      if (review.pageUrl) authoritative.push(review.pageUrl);
    } catch {
      // Ignore malformed legacy review JSON.
    }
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

/**
 * Extracts the single authoritative send URL for a submitted application
 * (confirmed/submitted send_outcomes destination, final stepReceipt, or
 * review_json.pageUrl), ignoring earlier intermediate navigation receipts.
 * Strips userinfo and sensitive/credential query parameters.
 */
export function extractAuthoritativeSendUrl(
  source: RecordedApplicationUrlSource,
): string | null {
  const candidates = collectAuthoritativeSendUrls(source);
  if (!candidates.length) return null;
  return candidates.find((url) => !isApiEndpointPath(url)) ?? candidates[0]!;
}

/**
 * Extracts specific, non-junk, credential-stripped employer/form URLs recorded
 * during an application attempt (authoritative send URL first, followed by
 * additional observed step/outcome URLs), deduplicated by canonical URL.
 */
export function extractRecordedApplicationUrls(
  source: RecordedApplicationUrlSource,
): string[] {
  const authoritative = extractAuthoritativeSendUrl(source);
  const candidates: string[] = authoritative ? [authoritative] : [];
  candidates.push(...collectAuthoritativeSendUrls(source));
  if (source.executionJson) {
    try {
      const execution = JSON.parse(source.executionJson) as {
        stepReceipts?: { kind?: string; url?: string | null }[];
      };
      for (const step of execution.stepReceipts ?? []) {
        if (step.kind !== "final" && step.url) candidates.push(step.url);
      }
    } catch {
      // Ignore malformed legacy execution JSON.
    }
  }
  if (source.outcomeJson) {
    try {
      const outcome = JSON.parse(source.outcomeJson) as {
        evidence?: { destination?: { origin?: string; safePath?: string } }[];
      };
      for (const entry of outcome.evidence ?? []) {
        const origin = entry.destination?.origin?.trim();
        const safePath = entry.destination?.safePath?.trim();
        if (origin && safePath) candidates.push(`${origin}${safePath}`);
      }
    } catch {
      // Ignore malformed legacy outcome JSON.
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
  const matched = new Set<number>();
  const rows = sql(
    `SELECT a.job_id, j.company, j.url, a.submission_outcome_json AS outcome_json,
            d.execution_json, d.review_json
     FROM applications a
     JOIN jobs j ON j.id = a.job_id
     LEFT JOIN application_details d ON d.application_id = a.id
     WHERE a.state = 'submitted' OR a.submitted_at IS NOT NULL`,
  ).all() as {
    job_id: number;
    company: string;
    url: string;
    outcome_json: string | null;
    execution_json: string | null;
    review_json: string | null;
  }[];
  for (const row of rows) {
    if (!compatibleApplyTargetEmployer(row.company, company)) continue;
    const authoritativeUrl = extractAuthoritativeSendUrl({
      executionJson: row.execution_json,
      reviewJson: row.review_json,
      outcomeJson: row.outcome_json,
    });
    if (
      authoritativeUrl &&
      (normalizeUrl(authoritativeUrl) === targetNormUrl ||
        employerApplyTarget(row.url, authoritativeUrl) === targetNormUrl)
    ) {
      matched.add(row.job_id);
    }
  }
  const jobLookup = sql("SELECT id, company, url FROM jobs WHERE id = ?");
  for (const row of effectiveSubmittedLedgerOutcomes(sql)) {
    const jobId = parseCanonicalJobId(row.jobId);
    if (jobId === null || matched.has(jobId)) continue;
    const job = jobLookup.get(jobId) as
      | { id: number; company: string; url: string }
      | undefined;
    if (!job || !compatibleApplyTargetEmployer(job.company, company)) continue;
    const authoritativeUrl = extractAuthoritativeSendUrl({
      outcomeJson: row.value,
    });
    if (
      authoritativeUrl &&
      (normalizeUrl(authoritativeUrl) === targetNormUrl ||
        employerApplyTarget(job.url, authoritativeUrl) === targetNormUrl)
    ) {
      matched.add(job.id);
    }
  }
  return [...matched].sort((a, b) => a - b);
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

/**
 * A saved job's boards, employer apply targets, generic portals, source
 * requisition IDs (`id:` keys), and employer pages its sent application went through.
 */
export function savedPostingFacts(
  sql: Statements,
  id: number,
): {
  boards: Set<string>;
  targets: Set<string>;
  portals: Set<string>;
  portalPostingKeys: Set<string>;
  sourceIds: Map<string, Set<string>>;
  sent: Set<string>;
} {
  const rows = sql(
    `SELECT url, apply_url FROM job_sightings WHERE job_id = ?
     UNION ALL SELECT url, apply_url FROM jobs WHERE id = ?`,
  ).all(id, id) as { url: string; apply_url: string | null }[];
  const boards = new Set<string>();
  const targets = new Set<string>();
  const portals = new Set<string>();
  const portalPostingKeys = new Set<string>();
  for (const row of rows) {
    boards.add(boardOf(row.url));
    const target = employerApplyTarget(row.url, row.apply_url);
    if (target) targets.add(target);
    const portal = offBoardApplyPortal(row.url, row.apply_url);
    if (portal) portals.add(portal);
    const portalPostingKey = offBoardPortalPostingKey(row.url, row.apply_url);
    if (portalPostingKey) portalPostingKeys.add(portalPostingKey);
  }
  const sourceIds = new Map<string, Set<string>>();
  for (const row of sql(
    "SELECT key FROM job_keys WHERE job_id = ? AND key >= 'id:' AND key < 'id;'",
  ).all(id) as { key: string }[]) {
    const rest = row.key.slice("id:".length);
    const sep = rest.indexOf(":");
    if (sep <= 0 || sep === rest.length - 1) continue;
    const sourceId = rest.slice(0, sep);
    const reqId = rest.slice(sep + 1);
    let ids = sourceIds.get(sourceId);
    if (!ids) {
      ids = new Set<string>();
      sourceIds.set(sourceId, ids);
    }
    ids.add(reqId);
  }
  return {
    boards,
    targets,
    portals,
    portalPostingKeys,
    sourceIds,
    sent: sentPages(sql, id),
  };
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

/**
 * Saved jobs with this employer and title that may be the same posting seen
 * on another board: none of them is on `boards` and none applies somewhere
 * other than `targets`. Exactly one candidate is that posting; several are
 * separate openings that share a title, and stay apart.
 */
export function samePostingCandidates(
  sql: Statements,
  prefix: string,
  boards: ReadonlySet<string>,
  targets: ReadonlySet<string>,
  except?: number,
  sent: ReadonlySet<string> = new Set(),
  options?: {
    sourceIds?: ReadonlyMap<string, ReadonlySet<string>> | undefined;
    portals?: ReadonlySet<string> | undefined;
    portalPostingKeys?: ReadonlySet<string> | undefined;
    location?: string | undefined;
  },
): number[] {
  const ids = (
    sql(
      "SELECT DISTINCT job_id FROM job_keys WHERE key >= ? AND key < ? ORDER BY job_id",
    ).all(prefix, roleRangeEnd(prefix)) as { job_id: number }[]
  ).map((row) => row.job_id);
  const candidates = ids.filter((id) => {
    if (id === except) return false;
    const saved = savedPostingFacts(sql, id);
    for (const board of boards) if (saved.boards.has(board)) return false;
    if (
      options?.sourceIds?.size &&
      sourceIdsConflict(saved.sourceIds, options.sourceIds)
    )
      return false;
    if (
      targetsConflict(saved.targets, targets) ||
      sentElsewhere(saved.sent, targets) ||
      sentElsewhere(sent, saved.targets)
    )
      return false;
    if (
      options?.portals?.size &&
      targets.size === 0 &&
      saved.targets.size === 0 &&
      hasSetIntersection(options.portals, saved.portals)
    ) {
      // Two listings that only share a generic off-board portal (e.g.
      // `careers.co/apply`) stay distinct unless posting-level evidence links
      // them (e.g. matching portal role/posting identifier) and locations match.
      if (
        !hasSetIntersection(options.portalPostingKeys, saved.portalPostingKeys)
      ) {
        return false;
      }
      if (options.location !== undefined) {
        const savedRow = sql("SELECT location FROM jobs WHERE id = ?").get(
          id,
        ) as { location: string } | undefined;
        if (
          savedRow &&
          !locationsCompatibleForPortalCollapse(
            savedRow.location,
            options.location,
          )
        ) {
          return false;
        }
      }
    }
    return true;
  });
  if (candidates.length > 1 && options?.portalPostingKeys?.size) {
    const portalLinked = candidates.filter((id) =>
      hasSetIntersection(
        options.portalPostingKeys,
        savedPostingFacts(sql, id).portalPostingKeys,
      ),
    );
    if (portalLinked.length > 0) return portalLinked;
  }
  return candidates;
}

interface JobKeys {
  /** Each one alone proves the same job, strongest first. */
  strong: string[];
  /** Normalized listing URLs (canonical and any observed redirect/card aliases). */
  listingUrls: Set<string>;
  /** Same title, employer and place: the same job only across sites. */
  facts: string | null;
  /** Same employer and title on another board, decided with its apply target. */
  role: string | null;
  target: string | null;
  site: string;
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
  // Only the employer's own form names one posting. A board's own apply,
  // sign-in or help page can be shared by every listing on that board.
  const target = employerApplyTarget(job.url, job.applyUrl);
  if (target && !listingUrls.has(target)) strong.push(`url:${target}`);
  const title = normalizeText(job.title);
  const company = employerName(job.company);
  const location = normalizeText(job.location);
  return {
    strong,
    listingUrls,
    facts:
      title && company && location
        ? `facts:${title}|${company}|${location}`
        : null,
    role: rolePrefix(job.company, job.title),
    target,
    site: siteOf(job.url),
  };
}

type KeyMatch = { job_id: number; stage: JobStage; found_by: string | null };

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
  const refreshJob = sql(
    `UPDATE jobs SET seen_at = max(seen_at, ?),
       salary_text = coalesce(salary_text, ?),
       posted_at = CASE WHEN posted_at = 0 OR ? THEN ? ELSE posted_at END,
       apply_url = CASE WHEN ? THEN ? ELSE coalesce(apply_url, ?) END,
       work_modes = CASE WHEN work_modes = 0 THEN ? ELSE work_modes END,
       source_count = (SELECT count(DISTINCT site) FROM job_sightings WHERE job_id = ?)
     WHERE id = ?`,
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
       facts_json = CASE WHEN ? THEN json_patch(facts_json, ?) ELSE facts_json END,
       summary = CASE WHEN ? THEN ? ELSE coalesce(summary, ?) END,
       seniority = CASE WHEN ? THEN ? ELSE coalesce(seniority, ?) END,
       employment_type = CASE WHEN ? THEN ? ELSE coalesce(employment_type, ?) END,
       salary_min = CASE WHEN ? THEN ? ELSE coalesce(salary_min, ?) END,
       salary_max = CASE WHEN ? THEN ? ELSE coalesce(salary_max, ?) END,
       salary_currency = CASE WHEN ? THEN ? ELSE coalesce(salary_currency, ?) END
     WHERE job_id = ?`,
  );

  for (const job of jobs) {
    const applyUrl = sanitizeApplyUrl(job.applyUrl);
    const fullRead = job.facts?.fullListingRead === true ? 1 : 0;
    const keys = keysOf({ ...job, applyUrl });
    let match: KeyMatch | undefined;
    const otherMatches = new Set<number>();
    for (const key of keys.strong) {
      const found = findKey.get(key) as
        | (KeyMatch & { company: string })
        | undefined;
      if (!found) continue;
      // A board's repeated number can represent multiple employers.
      if (key.startsWith("id:") && !sameEmployer(found.company, job.company))
        continue;
      if (
        keys.target &&
        key === `url:${keys.target}` &&
        !compatibleApplyTargetEmployer(found.company, job.company)
      )
        continue;
      if (!match) match = found;
      else if (found.job_id !== match.job_id) otherMatches.add(found.job_id);
    }
    if (match) {
      for (const other of otherMatches) {
        if (other === match.job_id) continue;
        const kept = joinSavedJobs(sql, match.job_id, other);
        if (kept !== null) match = jobMatch.get(kept) as KeyMatch;
      }
    }
    // Facts and role matches join another board's sighting of the posting.
    // That board's page never rewrites the saved listing's own facts.
    const portal = offBoardApplyPortal(job.url, applyUrl);
    const portals = new Set(portal ? [portal] : []);
    const portalPostingKey = offBoardPortalPostingKey(job.url, applyUrl);
    const portalPostingKeys = new Set(
      portalPostingKey ? [portalPostingKey] : [],
    );
    let otherBoard = false;
    if (!match && keys.facts) {
      const candidate = findKey.get(keys.facts) as KeyMatch | undefined;
      if (candidate && !sameSite.get(candidate.job_id, keys.site)) {
        const saved = savedPostingFacts(sql, candidate.job_id);
        const blockedByGenericPortal =
          portal !== null &&
          !keys.target &&
          saved.targets.size === 0 &&
          saved.portals.has(portal) &&
          !hasSetIntersection(portalPostingKeys, saved.portalPostingKeys);
        if (!blockedByGenericPortal) {
          match = candidate;
          otherBoard = true;
        }
      }
    }
    const sameBoardAlias = false;
    if (!match && keys.role) {
      const board = boardOf(job.url);
      const targets = new Set(keys.target ? [keys.target] : []);
      const incomingSourceIds = new Map<string, Set<string>>();
      if (job.sourceJobId?.trim()) {
        incomingSourceIds.set(
          job.sourceId,
          new Set([job.sourceJobId.trim().toLowerCase()]),
        );
      }
      const candidates = samePostingCandidates(
        sql,
        keys.role,
        new Set([board]),
        targets,
        undefined,
        undefined,
        {
          sourceIds: incomingSourceIds,
          portals,
          portalPostingKeys,
          location: job.location,
        },
      );
      if (candidates.length === 1) {
        match = jobMatch.get(candidates[0]!) as KeyMatch;
        otherBoard = true;
      }
    }

    // A saved job that already holds this listing's employer posting, or
    // sent an application through it, is this posting too. A listing first
    // saved under its board's redirect meets it only now that the redirect
    // was followed.
    if (keys.target) {
      const holder = findKey.get(`url:${keys.target}`) as
        | (KeyMatch & { company: string })
        | undefined;
      const others = new Set<number>([
        ...sentThroughPosting(sql, keys.role, keys.target),
        ...findSentJobsByRecordedUrl(sql, keys.target, job.company),
      ]);
      if (holder && compatibleApplyTargetEmployer(holder.company, job.company))
        others.add(holder.job_id);
      for (const other of others) {
        if (!match) match = jobMatch.get(other) as KeyMatch;
        else if (other !== match.job_id) {
          const kept = joinSavedJobs(sql, match.job_id, other);
          if (kept !== null) match = jobMatch.get(kept) as KeyMatch;
        }
      }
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

    const postedAt = toMs(job.postedAt);
    const workModes = toWorkModeMask(job.workModes);
    let id = match?.job_id ?? 0;
    if (!match) {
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
        JSON.stringify(job.facts ?? {}),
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
    for (const key of keys.strong) addKey.run(key, id);
    // Record proven URL aliases (e.g. a listing card URL that redirected to a
    // new canonical URL, or an intentionally collapsed same-board repost) so
    // startup untangling keeps both sightings tied.
    if (keys.listingUrls.size > 1 || sameBoardAlias)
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
                j.apply_url, j.posted_at,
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
      // Advance posted_at on genuine multi-week same-board reposts while ignoring
      // ±1–2 day relative-age clock jitter ("9 days ago" shifting by minutes/hours).
      const verifiedRepostDateUpdate =
        !otherBoard &&
        fullRead === 1 &&
        existingRecord !== undefined &&
        existingRecord.posted_at > 0 &&
        postedAt > existingRecord.posted_at + REPOST_MIN_ADVANCE_MS &&
        postedAt <= now + REPOST_MAX_FUTURE_SKEW_MS;
      const repeatFullReadCoreUnchanged =
        Boolean(fullRead && !otherBoard && existingFullRead === 1) &&
        existingRecord !== undefined &&
        normalizeListingWhitespace(job.title) ===
          normalizeListingWhitespace(existingRecord.title) &&
        normalizeListingWhitespace(job.company) ===
          normalizeListingWhitespace(existingRecord.company) &&
        locationsMateriallyEqual(existingRecord.location, job.location) &&
        sameCanonicalApplyUrl &&
        descriptionsMateriallyEqual(
          existingRecord.description,
          job.description,
        );

      // Another board's sighting must not overwrite or backfill an already-complete
      // saved listing's own fields (and spuriously fire fit triggers).
      const preserveOwnFacts = held || (otherBoard && existingFullRead === 1);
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
          const obsoleteKey = `url:${normalizeUrl(previous.apply_url)}`;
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
            : job.location;
        effectiveWorkModes =
          repeatFullReadCoreUnchanged && existingRecord
            ? workModes !== 0
              ? workModes
              : existingRecord.work_modes
            : workModes;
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
      refreshJob.run(
        now,
        preserveOwnFacts ? null : effectiveSalaryText,
        !preserveOwnFacts && verifiedRepostDateUpdate ? 1 : 0,
        postedAt,
        upgradeApplyUrlFromOtherBoard ? 1 : 0,
        upgradeApplyUrlFromOtherBoard ? effectiveApplyUrl : null,
        preserveOwnFacts
          ? upgradeApplyUrlFromOtherBoard
            ? effectiveApplyUrl
            : null
          : effectiveApplyUrl,
        preserveOwnFacts ? 0 : effectiveWorkModes,
        id,
        id,
      );
      const replaces = preserveOwnFacts ? 0 : fullRead;
      const rawFactsPatch: Record<string, unknown> | undefined = fullRead
        ? preserveOwnFacts
          ? job.facts?.applyLinkFollowedUrl !== undefined
            ? { applyLinkFollowedUrl: job.facts.applyLinkFollowedUrl }
            : undefined
          : job.facts
            ? { ...job.facts }
            : undefined
        : preserveOwnFacts
          ? undefined
          : {
              ...(job.facts?.listingLocation !== undefined
                ? { listingLocation: job.facts.listingLocation }
                : {}),
              ...(job.facts?.listingCardText !== undefined
                ? { listingCardText: job.facts.listingCardText }
                : {}),
            };
      if (rawFactsPatch && existingRecord) {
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
        if (!preserveOwnFacts) {
          if (
            typeof existingFacts.listingCardText === "string" &&
            existingFacts.listingCardText.trim().length > 0 &&
            typeof rawFactsPatch.listingCardText === "string"
          ) {
            const cardTextNormalizedEqual =
              normalizeCardText(existingFacts.listingCardText) ===
              normalizeCardText(rawFactsPatch.listingCardText);
            const structuredCardMetaUnchangedOnRepeatFull =
              repeatFullReadCoreUnchanged &&
              JSON.stringify(
                extractStructuredCardMetadataLines(
                  existingFacts.listingCardText,
                ),
              ) ===
                JSON.stringify(
                  extractStructuredCardMetadataLines(
                    rawFactsPatch.listingCardText,
                  ),
                );
            if (
              cardTextNormalizedEqual ||
              structuredCardMetaUnchangedOnRepeatFull
            ) {
              delete rawFactsPatch.listingCardText;
            }
          }
          if (typeof rawFactsPatch.listingLocation === "string") {
            const existingListingLocation =
              typeof existingFacts.listingLocation === "string" &&
              existingFacts.listingLocation.trim().length > 0
                ? existingFacts.listingLocation
                : null;
            if (
              existingListingLocation !== null
                ? repeatFullReadCoreUnchanged ||
                  locationsMateriallyEqual(
                    existingListingLocation,
                    rawFactsPatch.listingLocation,
                  )
                : repeatFullReadCoreUnchanged &&
                  locationsMateriallyEqual(
                    existingRecord.location,
                    rawFactsPatch.listingLocation,
                  )
            ) {
              delete rawFactsPatch.listingLocation;
            }
          }
        }
      }
      const effectiveFactsPatch = rawFactsPatch
        ? Object.fromEntries(
            Object.entries(rawFactsPatch).filter(
              ([key, value]) =>
                JSON.stringify(existingFacts[key]) !== JSON.stringify(value),
            ),
          )
        : undefined;
      const hasFactsPatch =
        effectiveFactsPatch !== undefined &&
        Object.keys(effectiveFactsPatch).length > 0;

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
        refreshDetails.run(
          replaces,
          nextDescription,
          nextDescription,
          nextDescription,
          hasFactsPatch ? 1 : 0,
          hasFactsPatch ? JSON.stringify(effectiveFactsPatch) : "{}",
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
      merged.add(id);
      if (searchId === null || match.found_by !== searchId)
        alreadySaved.add(id);
      mergedStages.add(match.stage);
    }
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
