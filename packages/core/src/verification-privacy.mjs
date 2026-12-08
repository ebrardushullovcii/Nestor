import { AsyncLocalStorage } from "node:async_hooks";
import { URL } from "node:url";

// Transient browser/model context only. Page privacy follows the active step.
// Model payloads can still quote private history after that step has ended.
const contexts = new AsyncLocalStorage();
export function withVerificationPrivacy(work) {
  const state = {
    active: true,
    private: false,
    omitAuxiliaryTrace: false,
    privateHistory: false,
    secrets: new Set(),
    mailboxTexts: [],
    mailboxExcerpts: new Map(),
    mailboxHeaderValues: new Set(),
    mailboxSubjectValues: new Map(),
    traceValues: new Map(),
    boxes: "",
    boxValues: new Map(),
    boxWrites: new Set(),
    held: [],
  };
  state.redact = (text) => redactRememberedSecrets(text, state);
  state.mailboxRedactor = {
    hasHistory: () => state.privateHistory,
    redact: (text) => redactObservedMailboxFromState(text, state),
  };
  return contexts.run(state, async () => {
    try {
      return await work();
    } finally {
      releaseVerificationTrace(state);
    }
  });
}
function activeStore() {
  const state = contexts.getStore();
  return state?.active ? state : undefined;
}
function releaseVerificationTrace(state) {
  closeBoxes(state);
  state.active = false;
  state.private = false;
  const codeSeen = state.secrets.size > 0;
  for (const write of state.held.splice(0)) {
    try {
      write(codeSeen);
    } catch {
      /* Evidence never changes execution. */
    }
  }
  state.mailboxTexts.length = 0;
}
// A code typed one character per box is one secret: the joined characters.
function closeBoxes(state) {
  const code = currentBoxCode(state);
  if (code.length > 1) state.secrets.add(code);
  state.boxes = "";
  state.boxValues.clear();
}
const currentBoxCode = (state) =>
  state.boxes + [...state.boxValues.values()].join("");
