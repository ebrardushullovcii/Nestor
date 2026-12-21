import process from "node:process";
import {
  isVerificationMailboxUrl,
  isVerificationBoxWrite,
  redactObservedMailboxText,
  redactRememberedTraceValues,
  redactVerificationText,
} from "./verification-privacy.mjs";

const OMITTED = "[secret omitted]";
const TRACE_URL =
  /\bhttps?:\/\/(?:\[(?:secret|code) omitted\]|[^\s"'<>\\`])+/gi;
// A path step that hands whoever holds the link an account: activation,
// email verification, password reset, magic sign-in and invitation links.
const ONE_TIME_STEP =
  /^(?:activat\w*|verif\w*|confirm\w*|reset\w*|set[-_]?password|password[-_]?reset|passwordreset|magic(?:[-_]?link)?|invit\w*|accept[-_]?invit\w*|passwordless|login[-_]?link|email[-_]?login|unlock|recover\w*)$/i;
// One-time links and signed upload/download URLs carry credentials in these parameters.
const ONE_TIME_PARAM =
  /^(?:\w*token|\w*[_-]?secret|sig|signature|x-amz-(?:signature|credential|security-token)|x-goog-(?:signature|credential)|googleaccessid|key|policy|key-pair-id|expires|otp|nonce|ticket|jwt|auth|hash|session(?:[_-]?id)?|activation\w*|verification\w*|verify\w*|confirm\w*|reset\w*|magic\w*|invit\w*|(?:auth|login|otp|confirmation|activation|reset|magic)[_-]?code)$/i;
const charClass = (c) => (c >= "a" ? 0 : c >= "A" ? 1 : 2);
/**
 * A long random value without a telling name: 64 or more characters of upper
 * and lower case letters and digits that change class from one character to
 * the next about as often as random text does. Job slugs, titles and ids
 * (words, numbers, UUIDs, hex page ids, Workday titles such as
 * Software-Engineer_R-100576, 43-character board ids) stay readable.
 */
const opaqueToken = (value) => {
  if (
    value.length < 64 ||
    !/^[A-Za-z0-9_~.=+-]+$/.test(value) ||
    !/[a-z]/.test(value) ||
    !/[A-Z]/.test(value) ||
    !/\d/.test(value)
  )
    return false;
  let pairs = 0;
  let changes = 0;
  // Words and hex ids (one case) are not counted: only mixed-case runs.
  for (const run of value.split(/[^A-Za-z0-9]+/))
    for (
      let i = /[a-z]/.test(run) && /[A-Z]/.test(run) ? 1 : run.length;
      i < run.length;
      i++
    ) {
      pairs++;
      if (charClass(run[i]) !== charClass(run[i - 1])) changes++;
    }
  return pairs >= 48 && changes / pairs >= 0.3;
};
const decodeName = (name) => {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
};
/** One URL with its one-time tokens masked; everything else kept as written. */
function redactLinkTokens(url) {
  const parts = /^(https?:\/\/[^/?#]*)([^?#]*)(.*)$/is.exec(url);
  if (!parts) return url;
  const [, origin, pathPart, rest] = parts;
  const safePath = /^https?:\/\/opencode\.ai(?::\d+)?$/i.test(origin)
    ? pathPart.replace(
        /^\/console\/wrk_[A-Za-z0-9]+/,
        "/console/[redacted-workspace]",
      )
    : pathPart;
  const segments = safePath.split("/");
  let afterStep = 0;
  for (const [i, segment] of segments.entries()) {
    if (ONE_TIME_STEP.test(segment)) {
      afterStep = 2;
      continue;
    }
    if (
      opaqueToken(segment) ||
      (afterStep > 0 && segment.length >= 6 && /[\dA-Z]/.test(segment))
    )
      segments[i] = OMITTED;
    if (segment && afterStep > 0) afterStep--;
  }
  const tail = rest.replace(
    /([?&#;])([^=&#;]+)=([^&#;]*)/g,
    (all, separator, name, value) =>
      value &&
      value !== OMITTED &&
      (ONE_TIME_PARAM.test(decodeName(name)) || opaqueToken(value))
        ? `${separator}${name}=${OMITTED}`
        : all,
  );
  return origin + segments.join("/") + tail;
}
const SECRET_ENV_KEY = /(?:KEY|TOKEN|SECRET|PASSWORD|MFA_CODE)$/i;
const REGEX_META = /[.*+?^${}()|[\]\\]/g;
const BEARER_TOKEN = /Bearer\s+[^\s"']+/gi;
const QUERY_SECRET =
  /([?&](?:access_token|id_token|token|code|key|api_key|password)=)(?!\[(?:secret|code) omitted\])[^&#\s"']*/gi;
// URL userinfo only: never span quotes or JSON punctuation into a
// neighbouring field such as an email address.
const URL_USERINFO = /(https?:\/\/)[^\s/@:"'<>{},]+:[^\s/@"'<>{},]+@/gi;
const JSON_LEADING = /^\s*[[{]/;
const REASONING_EVENT = /reasoning.*(?:delta|done)/i;
const SECRET_CONTROL =
  /password|one.time|(?:verification|authentication|security|email(?:ed)?)[\W_]+code|\d+[ -]character code|mfa|otp|token|csrf|sessionid/i;
const ENTER_CODE = /enter (?:the|your) code/i;
const OMITTED_KEY = /^(?:reasoning_content|encrypted_content)$/i;
const SECRET_KEY =
  /^(?:authorization|cookies?|set-cookie|password|passwd|token|access_token|refresh_token|id_token|api_key|apiKey|secret|mfaCode|otp)$/i;
const SECRET_VALUE_KEY = /^(?:value|nativeValue|text|answer)$/i;
const JSON_SCHEMA_TYPES = new Set([
  "string",
  "object",
  "array",
  "number",
  "boolean",
]);

const ENV_SECRETS_CACHE_TTL_MS = 5_000;
const IS_TEST_ENV = Boolean(
  process.env.VITEST || process.env.NODE_ENV === "test",
);

const secretKeyCache = new Map();
const secretRegexCache = new Map();
let cachedEnvObject = null;
let cachedEnvKeys = null;
let cachedEnvCheckedAt = 0;
let cachedSecretKeys = [];
let cachedSecretEntries = [];

export function refreshEnvSecretsCache() {
  cachedEnvCheckedAt = 0;
  cachedEnvKeys = null;
}

function isSecretEnvKey(key) {
  let matched = secretKeyCache.get(key);
  if (matched === undefined) {
    matched = SECRET_ENV_KEY.test(key);
    if (secretKeyCache.size >= 4096) secretKeyCache.clear();
    secretKeyCache.set(key, matched);
  }
  return matched;
}

function secretRegexFor(val) {
  let regex = secretRegexCache.get(val);
  if (!regex) {
    // A value counts where it stands as its own token, never inside a longer
    // word: Windows CI sets PGPASSWORD=root, which must not turn "shadow-root"
    // in a tool description into "shadow-[secret omitted]".
    regex = new RegExp(
      `(?<![\\p{L}\\p{N}_-])${val.replace(REGEX_META, "\\$&")}(?![\\p{L}\\p{N}_-])`,
      "gu",
    );
    if (secretRegexCache.size >= 1024) secretRegexCache.clear();
    secretRegexCache.set(val, regex);
  }
  return regex;
}

function getEnvSecrets() {
  const env = process.env;
  const now = Date.now();
  if (
    !IS_TEST_ENV &&
    env === cachedEnvObject &&
    cachedEnvKeys !== null &&
    now - cachedEnvCheckedAt < ENV_SECRETS_CACHE_TTL_MS
  ) {
    return cachedSecretEntries;
  }
  if (env !== cachedEnvObject) {
    cachedEnvObject = env;
    cachedEnvKeys = null;
  }
  cachedEnvCheckedAt = now;
  const keys = Object.getOwnPropertyNames(env);
  let sameKeys =
    cachedEnvKeys !== null && cachedEnvKeys.length === keys.length;
  if (sameKeys) {
    for (let i = 0; i < keys.length; i++) {
      if (keys[i] !== cachedEnvKeys[i]) {
        sameKeys = false;
        break;
      }
    }
  }
  if (!sameKeys) {
    cachedEnvKeys = keys;
    const nextSecretKeys = [];
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (isSecretEnvKey(key)) nextSecretKeys.push(key);
    }
    cachedSecretKeys = nextSecretKeys;
  }

  let activeIdx = 0;
  let sameValues = sameKeys;
  if (sameValues) {
    for (let i = 0; i < cachedSecretKeys.length; i++) {
      const key = cachedSecretKeys[i];
      const val = env[key];
      if (!val || val.length <= 3) continue;
      const existing = cachedSecretEntries[activeIdx];
      if (!existing || existing.key !== key || existing.val !== val) {
        sameValues = false;
        break;
      }
      activeIdx++;
    }
    if (sameValues && activeIdx === cachedSecretEntries.length) {
      return cachedSecretEntries;
    }
  }

  const nextEntries = [];
  for (let i = 0; i < cachedSecretKeys.length; i++) {
    const key = cachedSecretKeys[i];
    const val = env[key];
    if (!val || val.length <= 3) continue;
    nextEntries.push({ key, val, regex: secretRegexFor(val) });
  }
  cachedSecretEntries = nextEntries;
  return nextEntries;
}

function cleanTraceText(text, secrets) {
  if (text.includes("://")) {
    text = text.replace(TRACE_URL, (url) =>
      isVerificationMailboxUrl(url)
        ? "[mailbox address omitted]"
        : redactLinkTokens(url),
    );
  }
  text = redactRememberedTraceValues(
    redactVerificationText(redactObservedMailboxText(text)),
  );
  for (let i = 0; i < secrets.length; i++) {
    const secret = secrets[i];
    if (text.includes(secret.val)) {
      text = text.replace(secret.regex, OMITTED);
    }
  }
  text = text.replace(BEARER_TOKEN, "Bearer [secret omitted]");
  if (text.includes("=")) {
    text = text.replace(QUERY_SECRET, "$1[secret omitted]");
  }
  if (text.includes("://") && text.includes("@")) {
    text = text.replace(URL_USERINFO, "$1[secret omitted]@");
  }
  return text;
}

function visitTraceValue(item, secrets) {
  if (typeof item === "string") {
    // Tool arguments and DB JSON columns are often serialized JSON.
    if (JSON_LEADING.test(item)) {
      try {
        const parsed = JSON.parse(item);
        const cleaned = visitTraceValue(parsed, secrets);
        return JSON.stringify(parsed) === JSON.stringify(cleaned)
          ? cleanTraceText(item, secrets)
          : JSON.stringify(cleaned);
      } catch {
        /* prose */
      }
    }
    return cleanTraceText(item, secrets);
  }
  if (Array.isArray(item))
    return item
      .filter(
        (v) =>
          !v ||
          typeof v !== "object" ||
          !("type" in v) ||
          v.type !== "reasoning",
      )
      .map((entry) => visitTraceValue(entry, secrets));
  if (!item || typeof item !== "object") return item;
  if (item instanceof Error)
    return { name: item.name, message: cleanTraceText(item.message, secrets) };
  const record = item;
  if (typeof record.type === "string" && REASONING_EVENT.test(record.type))
    return { type: record.type, omitted: "private reasoning" };
  // A fill command naming a secret control must not record its value.
  const secretControl =
    SECRET_CONTROL.test(
      [
        record.name,
        record.label,
        record.autocomplete,
        record.credentialRole,
        record.fieldKey != null ? record.groupLabel : undefined,
        record.fieldKey != null ? record.hint : undefined,
        typeof record.fieldKey === "string"
          ? record.fieldKey.split("|").at(-1)
          : undefined,
        record.type,
        record.kind,
      ]
        .filter((v) => typeof v === "string")
        .join(" "),
    ) ||
    (typeof record.fieldKey === "string" &&
      typeof record.nativeValue === "string" &&
      record.nativeValue.length === 1 &&
      ENTER_CODE.test(record.groupLabel ?? ""));
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key, val]) => {
        if (OMITTED_KEY.test(key)) return false;
        return !(
          key === "continuation" &&
          val &&
          typeof val === "object" &&
          val.kind === "reasoning_content"
        );
      })
      .map(([key, val]) => [
        key,
        (SECRET_KEY.test(key) &&
          !(
            val &&
            typeof val === "object" &&
            typeof val.type === "string" &&
            JSON_SCHEMA_TYPES.has(val.type)
          )) ||
        (secretControl && SECRET_VALUE_KEY.test(key)) ||
        ((key === "text" || key === "key") &&
          isVerificationBoxWrite(record.ref, val)) ||
        (record.name === "open_tab" &&
          key === "arguments" &&
          typeof val === "string" &&
          (val.match(TRACE_URL) ?? []).some(isVerificationMailboxUrl))
          ? OMITTED
          : visitTraceValue(val, secrets),
      ]),
  );
}

/** Never retain authentication material or private model continuation state. */
export function traceSafe(value) {
  if (
    value === null ||
    (typeof value !== "string" && typeof value !== "object")
  )
    return value;
  return visitTraceValue(value, getEnvSecrets());
}
