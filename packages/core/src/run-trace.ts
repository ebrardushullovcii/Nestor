// Main-process only. Deliberately not exported by the renderer-safe core entry.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { setSelfLimitObserver } from "./self-limit";

const scope = new AsyncLocalStorage<Record<string, unknown>>();
let sequence = 0;
export const runTraceEnabled = (): boolean =>
  Boolean(process.env.NESTOR_RUN_TRACE_DIR);

import { traceSafe } from "./trace-redaction.mjs";
export { traceSafe };
import {
  auxiliaryVerificationTraceIsOmitted,
  holdVerificationTrace,
  isVerificationMailboxUrl,
  redactVerificationText,
  verificationHistoryIsPrivate,
  verificationIsPrivate,
  verificationTextRedactor,
} from "./verification-privacy.mjs";

const verificationOmitted = "[verification history omitted]";
const TRACE_URL_RE = /\bhttps?:\/\/[^\s"'<>\\`]+/giu;
const VERIFICATION_CONTROL_RE =
  /password|one[-_. ]?time|(?:verification|authentication|auth|security|email(?:ed)?)[-_.\s]+code|security[-_.]?input|\d+[ -]character code|mfa|otp|passcode/iu;

interface MailboxHistoryTracker {
  callIds: Set<string>;
  messageHashes: Set<string>;
}
const mailboxTrackers = new WeakMap<
  (text: string) => string,
  MailboxHistoryTracker
>();

function getMailboxTracker(): MailboxHistoryTracker | null {
  const key = verificationTextRedactor();
  if (!key) return null;
  let tracker = mailboxTrackers.get(key);
  if (!tracker) {
    tracker = { callIds: new Set(), messageHashes: new Set() };
    mailboxTrackers.set(key, tracker);
  }
  return tracker;
}

function hashSnippet(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function isMailboxText(text: string): boolean {
  // An employer page observation can list an inactive mailbox tab in its
  // "Task tabs:" header; traceSafe still scrubs that URL, while the active
  // employer page itself stays readable.
  const withoutTabList = text.replace(/^Task tabs:[^\n]*$/gmu, "");
  if (/\bPage:\s*\[mailbox address omitted\]/iu.test(withoutTabList))
    return true;
  const urls = withoutTabList.match(TRACE_URL_RE) ?? [];
  return urls.some((url) => isVerificationMailboxUrl(url));
}

function containsMailboxUrl(value: unknown): boolean {
  if (typeof value === "string") return isMailboxText(value);
  if (Array.isArray(value)) return value.some(containsMailboxUrl);
  if (!value || typeof value !== "object" || value instanceof Error)
    return false;
  return Object.values(value).some(containsMailboxUrl);
}

function collectMailboxExchangeRefs(
  value: unknown,
  tracker: MailboxHistoryTracker,
): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectMailboxExchangeRefs(item, tracker);
    return;
  }
  const obj = value as Record<string, unknown>;
  for (const key of ["toolCallId", "callId", "call_id", "tool_use_id"]) {
    if (typeof obj[key] === "string" && obj[key]) tracker.callIds.add(obj[key]);
  }
  if (
    (obj.type === "tool_use" || obj.type === "function") &&
    typeof obj.id === "string" &&
    obj.id
  ) {
    tracker.callIds.add(obj.id);
  }
  for (const listKey of ["tool_calls", "toolCalls"]) {
    const calls = obj[listKey];
    if (Array.isArray(calls)) {
      for (const call of calls) {
        if (
          call &&
          typeof call === "object" &&
          typeof (call as Record<string, unknown>).id === "string"
        ) {
          const id = (call as Record<string, unknown>).id as string;
          if (id) tracker.callIds.add(id);
        }
      }
    }
  }
  for (const textKey of ["content", "text", "result"]) {
    if (typeof obj[textKey] === "string") {
      const trimmed = obj[textKey].trim();
      if (trimmed.length >= 8) tracker.messageHashes.add(hashSnippet(trimmed));
    }
  }
  for (const child of Object.values(obj)) {
    if (child && typeof child === "object")
      collectMailboxExchangeRefs(child, tracker);
  }
}

function recordOmittedMailboxExchange(
  record: Record<string, unknown>,
  tracker: MailboxHistoryTracker | null,
): void {
  if (!tracker) return;
  if (
    (record.event === "tool_call" || record.event === "tool_call_started") &&
    typeof record.id === "string" &&
    record.id
  ) {
    tracker.callIds.add(record.id);
  }
  collectMailboxExchangeRefs(record, tracker);
}

