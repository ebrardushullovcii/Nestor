import { URL as NodeURL } from "node:url";

import { hasPostingIdentifierSegment } from "./unique-posting-target";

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

/** A sign-in, error, blog or shared list page, by its path alone. */
function isNonPostingPath(segments: readonly string[]): boolean {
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
  return false;
}

/** The query says the page is an error, or that it leads somewhere else. */
function readNonPostingQuery(parsed: URL): "error" | "redirect" | null {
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
        return "error";
      }
      if (NON_POSTING_REDIRECT_PARAMS.has(key)) {
        hasRedirectParam = true;
      }
    }
  }
  return hasRedirectParam ? "redirect" : null;
}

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
  if (isNonPostingPath(segments)) return true;
  const query = readNonPostingQuery(parsed);
  if (query === "error") return true;
  if (
    NON_POSTING_AUTH_HOST_PREFIXES.some((prefix) => host.startsWith(prefix)) &&
    (segments.length === 0 ||
      query === "redirect" ||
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
