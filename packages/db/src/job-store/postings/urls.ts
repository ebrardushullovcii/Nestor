import { URL as NodeURL } from "node:url";
import {
  UUID_SEGMENT,
  hasUniquePostingTargetWithCheck,
} from "./unique-posting-target";
import {
  sanitizeRecordedUrl,
  stripUrlCredentials,
} from "@nestor/core/run-trace";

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

export function stripTrackingInPlace(url: URL): URL {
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
export function withoutTracking(value: string): URL {
  return stripTrackingInPlace(new URL(value.trim()));
}

const CANONICAL_POSTING_TAIL_SEGMENTS = new Set([
  "application",
  "apply",
  "confirmation",
]);

export function formatNormalizedUrl(url: URL): string {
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

/** A site is its host and first path segment: several boards share a host. */
export function siteOf(url: string): string {
  try {
    const parsed = new URL(url);
    const first = parsed.pathname.split("/").find(Boolean) ?? "";
    return `${parsed.host.toLowerCase()}/${first.toLowerCase()}`;
  } catch {
    return url.toLowerCase();
  }
}

export const LOCALE_SEGMENT_RE = /^[a-z]{2}(?:-[a-z]{2})?$/iu;

/**
 * Host and tenant segment ignoring an optional leading locale segment
 * (e.g. `/en-US/WP_Engine/...` and `/WP_Engine/...` share tenant site
 * `<host>/wp_engine`).
 */
export function tenantSiteOf(url: string): string {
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

export function isNonPostingApplyParsed(parsed: URL): boolean {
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

export function isSpecificCleanedUrl(parsed: URL): boolean {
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

export function isApiEndpointPath(url: string): boolean {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    return pathname.startsWith("/api/") || pathname.includes("/api/v");
  } catch {
    return false;
  }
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
 * True when a normalized destination URL structurally carries a unique
 * requisition/posting identifier (UUID leaf, posting container + strong ID
 * leaf such as `/jobs/7776635`, `/p/<hex-id>-slug`, Workday `_JR102884`, or an
 * explicit unique posting-ID query parameter). Shared or regional portals such
 * as `/apply/europe` or `/intake/shared-42` return false.
 */
export function hasUniquePostingTarget(target: string): boolean {
  return hasUniquePostingTargetWithCheck(target, isNonPostingApplyParsed);
}