function scrubVerificationValue(value: unknown, stripImages: boolean): unknown {
  if (typeof value === "string") {
    if (stripImages && /^data:image\//u.test(value))
      return "[image omitted: code used]";
    if (/^\s*[[{]/u.test(value)) {
      try {
        const parsed: unknown = JSON.parse(value);
        const cleaned = scrubVerificationValue(parsed, stripImages);
        return JSON.stringify(parsed) === JSON.stringify(cleaned)
          ? redactVerificationText(value)
          : JSON.stringify(cleaned);
      } catch {
        /* prose */
      }
    }
    return redactVerificationText(value);
  }
  if (Array.isArray(value))
    return value.map((item) => scrubVerificationValue(item, stripImages));
  if (!value || typeof value !== "object" || value instanceof Error)
    return value;
  const record = value as Record<string, unknown>;
  const controlText = [
    record.name,
    record.label,
    record.field,
    record.fieldName,
    record.control,
    record.controlName,
    record.controlLabel,
    record.ref,
    record.id,
    record.placeholder,
    record.autocomplete,
    record.credentialRole,
    record.fieldKey,
    record.groupLabel,
    record.hint,
    record.type,
    record.kind,
  ]
    .filter((entry): entry is string => typeof entry === "string")
    .join(" ");
  const isVerificationControl = VERIFICATION_CONTROL_RE.test(controlText);
  return Object.fromEntries(
    Object.entries(record).map(([key, item]) => [
      key,
      isVerificationControl &&
      /^(?:value|nativeValue|text|answer|key|keys|input)$/iu.test(key) &&
      item !== null &&
      item !== undefined &&
      item !== ""
        ? "[code omitted]"
        : scrubVerificationValue(item, stripImages),
    ]),
  );
}

function messageReferencesOmittedMailbox(
  item: unknown,
  tracker: MailboxHistoryTracker | null,
): boolean {
  if (typeof item === "string") {
    if (isMailboxText(item)) return true;
    const trimmed = item.trim();
    return (
      trimmed.length >= 8 &&
      (tracker?.messageHashes.has(hashSnippet(trimmed)) ?? false)
    );
  }
  if (!item || typeof item !== "object") return false;
  if (Array.isArray(item))
    return item.some((entry) =>
      messageReferencesOmittedMailbox(entry, tracker),
    );
  const obj = item as Record<string, unknown>;
  for (const key of ["tool_call_id", "tool_use_id", "call_id", "id"]) {
    const idValue = obj[key];
    if (typeof idValue === "string" && tracker?.callIds.has(idValue))
      return true;
  }
  if (obj.mailboxPage === true) return true;
  if (
    typeof obj.content === "string" &&
    (isMailboxText(obj.content) ||
      (obj.content.trim().length >= 8 &&
        (tracker?.messageHashes.has(hashSnippet(obj.content.trim())) ?? false)))
  )
    return true;
  if (
    typeof obj.text === "string" &&
    (isMailboxText(obj.text) ||
      (obj.text.trim().length >= 8 &&
        (tracker?.messageHashes.has(hashSnippet(obj.text.trim())) ?? false)))
  )
    return true;
  if (containsMailboxUrl(obj)) return true;
  for (const nestedKey of ["tool_calls", "toolCalls", "content"]) {
    const nested = obj[nestedKey];
    if (
      Array.isArray(nested) &&
      nested.some((entry) => messageReferencesOmittedMailbox(entry, tracker))
    )
      return true;
  }
  return false;
}

function scrubPostMailboxRequest(
  request: unknown,
  tracker: MailboxHistoryTracker | null,
  stripImages: boolean,
): unknown {
  if (typeof request === "string") {
    return { payload: verificationOmitted };
  }
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    return scrubVerificationValue(request, stripImages);
  }
  const obj = request as Record<string, unknown>;
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (key === "prompt" && typeof value === "string") {
      cleaned[key] = verificationOmitted;
    } else if (
      (key === "messages" || key === "input") &&
      Array.isArray(value)
    ) {
      cleaned[key] = value.map((entry) => {
        if (!messageReferencesOmittedMailbox(entry, tracker)) {
          return scrubVerificationValue(entry, stripImages);
        }
        if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          const entryObj = entry as Record<string, unknown>;
          return {
            ...(typeof entryObj.role === "string"
              ? { role: entryObj.role }
              : {}),
            ...(typeof entryObj.type === "string"
              ? { type: entryObj.type }
              : {}),
            content: verificationOmitted,
          };
        }
        return verificationOmitted;
      });
    } else {
      cleaned[key] = scrubVerificationValue(value, stripImages);
    }
  }
  return cleaned;
}