/** Hold evidence from the current verification step until secrets are known. */
export function markVerificationPrivate() {
  const state = activeStore();
  if (!state || state.private) return;
  state.private = true;
  closeBoxes(state);
}
export function verificationIsPrivate() {
  const state = activeStore();
  return state?.private === true || state?.omitAuxiliaryTrace === true;
}
export function setVerificationPagePrivate(isPrivate) {
  const state = activeStore();
  if (!state) return;
  if (isPrivate) {
    markVerificationPrivate();
    state.privateHistory = true;
  } else if (state.private) {
    closeBoxes(state);
    state.private = false;
  }
}
export function setAuxiliaryVerificationTraceOmitted(omitted) {
  const state = activeStore();
  if (!state) return;
  if (omitted && !state.omitAuxiliaryTrace) closeBoxes(state);
  state.omitAuxiliaryTrace = omitted;
  if (omitted) state.privateHistory = true;
}
export function auxiliaryVerificationTraceIsOmitted() {
  return activeStore()?.omitAuxiliaryTrace === true;
}
export function verificationHistoryIsPrivate() {
  return contexts.getStore()?.privateHistory === true;
}
const EMAIL_ADDRESS_GLOBAL_PATTERN =
  /\b[^\s@<>()[\],;:"']+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu;
const COMMON_MAILBOX_WORDS = new Set([
  "about",
  "account",
  "action",
  "address",
  "after",
  "again",
  "alert",
  "always",
  "application",
  "applied",
  "apply",
  "april",
  "august",
  "auth",
  "backup",
  "before",
  "below",
  "between",
  "browser",
  "button",
  "career",
  "careers",
  "check",
  "click",
  "close",
  "code",
  "codes",
  "company",
  "complete",
  "confirm",
  "confirmation",
  "confirmed",
  "contact",
  "continue",
  "copy",
  "date",
  "dear",
  "december",
  "decline",
  "delete",
  "details",
  "email",
  "emails",
  "employer",
  "english",
  "enter",
  "error",
  "example",
  "expired",
  "expires",
  "false",
  "february",
  "female",
  "field",
  "finish",
  "first",
  "form",
  "friday",
  "from",
  "full",
  "gmail",
  "google",
  "have",
  "hello",
  "help",
  "here",
  "home",
  "hours",
  "html",
  "http",
  "https",
  "hybrid",
  "inbox",
  "info",
  "information",
  "invalid",
  "january",
  "jobs",
  "july",
  "june",
  "last",
  "later",
  "letter",
  "link",
  "login",
  "mail",
  "mailbox",
  "male",
  "march",
  "message",
  "messages",
  "minute",
  "minutes",
  "monday",
  "month",
  "more",
  "name",
  "never",
  "next",
  "none",
  "note",
  "notes",
  "notice",
  "november",
  "null",
  "number",
  "october",
  "once",
  "online",
  "only",
  "onsite",
  "open",
  "other",
  "outlook",
  "page",
  "part",
  "passcode",
  "password",
  "pending",
  "person",
  "personal",
  "phone",
  "platform",
  "please",
  "position",
  "prefer",
  "previous",
  "private",
  "profile",
  "received",
  "reference",
  "remote",
  "reply",
  "request",
  "requested",
  "required",
  "reset",
  "result",
  "results",
  "resume",
  "review",
  "role",
  "saturday",
  "save",
  "search",
  "security",
  "send",
  "sender",
  "sent",
  "september",
  "settings",
  "sign",
  "signin",
  "site",
  "status",
  "step",
  "subject",
  "submit",
  "submitted",
  "sunday",
  "support",
  "team",
  "thank",
  "thanks",
  "that",
  "their",
  "there",
  "these",
  "this",
  "thursday",
  "time",
  "today",
  "token",
  "tomorrow",
  "true",
  "tuesday",
  "under",
  "update",
  "user",
  "valid",
  "verification",
  "verify",
  "verifying",
  "waiting",
  "webmail",
  "wednesday",
  "welcome",
  "with",
  "work",
  "year",
  "years",
  "your",
]);

function normalizeWhitespace(text) {
  return text.replace(/\s+/gu, " ").trim();
}

function isNonTrivialMailboxExcerpt(text) {
  const normalized = normalizeWhitespace(text);
  if (normalized.length < 8) return false;
  if (EMAIL_ADDRESS_PATTERN.test(normalized)) return true;
  if (!normalizeWhitespace(stripMailboxHeaderDates(normalized))) return false;
  if (/^[A-Za-z]+$/u.test(normalized)) return false;
  const words = normalized.split(/\s+/u).filter(Boolean);
  if (words.length >= 3) return true;
  if (words.length === 2 && normalized.length >= 12) return true;
  if (normalized.length >= 8 && /[\d:@]/u.test(normalized)) return true;
  return false;
}

const GENERIC_JOB_TITLE_MODIFIERS = new Set([
  "ai",
  "android",
  "api",
  "application",
  "applications",
  "associate",
  "automation",
  "back",
  "backend",
  "back-end",
  "cloud",
  "compiler",
  "core",
  "customer",
  "cybersecurity",
  "data",
  "database",
  "design",
  "developer",
  "devops",
  "distributed",
  "embedded",
  "engineering",
  "enterprise",
  "executive",
  "field",
  "finance",
  "firmware",
  "foundations",
  "founding",
  "front",
  "frontend",
  "front-end",
  "full",
  "fullstack",
  "full-stack",
  "graphics",
  "growth",
  "hardware",
  "head",
  "infrastructure",
  "integrations",
  "internal",
  "ios",
  "it",
  "junior",
  "kernel",
  "lead",
  "learning",
  "machine",
  "marketing",
  "mid",
  "mid-level",
  "ml",
  "mobile",
  "network",
  "networking",
  "operations",
  "people",
  "platform",
  "principal",
  "product",
  "production",
  "qa",
  "quality",
  "recruiting",
  "reliability",
  "remote",
  "research",
  "robotics",
  "runtime",
  "sales",
  "sdk",
  "security",
  "senior",
  "site",
  "software",
  "solutions",
  "sre",
  "sr",
  "stack",
  "staff",
  "support",
  "system",
  "systems",
  "talent",
  "technical",
  "test",
  "ui",
  "ux",
  "vp",
  "web",
]);

const GENERIC_JOB_TITLE_NOUNS = new Set([
  "administrator",
  "analyst",
  "architect",
  "consultant",
  "coordinator",
  "designer",
  "developer",
  "director",
  "engineer",
  "intern",
  "lead",
  "manager",
  "researcher",
  "scientist",
  "specialist",
  "technician",
]);

function isGenericJobTitleCore(normalized) {
  if (!normalized || /[\d@:/"'<>?!=]/u.test(normalized)) return false;
  const words = normalized
    .replace(/[,&/()]+/gu, " ")
    .split(/\s+/u)
    .map((word) => word.toLowerCase())
    .filter(Boolean);
  if (words.length < 2 || words.length > 5) return false;
  let hasRoleNoun = false;
  for (const word of words) {
    if (GENERIC_JOB_TITLE_NOUNS.has(word)) {
      hasRoleNoun = true;
      continue;
    }
    if (!GENERIC_JOB_TITLE_MODIFIERS.has(word)) return false;
  }
  return hasRoleNoun;
}

/**
 * True ONLY when a phrase is purely a generic job title built from standard
 * seniority/domain/role words (e.g. "Senior Software Engineer"), with zero
 * arbitrary words that could contain personal names or private mailbox content.
 * Full email lines, headers, and subjects with qualifiers/names stay redacted.
 */
function isGenericJobTitlePhrase(normalized) {
  return isGenericJobTitleCore(normalized);
}

function addMailboxExcerpt(target, raw) {
  const normalized = normalizeWhitespace(raw);
  if (
    isNonTrivialMailboxExcerpt(normalized) &&
    !isGenericJobTitlePhrase(normalized)
  ) {
    target.add(normalized);
  }
  const withoutTrailingPunct = normalized.replace(/[.!?;:]+$/u, "").trim();
  if (
    withoutTrailingPunct !== normalized &&
    isNonTrivialMailboxExcerpt(withoutTrailingPunct) &&
    !isGenericJobTitlePhrase(withoutTrailingPunct)
  ) {
    target.add(withoutTrailingPunct);
  }
}

function extractMailboxHeaderValues(text) {
  const values = new Set();
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) continue;
    const header =
      /^(?:from|to|cc|bcc|sender|subject|reply-to)\s*:\s*(.+)$/iu.exec(line);
    if (!header?.[1]) continue;
    const normalized = normalizeWhitespace(header[1]);
    if (normalized.length >= 3) values.add(normalized.toLowerCase());
    const withoutTrailingPunct = normalized.replace(/[.!?;:]+$/u, "").trim();
    if (withoutTrailingPunct.length >= 3) {
      values.add(withoutTrailingPunct.toLowerCase());
    }
  }
  return values;
}

function extractMailboxSubjectValues(text) {
  const values = new Set();
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) continue;
    const header = /^subject\s*:\s*(.+)$/iu.exec(line);
    if (!header?.[1]) continue;
    const normalized = normalizeWhitespace(header[1]);
    if (normalized.length >= 3) values.add(normalized);
    const withoutTrailingPunct = normalized.replace(/[.!?;:]+$/u, "").trim();
    if (withoutTrailingPunct.length >= 3) values.add(withoutTrailingPunct);
  }
  return values;
}

