import type { CookiesSetDetails } from "electron";

/** Chromium stores expiry as microseconds since 1601-01-01. */
const CHROMIUM_EPOCH_OFFSET_SECONDS = 11_644_473_600;

/**
 * Counts only; never include origins, account identifiers or secret material.
 * Each reason a row is left out has its own count: an expired cookie costs
 * nothing, while a partitioned or unreadable one can be a live sign-in.
 */
export interface ImportDiagnostics {
  found: number;
  appBound: number;
  unsupportedEncryption: number;
  decryptFailed: number;
  expired: number;
  partitioned: number;
  invalid: number;
  googleCookies: number;
}

export function emptyDiagnostics(): ImportDiagnostics {
  return {
    found: 0,
    appBound: 0,
    unsupportedEncryption: 0,
    decryptFailed: 0,
    expired: 0,
    partitioned: 0,
    invalid: 0,
    googleCookies: 0,
  };
}

type CookieSkipReason = "expired" | "partitioned" | "invalid";

export interface ChromiumCookieRow {
  host_key: string;
  name: string;
  value: string;
  encrypted_value: Uint8Array | null;
  path: string;
  expires_utc: number;
  is_secure: number;
  is_httponly: number;
  samesite: number;
  has_expires: number;
  top_frame_site_key?: string | null;
}

/**
 * Chromium and Firefox both store 2 = Strict, 1 = Lax and 0 = None. Chromium
 * refuses SameSite=None on an insecure cookie, so that case is left unset.
 */
function sameSiteFor(
  value: number,
  secure: boolean,
): NonNullable<CookiesSetDetails["sameSite"]> {
  if (value === 2) return "strict";
  if (value === 1) return "lax";
  if (value === 0 && secure) return "no_restriction";
  return "unspecified";
}

function cookieUrl(hostKey: string, cookiePath: string, secure: boolean) {
  const hostname = hostKey.replace(/^\./, "");
  if (
    !/^[a-zA-Z0-9.-]+$/.test(hostname) ||
    hostname.includes("..") ||
    hostname.endsWith(".") ||
    !cookiePath.startsWith("/")
  )
    return null;
  try {
    const url = new URL(
      `${secure ? "https" : "http"}://${hostname}${cookiePath}`,
    );
    return url.hostname === hostname.toLowerCase() ? url.href : null;
  } catch {
    return null;
  }
}

function chromiumExpiry(row: ChromiumCookieRow): number | null {
  return row.has_expires === 1 && row.expires_utc > 0
    ? row.expires_utc / 1_000_000 - CHROMIUM_EPOCH_OFFSET_SECONDS
    : null;
}

/** Why a Chromium row cannot be written to Nestor's session, if it cannot. */
export function chromiumCookieSkipReason(
  row: ChromiumCookieRow,
  now = Date.now() / 1000,
): CookieSkipReason | null {
  if (row.top_frame_site_key) return "partitioned";
  if (!cookieUrl(row.host_key, row.path || "/", row.is_secure === 1))
    return "invalid";
  const expires = chromiumExpiry(row);
  return expires !== null && expires <= now ? "expired" : null;
}

export function chromiumCookieToDetails(
  row: ChromiumCookieRow,
  value: string,
  now = Date.now() / 1000,
): CookiesSetDetails | null {
  if (chromiumCookieSkipReason(row, now)) return null;
  const secure = row.is_secure === 1;
  const url = cookieUrl(row.host_key, row.path || "/", secure);
  if (!url) return null;
  const expires = chromiumExpiry(row);
  return {
    url,
    name: row.name,
    value,
    path: row.path || "/",
    ...(row.host_key.startsWith(".") ? { domain: row.host_key } : {}),
    secure,
    httpOnly: row.is_httponly === 1,
    ...(expires !== null ? { expirationDate: expires } : {}),
    sameSite: sameSiteFor(row.samesite, secure),
  };
}

export interface FirefoxCookieRow {
  host: string;
  name: string;
  value: string;
  path: string;
  expiry: number;
  isSecure: number;
  isHttpOnly: number;
  sameSite: number;
  originAttributes?: string | null;
}

/** Why a Firefox row cannot be written to Nestor's session, if it cannot. */
export function firefoxCookieSkipReason(
  row: FirefoxCookieRow,
  now = Date.now() / 1000,
): CookieSkipReason | null {
  // Firefox uses the suffix to keep container and partitioned cookies apart.
  // The destination has one default context and cannot preserve that scope.
  if (row.originAttributes) return "partitioned";
  if (!cookieUrl(row.host, row.path || "/", row.isSecure === 1))
    return "invalid";
  return row.expiry > 0 && row.expiry <= now ? "expired" : null;
}

export function firefoxCookieToDetails(
  row: FirefoxCookieRow,
  now = Date.now() / 1000,
): CookiesSetDetails | null {
  if (firefoxCookieSkipReason(row, now)) return null;
  const secure = row.isSecure === 1;
  const url = cookieUrl(row.host, row.path || "/", secure);
  if (!url) return null;
  return {
    url,
    name: row.name,
    value: row.value,
    path: row.path || "/",
    ...(row.host.startsWith(".") ? { domain: row.host } : {}),
    secure,
    httpOnly: row.isHttpOnly === 1,
    ...(row.expiry > 0 ? { expirationDate: row.expiry } : {}),
    sameSite: sameSiteFor(row.sameSite, secure),
  };
}

/** google.com and its country and service hosts (accounts, mail, youtube). */
export function isGoogleAccountHost(hostname: string): boolean {
  const host = hostname.replace(/^\./u, "").toLowerCase();
  return (
    /(^|\.)google\.(?:com|[a-z]{2}|(?:co|com)\.[a-z]{2})$/u.test(host) ||
    /(^|\.)youtube\.com$/u.test(host)
  );
}

function normalizeCookieDomain(
  domain: string | undefined,
  url?: string,
): string {
  const raw = (domain ?? "").trim();
  if (raw) return raw.replace(/^\./u, "").toLowerCase();
  if (!url) return "";
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function normalizeCookiePath(cookiePath: string | undefined): string {
  const trimmed = (cookiePath ?? "").trim();
  return trimmed || "/";
}

function liveCookieKey(
  name: string,
  normalizedDomain: string,
  cookiePath: string,
): string {
  return `${name}\0${normalizedDomain}\0${cookiePath}`;
}

export function collectLiveCookieKeys(
  existing: readonly Electron.Cookie[],
  nowSeconds = Date.now() / 1000,
): Set<string> {
  const keys = new Set<string>();
  for (const cookie of existing) {
    if (
      typeof cookie.expirationDate === "number" &&
      cookie.expirationDate <= nowSeconds
    ) {
      continue;
    }
    const name = cookie.name;
    const domain = normalizeCookieDomain(cookie.domain);
    if (!name || !domain) continue;
    keys.add(liveCookieKey(name, domain, normalizeCookiePath(cookie.path)));
  }
  return keys;
}

export function matchesExistingLiveCookie(
  cookie: CookiesSetDetails,
  existingKeys: ReadonlySet<string>,
): boolean {
  if (existingKeys.size === 0) return false;
  const name = cookie.name;
  const domain = normalizeCookieDomain(cookie.domain, cookie.url);
  if (!name || !domain) return false;
  return existingKeys.has(
    liveCookieKey(name, domain, normalizeCookiePath(cookie.path)),
  );
}