function scrubPostVerificationEvent(
  record: Record<string, unknown>,
  isModelOrToolExchange: boolean,
  tracker: MailboxHistoryTracker | null,
  codeSeen: boolean,
): Record<string, unknown> {
  if (record.mailboxPage === true) {
    return codeSeen || verificationHistoryIsPrivate()
      ? withoutMailboxImages(record)
      : record;
  }
  const historyPrivate = verificationHistoryIsPrivate();
  const stripImages = codeSeen || historyPrivate;
  if (!isModelOrToolExchange) {
    return scrubVerificationValue(
      codeSeen ? withoutMailboxImages(record) : record,
      stripImages,
    ) as Record<string, unknown>;
  }
  const eventCallId =
    typeof record.toolCallId === "string"
      ? record.toolCallId
      : (record.event === "tool_call" ||
            record.event === "tool_call_started") &&
          typeof record.id === "string"
        ? record.id
        : null;
  if (eventCallId && tracker?.callIds.has(eventCallId)) {
    return redactVerificationTrace(record);
  }
  if (!historyPrivate) {
    return scrubVerificationValue(
      codeSeen ? withoutMailboxImages(record) : record,
      codeSeen,
    ) as Record<string, unknown>;
  }
  if (
    record.event === "provider_request" ||
    record.event === "model_turn_started" ||
    record.event === "model_turn"
  ) {
    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(record)) {
      if (key === "request") {
        cleaned[key] = scrubPostMailboxRequest(value, tracker, stripImages);
      } else if (
        (key === "url" || key === "endpoint") &&
        typeof value === "string" &&
        isVerificationMailboxUrl(value)
      ) {
        cleaned[key] = verificationOmitted;
      } else if (key === "response" && containsMailboxUrl(value)) {
        cleaned[key] = {
          ...redactVerificationTrace(traceRecord(value), "exchange"),
          payload: verificationOmitted,
        };
      } else {
        cleaned[key] = scrubVerificationValue(value, stripImages);
      }
    }
    return cleaned;
  }
  if (containsMailboxUrl(record)) {
    return redactVerificationTrace(record);
  }
  return scrubVerificationValue(record, stripImages) as Record<string, unknown>;
}
const traceLabels = new Set([
  "event",
  "id",
  "runId",
  "applicationKey",
  "modelTurnId",
  "toolCallId",
  "requestId",
  "model",
  "provider",
  "apiMode",
  "purpose",
  "tool",
  "name",
  "outcome",
  "abortReason",
  "failureKind",
  "phase",
  "tabId",
  "action",
  "network",
  "ai",
]);
const traceTimestamps = new Set(["at", "ts", "startedAt", "finishedAt"]);
const traceNumbers = new Set([
  "pid",
  "seq",
  "attempt",
  "durationMs",
  "captureMs",
  "httpStatus",
  "retryAfterMs",
  "calls",
  "inputTokens",
  "outputTokens",
  "totalTokens",
  "cachedInputTokens",
  "reasoningTokens",
  "providerTotalTokens",
  "cacheWriteInputTokens",
  "prompt_tokens",
  "completion_tokens",
  "input_tokens",
  "output_tokens",
  "total_tokens",
  "cached_tokens",
  "reasoning_tokens",
  "prompt_cache_hit_tokens",
  "prompt_cache_miss_tokens",
  "cache_creation_input_tokens",
  "cache_read_input_tokens",
]);
const traceEfforts = new Set(["effort", "reasoningEffort", "reasoning_effort"]);
const tracePayloads = new Set([
  "arguments",
  "result",
  "error",
  "prompt",
  "messages",
  "tools",
  "input",
  "output",
  "content",
  "url",
  "endpoint",
  "title",
  "body",
  "text",
  "visibleText",
  "screenshot",
  "images",
]);
const traceMetadataObjects = new Set([
  "reasoning",
  "output_config",
  "runConfiguration",
  "usage",
  "estimated",
  "nestor_estimated",
  "prompt_tokens_details",
  "completion_tokens_details",
  "input_tokens_details",
  "output_tokens_details",
]);