function compileQuotedMailboxSubjectPattern(subject) {
  const pattern = subject
    .split(/\s+/u)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\s+");
  return new RegExp(`(["'“”«»])${pattern}(["'“”«»])`, "giu");
}

function extractMailboxExcerpts(text) {
  const excerpts = new Set();
  for (const email of text.match(EMAIL_ADDRESS_GLOBAL_PATTERN) ?? []) {
    addMailboxExcerpt(excerpts, email);
  }
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || /^date\s*:/iu.test(line)) continue;
    addMailboxExcerpt(excerpts, line);
    const header =
      /^(?:from|to|cc|bcc|sender|subject|reply-to)\s*:\s*(.+)$/iu.exec(line);
    const candidates = header ? [line, header[1]] : [line];
    for (const candidate of candidates) {
      addMailboxExcerpt(excerpts, candidate);
      for (const segment of candidate.split(/\s+[—–|]\s+|\s+-\s+|;\s+/u)) {
        addMailboxExcerpt(excerpts, segment);
        for (const sentence of segment.split(/(?<=[.!?])\s+/u)) {
          addMailboxExcerpt(excerpts, sentence);
          for (const clause of sentence.split(/,\s+/u)) {
            const normalizedClause = normalizeWhitespace(clause);
            if (
              normalizedClause.length >= 16 &&
              normalizedClause.split(/\s+/u).length >= 3
            ) {
              addMailboxExcerpt(excerpts, normalizedClause);
            }
          }
        }
      }
    }
  }
  return excerpts;
}

