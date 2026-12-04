import { isVerificationMailboxUrl } from "./verification-privacy.mjs";

const CREDENTIAL_QUERY_PARAM =
  /^(?:\w*[_-]?(?:token|secret|password|passwd|pwd|jwt|apikey|api[_-]?key|auth|signature|sig|session(?:[_-]?id)?|credential|cookie|csrf|xsrf|nonce|otp|passcode|pin|ticket|hash|policy|key[_-]?pair[_-]?id|expires|access[_-]?key|client[_-]?secret)|code|key|x-amz-(?:signature|credential|security-token)|x-goog-(?:signature|credential)|googleaccessid|activation\w*|verification\w*|verify\w*|confirm\w*|reset\w*|magic\w*|invit\w*)$/iu;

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

/**
 * Strips userinfo, credential/token query parameters, opaque secret parameter
 * values, and credential-bearing hash fragments from a parsed URL in place.
 */
export function stripUrlCredentials(parsed: URL): URL {
  parsed.username = "";
  parsed.password = "";
  for (const [name, val] of [...parsed.searchParams.entries()]) {
    if (
      CREDENTIAL_QUERY_PARAM.test(name.trim()) ||
      isOpaqueUrlSecretValue(val)
    ) {
      parsed.searchParams.delete(name);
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