/** Keep only trace metadata at known paths. Never traverse a payload as metadata. */
function redactVerificationTrace(
  record: Record<string, unknown>,
  level: "event" | "exchange" | "metadata" = "event",
): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (
      (traceLabels.has(key) &&
        (value === null ||
          (typeof value === "string" &&
            /^[a-z0-9][a-z0-9_.:/-]*$/iu.test(value) &&
            !value.includes("://")))) ||
      (traceTimestamps.has(key) &&
        typeof value === "string" &&
        /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/u.test(value)) ||
      ((traceNumbers.has(key) || key === "ts") &&
        typeof value === "number" &&
        Number.isFinite(value)) ||
      (traceEfforts.has(key) &&
        (value === null ||
          (typeof value === "string" &&
            /^(?:none|minimal|low|medium|high|xhigh|max)$/u.test(value))))
    ) {
      sanitized[key] = value;
    } else if (level === "event" && (key === "request" || key === "response")) {
      sanitized[key] = {
        ...redactVerificationTrace(traceRecord(value), "exchange"),
        payload: verificationOmitted,
      };
    } else if (
      level === "event" &&
      key === "effort" &&
      typeof value === "object"
    ) {
      const { effort } = traceRecord(value);
      sanitized[key] = redactVerificationTrace({ effort }, "metadata");
    } else if (level === "event" && key === "shot") {
      sanitized.shot = null;
    } else if (traceMetadataObjects.has(key)) {
      sanitized[key] = redactVerificationTrace(traceRecord(value), "metadata");
    } else if (level !== "metadata" && tracePayloads.has(key)) {
      sanitized[key] = value === null ? null : verificationOmitted;
    }
  }
  return sanitized;
}

function traceRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
export {
  setAuxiliaryVerificationTraceOmitted,
  isVerificationMailboxUrl,
  setVerificationPagePrivate,
  verificationTextRedactor,
  withVerificationPrivacy,
  holdVerificationTrace,
  markVerificationPrivate,
  verificationIsPrivate,
  rememberVerificationSecret,
  redactVerificationText,
  redactVerificationData,
} from "./verification-privacy.mjs";

/** Observation only: failures and observer return values never affect execution. */
export function traceEvent(
  event: string,
  detail: Record<string, unknown>,
): void {
  const dir = process.env.NESTOR_RUN_TRACE_DIR;
  if (!dir) return;
  const isModelOrToolExchange =
    event.startsWith("provider_") ||
    event.startsWith("model_turn") ||
    event === "tool_call" ||
    event === "tool_call_started";
  if (auxiliaryVerificationTraceIsOmitted() && !isModelOrToolExchange) return;
  try {
    const record: Record<string, unknown> = {
      ...(process.env.NESTOR_VERIFY_NET || process.env.NESTOR_VERIFY_AI
        ? {
            runConfiguration: {
              network: process.env.NESTOR_VERIFY_NET,
              ai: process.env.NESTOR_VERIFY_AI,
            },
          }
        : {}),
      ...scope.getStore(),
      ...detail,
      event,
      at: new Date().toISOString(),
      pid: process.pid,
      seq: ++sequence,
    };
    const tracker = getMailboxTracker();
    if (
      event === "tool_call_started" &&
      (record.name === "open_tab" || record.name === "navigate") &&
      containsMailboxUrl(record.arguments)
    ) {
      recordOmittedMailboxExchange(record, tracker);
    }
    if (auxiliaryVerificationTraceIsOmitted() && isModelOrToolExchange) {
      recordOmittedMailboxExchange(record, tracker);
      writeTraceRecord(dir, redactVerificationTrace(record));
      return;
    }
    // Hold verification-step facts until the codes used are known.
    if (verificationIsPrivate()) {
      const copy = cloneRecord(record);
      if (
        holdVerificationTrace((codeSeen) => {
          const safe = scrubPostVerificationEvent(
            copy,
            isModelOrToolExchange,
            tracker,
            codeSeen,
          );
          writeTraceRecord(dir, safe);
        })
      )
        return;
    }
    if (verificationHistoryIsPrivate() && isModelOrToolExchange) {
      writeTraceRecord(
        dir,
        scrubPostVerificationEvent(record, true, tracker, true),
      );
      return;
    }
    writeTraceRecord(dir, record);
  } catch (error) {
    console.warn(
      "[run-trace] Could not persist an event; evidence is incomplete.",
      safeTraceError(error),
    );
  }
}