function compileMailboxExcerptPattern(excerpt) {
  const pattern = excerpt
    .split(/\s+/u)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\s+");
  return new RegExp(
    `(?<![\\p{L}\\p{N}_-])${pattern}(?![\\p{L}\\p{N}_-])`,
    "giu",
  );
}

export function rememberPrivateMailboxText(text) {
  const state = activeStore();
  if (!state || typeof text !== "string") return;
  const trimmed = text.trim();
  if (!trimmed) return;
  state.privateHistory = true;
  if (!state.mailboxTexts.includes(trimmed)) {
    if (state.mailboxTexts.length >= 64) state.mailboxTexts.shift();
    state.mailboxTexts.push(trimmed);
  }
  for (const headerValue of extractMailboxHeaderValues(trimmed)) {
    if (state.mailboxHeaderValues.size < 256) {
      state.mailboxHeaderValues.add(headerValue);
    }
  }
  for (const subjectValue of extractMailboxSubjectValues(trimmed)) {
    const key = subjectValue.toLowerCase();
    if (state.mailboxSubjectValues.has(key)) continue;
    if (state.mailboxSubjectValues.size < 128) {
      state.mailboxSubjectValues.set(
        key,
        compileQuotedMailboxSubjectPattern(subjectValue),
      );
    }
  }
  for (const excerpt of extractMailboxExcerpts(trimmed)) {
    const key = excerpt.toLowerCase();
    if (state.mailboxExcerpts.has(key)) continue;
    if (state.mailboxExcerpts.size >= 256) {
      const oldest = state.mailboxExcerpts.keys().next().value;
      if (oldest !== undefined) state.mailboxExcerpts.delete(oldest);
    }
    state.mailboxExcerpts.set(key, compileMailboxExcerptPattern(excerpt));
  }
}

export function snapshotObservedMailboxTexts() {
  const texts = contexts.getStore()?.mailboxTexts;
  return texts?.length ? [...texts] : [];
}

function redactObservedMailboxFromState(text, state) {
  if (!state || typeof text !== "string" || !text) {
    return text;
  }
  const normalizedWhole = normalizeWhitespace(text).toLowerCase();
  if (
    normalizedWhole &&
    state.mailboxHeaderValues?.has(normalizedWhole)
  ) {
    return "[mailbox text omitted]";
  }
  if (state.mailboxSubjectValues?.size) {
    for (const pattern of state.mailboxSubjectValues.values()) {
      text = text.replace(pattern, "$1[mailbox text omitted]$2");
    }
  }
  if (state.mailboxExcerpts.size === 0) {
    return text;
  }
  const entries = [...state.mailboxExcerpts.entries()].sort(
    (a, b) => b[0].length - a[0].length,
  );
  for (const [, pattern] of entries) {
    text = text.replace(pattern, "[mailbox text omitted]");
  }
  return text;
}

export function redactObservedMailboxText(text) {
  return redactObservedMailboxFromState(text, contexts.getStore());
}

