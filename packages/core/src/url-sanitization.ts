import { traceSafe } from "./trace-redaction.mjs";
import { isVerificationMailboxUrl } from "./verification-privacy.mjs";

const CREDENTIAL_QUERY_PARAM =
  /^(?:\w*[_-]?(?:token|secret|password|passwd|pwd|jwt|apikey|api[_-]?key|auth|signature|sig|session(?:[_-]?id)?|credential|cookie|csrf|xsrf|nonce|otp|passcode|pin|ticket|hash|policy|key[_-]?pair[_-]?id|expires|access[_-]?key|client[_-]?secret)|__?cf_chl_\w*|code|key|x-amz-(?:signature|credential|security-token)|x-goog-(?:signature|credential)|googleaccessid|activation\w*|verification\w*|verify\w*|confirm\w*|reset\w*|magic\w*|invit\w*)$/iu;

const JWT_VALUE =
  /^eyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}$/u;

const UUID_VALUE =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/iu;

const CREDENTIAL_HASH_FRAGMENT =
  /(?:^|[#&?])(?:access_token|id_token|token|code|secret|sig|signature|session|session_id|jwt|password|auth|otp|key)(?:=|$)/iu;

/**
 * Detects opaque secret tokens (JWTs or high-entropy mixed-case alphanumeric
 * strings) while preserving legitimate posting/requisition identifiers (UUIDs,
 * numeric IDs, lowercase hex hashes, CamelCase or hyphenated role slugs).
 */
export function isOpaqueUrlSecretValue(value: string): boolean {
  const trimmed = value.trim();
  if (JWT_VALUE.test(trimmed)) return true;
  if (trimmed.length < 32 || UUID_VALUE.test(trimmed)) return false;
  if (
    !/^[A-Za-z0-9._~+/=-]+$/u.test(trimmed) ||
    !/[a-z]/u.test(trimmed) ||
    !/[A-Z]/u.test(trimmed) ||
    !/\d/u.test(trimmed)
  ) {
    return false;
  }
  const charClass = (c: string) => (c >= "a" ? 0 : c >= "A" ? 1 : 2);
  let pairs = 0;
  let changes = 0;
  for (const run of trimmed.split(/[^A-Za-z0-9]+/u)) {
    if (run.length < 2) continue;
    for (let i = 1; i < run.length; i++) {
      pairs++;
      if (charClass(run.charAt(i)) !== charClass(run.charAt(i - 1))) changes++;
    }
  }
  return pairs >= 24 && changes / pairs >= 0.35;
}

function decodeNestedValue(value: string): string {
  let current = value.trim();
  for (let i = 0; i < 2; i += 1) {
    if (!/%[0-9a-f]{2}/iu.test(current)) break;
    try {
      const next = decodeURIComponent(current);
      if (next === current) break;
      current = next;
    } catch {
      break;
    }
  }
  return current;
}

function sanitizeNestedUrlParam(
  rawValue: string,
  depth: number,
): { action: "keep" } | { action: "delete" } | { action: "replace"; value: string } {
  if (depth >= 3) return { action: "keep" };
  const candidate = decodeNestedValue(rawValue);
  if (!candidate) return { action: "keep" };
  if (isVerificationMailboxUrl(candidate)) return { action: "delete" };
  if (/^https?:\/\//iu.test(candidate)) {
    const nested = URL.parse(candidate);
    if (!nested) return { action: "keep" };
    if (isVerificationMailboxUrl(nested.toString())) return { action: "delete" };
    const before = nested.toString();
    stripUrlCredentials(nested, depth + 1);
    const after = nested.toString();
    return after !== before ? { action: "replace", value: after } : { action: "keep" };
  }
  if (/^\/[^\s]*[?#]/u.test(candidate) || /^[^\s/?#]+\?[^\s#]+=[^\s#]*/u.test(candidate)) {
    const leadingSlash = candidate.startsWith("/");
    const nested = URL.parse(
      leadingSlash ? candidate : `/${candidate}`,
      "https://nested.invalid",
    );
    if (!nested) return { action: "keep" };
    const before = `${nested.pathname}${nested.search}${nested.hash}`;
    stripUrlCredentials(nested, depth + 1);
    const after = `${nested.pathname}${nested.search}${nested.hash}`;
    if (after !== before) {
      return {
        action: "replace",
        value: leadingSlash ? after : after.replace(/^\//u, ""),
      };
    }
  }
  return { action: "keep" };
}

/**
 * Strips userinfo, credential/token query parameters, opaque secret parameter
 * values, nested URL credentials, and credential-bearing hash fragments from a
 * parsed URL in place.
 */
export function stripUrlCredentials(parsed: URL, depth = 0): URL {
  parsed.username = "";
  parsed.password = "";
  const entries = [...parsed.searchParams.entries()];
  const keysToRewrite = new Set<string>();
  const nextEntries: [string, string][] = [];
  for (const [name, val] of entries) {
    if (
      CREDENTIAL_QUERY_PARAM.test(name.trim()) ||
      isOpaqueUrlSecretValue(val)
    ) {
      keysToRewrite.add(name);
      continue;
    }
    const nested = sanitizeNestedUrlParam(val, depth);
    if (nested.action === "delete") {
      keysToRewrite.add(name);
      continue;
    }
    if (nested.action === "replace") {
      keysToRewrite.add(name);
      nextEntries.push([name, nested.value]);
      continue;
    }
    nextEntries.push([name, val]);
  }
  if (keysToRewrite.size > 0) {
    for (const key of new Set(entries.map(([name]) => name))) {
      parsed.searchParams.delete(key);
    }
    for (const [name, val] of nextEntries) {
      parsed.searchParams.append(name, val);
    }
  }
  if (parsed.hash && CREDENTIAL_HASH_FRAGMENT.test(parsed.hash)) {
    parsed.hash = "";
  }
  return parsed;
}

/**
 * Sanitizes an HTTP(S) URL before storing it or surfacing it to Fit/Apply
 * models. Strips userinfo, credential query parameters, opaque secret values,
 * and credential hash fragments; returns null for verification mailbox URLs
 * or invalid/non-HTTP(S) URLs.
 */
export function sanitizeRecordedUrl(
  value: string | null | undefined,
): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (isVerificationMailboxUrl(trimmed)) return null;
  stripUrlCredentials(parsed);
  return parsed.toString();
}

/** A page we can offer after a browser restart. Never carry a fragment or a
 * one-use path from a verification link into a saved handoff. */
export function sanitizeReopenUrl(
  value: string | null | undefined,
): string | null {
  const cleaned = sanitizeRecordedUrl(value);
  if (!cleaned) return null;
  const url = new URL(cleaned);
  url.hash = "";
  return traceSafe(url.href) === url.href ? url.href : null;
}