/** Write only known tool metadata, bypassing the private run's payload trace. */
export function tracePrivateToolProgress(
  name: string,
  phase: "start" | "finish",
  tabId: string | null,
): void {
  const dir = process.env.NESTOR_RUN_TRACE_DIR;
  if (!dir) return;
  const runId = scope.getStore()?.runId;
  writeTraceRecord(dir, {
    event: "private_tool_progress",
    name,
    phase,
    tabId,
    ...(typeof runId === "string" ? { runId } : {}),
    at: new Date().toISOString(),
    pid: process.pid,
    seq: ++sequence,
  });
}

function safeTraceError(error: unknown): string {
  try {
    const code =
      error &&
      typeof error === "object" &&
      "code" in error &&
      typeof error.code === "string"
        ? String(traceSafe(error.code))
        : null;
    const rawMessage =
      error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : String(error);
    const message = String(traceSafe(rawMessage));
    return code ? `${code}: ${message}` : message;
  } catch {
    return "unknown error";
  }
}

function cloneRecord(record: Record<string, unknown>): Record<string, unknown> {
  try {
    return structuredClone(record);
  } catch {
    return JSON.parse(JSON.stringify(record)) as Record<string, unknown>;
  }
}

function writeTraceRecord(dir: string, record: Record<string, unknown>): void {
  const { mailboxPage, ...rest } = record;
  void mailboxPage;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    appendFileSync(
      path.join(dir, `events-${process.pid}.jsonl`),
      JSON.stringify(traceSafe(rest)) + "\n",
      { mode: 0o600 },
    );
  } catch (error) {
    console.warn(
      "[run-trace] Could not persist an event; evidence is incomplete.",
      safeTraceError(error),
    );
  }
}

/**
 * Pixels cannot be masked by value. When a run used an emailed code, images
 * from its mailbox window and the mailbox page's own text are omitted.
 */
function withoutMailboxImages(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const visit = (value: unknown): unknown => {
    if (typeof value === "string")
      return /^data:image\//u.test(value)
        ? "[image omitted: code used]"
        : value;
    if (Array.isArray(value)) return value.map(visit);
    if (!value || typeof value !== "object" || value instanceof Error)
      return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, visit(item)]),
    );
  };
  const cleaned = visit(record) as Record<string, unknown>;
  return record.mailboxPage === true
    ? {
        ...cleaned,
        shot: null,
        visibleText: undefined,
        omitted: "verification privacy",
      }
    : cleaned;
}

export function withTraceScope<T>(
  detail: Record<string, unknown>,
  work: () => T,
): T {
  return runTraceEnabled()
    ? scope.run({ ...scope.getStore(), ...detail }, work)
    : work();
}

export function traceArtifact(
  folder: string,
  bytes: Uint8Array,
  suffix: string,
  options?: { mailboxPage?: boolean },
): string | null {
  const dir = process.env.NESTOR_RUN_TRACE_DIR;
  if (!dir || auxiliaryVerificationTraceIsOmitted()) return null;
  const relative = `${folder}/${Date.now()}-${process.pid}-${randomUUID()}.${suffix}`;
  const write = () => {
    try {
      mkdirSync(path.join(dir, folder), { recursive: true, mode: 0o700 });
      writeFileSync(path.join(dir, relative), bytes, { mode: 0o600 });
      return true;
    } catch (error) {
      console.warn(
        "[run-trace] Could not persist an artifact; evidence is incomplete.",
        safeTraceError(error),
      );
      return false;
    }
  };
  // A mailbox image is written when the run ends, unless it used a code.
  if (
    options?.mailboxPage &&
    holdVerificationTrace((codeSeen) => {
      if (!codeSeen) write();
    })
  )
    return relative;
  return write() ? relative : null;
}

export type OursKind =
  | "blocked"
  | "rewritten"
  | "capped"
  | "timed_out"
  | "asked_person";
export function traceOurs(by: string, kind: OursKind, reason: string): void {
  traceEvent("ours", { by, kind, reason });
}

setSelfLimitObserver((hit) =>
  traceOurs(
    hit.where,
    hit.kind === "timeout"
      ? "timed_out"
      : hit.kind === "input"
        ? "rewritten"
        : "capped",
    `${hit.limit} (${hit.kind}=${hit.value})`,
  ),
);