function stripMailboxHeaderDates(text) {
  return text
    .replace(
      /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?[ \t]+\d{1,2},?[ \t]+\d{4}\b/giu,
      " ",
    )
    .replace(
      /\b\d{1,2}[ \t]+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?,?[ \t]+\d{4}\b/giu,
      " ",
    )
    .replace(/\b\d{4}-\d{2}-\d{2}\b/gu, " ")
    .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/gu, " ")
    .replace(/(?:copyright|©)[ \t]*\d{4}(?:[ \t]*[-–][ \t]*\d{4})?/giu, " ");
}
export function wasObservedInPrivateMailbox(value) {
  const state = contexts.getStore();
  if (!state?.privateHistory || typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length < 3) return false;
  if (redactRememberedSecrets(trimmed, state) !== trimmed) return true;
  const isDigitCodeLike =
    /^(?=.*\d)[A-Za-z0-9_-]{3,}$/u.test(trimmed) ||
    (/^[\d\p{Zs}\t-]+$/u.test(trimmed) &&
      trimmed.replace(/\D/gu, "").length >= 3);
  const isLettersOnlyCodeLike =
    !isDigitCodeLike && /^[A-Za-z][A-Za-z_-]{3,}$/u.test(trimmed);
  if (!isDigitCodeLike && !isLettersOnlyCodeLike) return false;
  if (state.mailboxTexts.length === 0) return isDigitCodeLike;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const exactPattern = new RegExp(
    `(?<![\\p{L}\\p{N}_-])${escaped}(?![\\p{L}\\p{N}_-])`,
    "iu",
  );
  if (isDigitCodeLike) {
    const digits = /^[\d\p{Zs}\t-]+$/u.test(trimmed)
      ? trimmed.replace(/\D/gu, "")
      : "";
    const spacedDigitsPattern =
      digits.length >= 3
        ? new RegExp(
            `(?<![\\p{L}\\p{N}_-])${digits.split("").join("[\\p{Zs}\\t-]*")}(?![\\p{L}\\p{N}_-])`,
            "u",
          )
        : null;
    return state.mailboxTexts.some((chunk) => {
      const searchable = stripMailboxHeaderDates(chunk);
      return (
        exactPattern.test(searchable) ||
        (spacedDigitsPattern ? spacedDigitsPattern.test(searchable) : false)
      );
    });
  }
  const explicitCodeCuePattern =
    /(?:verification|security|confirmation|sign[- ]?in|login|one[- ]?time|pass|auth|access)?\s*(?:code|pin|otp|token)\s*(?:is|:|-|–)?\s*["'«“]?\s*$/iu;
  const isCommonWord = COMMON_MAILBOX_WORDS.has(trimmed.toLowerCase());
  const lettersPattern = new RegExp(
    `(?<![\\p{L}\\p{N}_-])${escaped}(?![\\p{L}\\p{N}_-])`,
    "giu",
  );
  return state.mailboxTexts.some((chunk) => {
    const searchable = stripMailboxHeaderDates(chunk)
      .replace(/Google Account:[^\r\n]*/giu, " ")
      .replace(EMAIL_ADDRESS_GLOBAL_PATTERN, " ");
    lettersPattern.lastIndex = 0;
    for (
      let match = lettersPattern.exec(searchable);
      match !== null;
      match = lettersPattern.exec(searchable)
    ) {
      const preceding = searchable.slice(
        Math.max(0, match.index - 48),
        match.index,
      );
      if (explicitCodeCuePattern.test(preceding)) return true;
      // Ignore common words and plain Title-Case proper nouns outside explicit
      // code cues while catching ALL-CAPS, mixed-case, hyphenated, and opaque codes.
      if (!isCommonWord && !/^[A-Z][a-z]+$/u.test(match[0])) return true;
    }
    return false;
  });
}
export function hasRememberedVerificationSecrets() {
  const state = contexts.getStore();
  return Boolean(
    state && (state.secrets.size > 0 || currentBoxCode(state).length > 1),
  );
}
export function isVerificationMailboxUrl(url) {
  const address = typeof url === "string" ? URL.parse(url) : null;
  if (!address) return false;
  const host = address.hostname.toLowerCase();
  return (
    /^(?:mail|webmail)\./u.test(host) ||
    /^(?:(?:www\.)?gmail\.com|outlook\.(?:live|office|office365)\.com|(?:app\.)?(?:fastmail|hey|tuta)\.com|proton\.me)$/u.test(
      host,
    ) ||
    (/^(?:www\.)?(?:icloud|zoho)\.com$/u.test(host) &&
      /^\/mail(?:\/|$)/iu.test(address.pathname))
  );
}
/**
 * Queues an evidence write until the run ends. Returns false when nothing is
 * held, and the caller writes now. The write learns whether any code was used.
 */
export function holdVerificationTrace(write) {
  const state = activeStore();
  if (!state?.private) return false;
  state.held.push(write);
  return true;
}
export function rememberVerificationSecret(value, ref) {
  const state = activeStore();
  if (!state || typeof value !== "string" || !value) return;
  state.private = true;
  state.secrets.add(value);
  const trimmed = value.trim();
  if (trimmed.length > 1) {
    state.secrets.add(trimmed);
    if (/^[\d\p{Zs}\t-]+$/u.test(trimmed)) {
      const collapsed = trimmed.replace(/\D/gu, "");
      if (collapsed.length >= 3) state.secrets.add(collapsed);
    }
  }
  if (value.length === 1) {
    if (ref) {
      state.boxValues.set(ref, value);
      state.boxWrites.add(JSON.stringify([ref, value]));
    } else state.boxes += value;
  } else closeBoxes(state);
}
/** Match an observed single-box write only inside structured trace arguments. */
export function isVerificationBoxWrite(ref, value) {
  return Boolean(
    typeof ref === "string" &&
    typeof value === "string" &&
    value.length === 1 &&
    contexts.getStore()?.boxWrites.has(JSON.stringify([ref, value])),
  );
}
function redactRememberedSecrets(text, state) {
  if (!state || typeof text !== "string" || !text) return text;
  // Single-box digits are masked as the joined code; replacing a lone digit in
  // timestamps or IDs would destroy the ledger facts.
  const secrets = [...state.secrets, currentBoxCode(state)]
    .filter((secret) => secret.length > 1)
    .sort((a, b) => b.length - a.length);
  for (const secret of secrets) {
    text = text.split(secret).join("[code omitted]");
    if (/^\d{3,}$/u.test(secret)) {
      const spacedPattern = new RegExp(
        `(?<![\\p{L}\\p{N}_-])${secret.split("").join("[\\p{Zs}\\t-]*")}(?![\\p{L}\\p{N}_-])`,
        "gu",
      );
      text = text.replace(spacedPattern, "[code omitted]");
    }
  }
  return text;
}
export function redactVerificationText(text) {
  return redactRememberedSecrets(text, contexts.getStore());
}
/** Vault metadata is available to the model but stays out of trace payloads. */
export function rememberTraceValue(value) {
  const values = activeStore()?.traceValues;
  if (!value || !values || values.has(value)) return;
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  values.set(
    value,
    new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "gu"),
  );
}
export function redactRememberedTraceValues(text) {
  const values = contexts.getStore()?.traceValues;
  if (!values?.size) return text;
  for (const pattern of values.values())
    text = text.replace(pattern, "[secret omitted]");
  return text;
}
/** Page captures can finish after their originating run's scope has closed. */
export function verificationTextRedactor() {
  return activeStore()?.redact;
}
export function mailboxTextRedactor() {
  return activeStore()?.mailboxRedactor;
}
export function redactVerificationData(value) {
  if (typeof value === "string") return redactVerificationText(value);
  if (Array.isArray(value)) return value.map(redactVerificationData);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        redactVerificationData(item),
      ]),
    );
  return value;
}

