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
    traceValues: new Map(),
    boxes: "",
    boxValues: new Map(),
    boxWrites: new Set(),
    held: [],
  };
  state.redact = (text) => redactRememberedSecrets(text, state);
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
  state.mailboxTexts.length = 0;
  const codeSeen = state.secrets.size > 0;
  for (const write of state.held.splice(0)) {
    try {
      write(codeSeen);
    } catch {
      /* Evidence never changes execution. */
    }
  }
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
export function rememberPrivateMailboxText(text) {
  const state = activeStore();
  if (!state || typeof text !== "string") return;
  const trimmed = text.trim();
  if (!trimmed) return;
  state.privateHistory = true;
  if (state.mailboxTexts.includes(trimmed)) return;
  if (state.mailboxTexts.length >= 64) state.mailboxTexts.shift();
  state.mailboxTexts.push(trimmed);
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
  if (trimmed.length < 4) return false;
  if (state.mailboxTexts.length > 0) {
    const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const tokenPattern = new RegExp(
      `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`,
      "u",
    );
    return state.mailboxTexts.some((chunk) => {
      const searchable = stripMailboxHeaderDates(chunk);
      return trimmed.length >= 10
        ? searchable.includes(trimmed)
        : tokenPattern.test(searchable);
    });
  }
  return /^(?=.*\d)[A-Za-z0-9-]{4,12}$/u.test(trimmed);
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
  if (!state || !value) return;
  state.private = true;
  state.secrets.add(value);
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
  if (!state) return text;
  // Single-box digits are masked as the joined code; replacing a lone digit in
  // timestamps or IDs would destroy the ledger facts.
  const secrets = [...state.secrets, currentBoxCode(state)]
    .filter((secret) => secret.length > 1)
    .sort((a, b) => b.length - a.length);
  for (const secret of secrets)
    text = text.split(secret).join("[code omitted]");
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