const MAILBOX_URL_MATCH = /\bhttps?:\/\/[^\s"'<>\\`]+/giu;
const EMAIL_ADDRESS_PATTERN =
  /\b[^\s@<>()[\],;:"']+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/u;
const EMAIL_ADDRESS_EXACT_PATTERN =
  /^[^\s@<>()[\],;:"']+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/u;
const RAW_SENDER_HEADER_PATTERN =
  /(^|[\r\n|;(]\s*)(from|sender|reply-to)\s*:\s*([^\r\n|;]+)/giu;
const RAW_SUBJECT_HEADER_PATTERN =
  /(^|[\r\n|;(]\s*)(subject)\s*:\s*([^\r\n]+)/giu;
const TRAILING_DATE_NOTE_PATTERN =
  /(\s*\((?:applied|sent|received|dated|on)\b[^)]*\))$/iu;

function emailDomainOf(address) {
  const at = address.lastIndexOf("@");
  return at >= 0 ? address.slice(at) : "[mailbox text omitted]";
}

function redactRawEmailHeaders(text) {
  // Only redact From:/Sender:/Reply-To: when the header carries an actual email
  // address, so non-mailbox prose like "From: employer portal. Waitlisted." stays intact.
  text = text.replace(
    RAW_SENDER_HEADER_PATTERN,
    (match, prefix, label, rawValue) => {
      const emails = rawValue.match(EMAIL_ADDRESS_GLOBAL_PATTERN) ?? [];
      if (emails.length === 0) return match;
      const lastEmail = emails[emails.length - 1];
      const lastEnd = rawValue.lastIndexOf(lastEmail) + lastEmail.length;
      const afterEmail = rawValue.slice(lastEnd);
      const trailingBoundary = /^\s*>\s*/u.exec(afterEmail)?.[0] ?? "";
      const rest = afterEmail.slice(trailingBoundary.length);
      const domains = [...new Set(emails.map(emailDomainOf))].join(", ");
      return `${prefix}${label}: ${domains}${rest}`;
    },
  );
  // Redact Subject: across the entire line (including semicolons), preserving
  // any trailing parenthetical date note like "(applied November 28, 2026)".
  return text.replace(
    RAW_SUBJECT_HEADER_PATTERN,
    (match, prefix, label, rawValue) => {
      const trailingWhitespace = rawValue.match(/\s*$/u)?.[0] ?? "";
      let value = rawValue.slice(0, rawValue.length - trailingWhitespace.length);
      let suffix = "";
      const dateNote = TRAILING_DATE_NOTE_PATTERN.exec(value);
      if (dateNote?.[1]) {
        suffix = dateNote[1];
        value = value.slice(0, value.length - dateNote[1].length);
      } else if (value.endsWith(")")) {
        let depth = 0;
        for (const ch of value) {
          if (ch === "(") depth++;
          else if (ch === ")") depth--;
        }
        if (depth < 0) {
          value = value.slice(0, -1);
          suffix = ")";
        }
      }
      if (!value.trim()) return match;
      return `${prefix}${label}: [mailbox text omitted]${suffix}${trailingWhitespace}`;
    },
  );
}

function redactObservedMailboxEvidence(text, observedMailboxTexts) {
  const chunks = new Set();
  for (const chunk of contexts.getStore()?.mailboxTexts ?? []) {
    if (chunk) chunks.add(chunk);
  }
  if (Array.isArray(observedMailboxTexts)) {
    for (const chunk of observedMailboxTexts) {
      if (typeof chunk === "string" && chunk.trim()) chunks.add(chunk.trim());
    }
  }
  if (chunks.size === 0) return text;
  const headerValues = new Set();
  const subjectValues = new Set();
  const excerpts = new Set();
  for (const chunk of chunks) {
    for (const value of extractMailboxHeaderValues(chunk)) {
      headerValues.add(value);
    }
    for (const subject of extractMailboxSubjectValues(chunk)) {
      subjectValues.add(subject);
    }
    for (const excerpt of extractMailboxExcerpts(chunk)) {
      excerpts.add(excerpt);
    }
  }
  const normalizedWhole = normalizeWhitespace(text).toLowerCase();
  if (normalizedWhole && headerValues.has(normalizedWhole)) {
    return EMAIL_ADDRESS_EXACT_PATTERN.test(normalizedWhole)
      ? emailDomainOf(normalizedWhole)
      : "[mailbox text omitted]";
  }
  for (const subject of [...subjectValues].sort((a, b) => b.length - a.length)) {
    text = text.replace(
      compileQuotedMailboxSubjectPattern(subject),
      "$1[mailbox text omitted]$2",
    );
  }
  for (const excerpt of [...excerpts].sort((a, b) => b.length - a.length)) {
    const replacement = EMAIL_ADDRESS_EXACT_PATTERN.test(excerpt)
      ? emailDomainOf(excerpt)
      : "[mailbox text omitted]";
    text = text.replace(compileMailboxExcerptPattern(excerpt), replacement);
  }
  return text;
}

/**
 * Redact remembered secrets, mailbox URLs, explicit raw email headers, and
 * verbatim observed mailbox excerpts in place while preserving the model's
 * disposition and clean non-mailbox employer evidence.
 */
export function sanitizeDurableMailboxEvidence(text, options) {
  if (typeof text !== "string" || !text) return text;
  let result = text.replace(MAILBOX_URL_MATCH, (rawUrl) => {
    const trailing = rawUrl.match(/[.,;:!?)]+$/u)?.[0] ?? "";
    const url = trailing ? rawUrl.slice(0, -trailing.length) : rawUrl;
    return isVerificationMailboxUrl(url)
      ? `[mailbox address omitted]${trailing}`
      : rawUrl;
  });
  result = redactRememberedTraceValues(redactVerificationText(result));
  result = redactRawEmailHeaders(result);
  return redactObservedMailboxEvidence(result, options?.observedMailboxTexts);
}
