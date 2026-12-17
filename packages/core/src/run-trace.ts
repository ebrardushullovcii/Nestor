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
export {
  isOpaqueUrlSecretValue,
  sanitizeRecordedUrl,
  sanitizeReopenUrl,
  stripUrlCredentials,
} from "./url-sanitization";
import {
  auxiliaryVerificationTraceIsOmitted,
  holdVerificationTrace,
  isVerificationMailboxUrl,
  rememberVerificationSecret,
  verificationHistoryIsPrivate,
  verificationIsPrivate,
  wasObservedInPrivateMailbox,
} from "./verification-privacy.mjs";

const verificationOmitted = "[verification history omitted]";
const SAFE_LABEL_PATTERN = /^[a-z0-9][a-z0-9_.:/-]*$/iu;
const SAFE_ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/u;
const SAFE_EFFORT_PATTERN = /^(?:none|minimal|low|medium|high|xhigh|max)$/u;
const SAFE_SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const OPENCODE_BILLING_SOURCES = new Set([
  "go",
  "zen",
  "credits",
  "free",
  "byok",
  "subscription",
  "paid",
]);
const SAFE_TRACE_STATUSES = new Set([
  "ok",
  "done",
  "completed",
  "failed",
  "refused",
  "error",
  "finished",
  "stopped",
  "waiting",
  "confirmed",
  "submitted",
  "not_submitted",
  "uncertain",
  "outcome_uncertain",
  "matched",
  "not_found",
  "unavailable",
  "filled",
  "not_filled",
  "handed_off",
  "paused",
  "prepared",
  "awaiting_your_review",
  "ready_to_send",
  "skipped",
  "closed",
  "declined",
  "stuck",
  "interrupted",
]);
const traceEventLabels = new Set([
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
  "sendCallId",
  "by",
  "kind",
  "abortReason",
  "abortOrigin",
  "idleReason",
  "failureKind",
  "phase",
  "tabId",
  "action",
]);
const traceTimestamps = new Set(["at", "ts", "startedAt", "finishedAt"]);
const traceEventNumbers = new Set([
  "pid",
  "seq",
  "attempt",
  "durationMs",
  "captureMs",
  "httpStatus",
  "retryAfterMs",
  "headersReceivedAtMs",
  "firstByteAtMs",
  "lastByteAtMs",
  "firstModelDeltaAtMs",
  "lastModelDeltaAtMs",
  "maxInterDeltaMs",
  "socketIdleMs",
  "modelProgressIdleMs",
  "heartbeatCount",
  "pauseCount",
  "confirmedCount",
  "failedCount",
  "uncertainCount",
  "waitingCount",
  "uploadResetCount",
  "requestCount",
  "httpErrorCount",
  "transportFailureCount",
]);
const traceUsageNumbers = new Set([
  "calls",
  "inputTokens",
  "cachedInputTokens",
  "outputTokens",
  "reasoningTokens",
  "totalTokens",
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
  "cost",
]);
const traceUsageRequestLabels = new Set([
  "requestId",
  "model",
  "provider",
  "purpose",
  "outcome",
  "failureKind",
]);
const traceUsageRequestNumbers = new Set(["attempt", "httpStatus"]);
const traceUsageRequestTimestamps = new Set(["startedAt", "finishedAt"]);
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
  "pauses",
  "notes",
  "detail",
  "reason",
]);

function isSafeLabel(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === "string" &&
      SAFE_LABEL_PATTERN.test(value) &&
      !value.includes("://"))
  );
}

function isSafeTimestamp(value: unknown): value is string {
  return typeof value === "string" && SAFE_ISO_TIMESTAMP_PATTERN.test(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isFiniteNonNegativeNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function isSafeEffort(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === "string" && SAFE_EFFORT_PATTERN.test(value))
  );
}

function isSafeOrigin(value: unknown): value is string | null {
  if (value === null) return true;
  if (typeof value !== "string") return false;
  const parsed = URL.parse(value);
  return Boolean(
    parsed &&
    ["http:", "https:"].includes(parsed.protocol) &&
    parsed.origin === value &&
    !isVerificationMailboxUrl(value),
  );
}

function projectEffortObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { effort } = value as Record<string, unknown>;
  return isSafeEffort(effort) ? { effort } : {};
}

function projectRunConfiguration(
  value: unknown,
): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const projected: Record<string, unknown> = {};
  if (isSafeLabel(source.network)) projected.network = source.network;
  if (isSafeLabel(source.ai)) projected.ai = source.ai;
  return projected;
}

function projectEstimatedUsage(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const projected: Record<string, unknown> = {};
  for (const key of ["calls", "inputTokens", "outputTokens"] as const) {
    if (isFiniteNonNegativeNumber(source[key])) projected[key] = source[key];
  }
  return Object.keys(projected).length > 0 ? projected : null;
}

function projectOpenCodeBilling(
  value: unknown,
): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const projected: Record<string, unknown> = {};
  if (
    typeof source.billing_source === "string" &&
    OPENCODE_BILLING_SOURCES.has(source.billing_source)
  ) {
    projected.billing_source = source.billing_source;
  }
  if (isFiniteNonNegativeNumber(source.list_cost)) {
    projected.list_cost = source.list_cost;
  }
  if (isFiniteNonNegativeNumber(source.allowance)) {
    projected.allowance = source.allowance;
  }
  return Object.keys(projected).length > 0 ? projected : null;
}

/** Project validated numeric accounting fields strictly at exact known paths. */
function projectUsage(
  value: unknown,
  options: { allowRequestMetadata: boolean },
): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const projected: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(source)) {
    if (traceUsageNumbers.has(key) && isFiniteNonNegativeNumber(item)) {
      projected[key] = item;
    } else if (
      options.allowRequestMetadata &&
      ((traceUsageRequestLabels.has(key) && isSafeLabel(item)) ||
        (traceUsageRequestNumbers.has(key) && isFiniteNumber(item)) ||
        (traceUsageRequestTimestamps.has(key) && isSafeTimestamp(item)))
    ) {
      projected[key] = item;
    }
  }
  for (const detailKey of [
    "prompt_tokens_details",
    "input_tokens_details",
  ] as const) {
    const details = traceRecord(source[detailKey]);
    if (isFiniteNonNegativeNumber(details.cached_tokens)) {
      projected[detailKey] = { cached_tokens: details.cached_tokens };
    }
  }
  for (const detailKey of [
    "completion_tokens_details",
    "output_tokens_details",
  ] as const) {
    const details = traceRecord(source[detailKey]);
    if (isFiniteNonNegativeNumber(details.reasoning_tokens)) {
      projected[detailKey] = { reasoning_tokens: details.reasoning_tokens };
    }
  }
  const estimated = projectEstimatedUsage(source.estimated);
  if (estimated) projected.estimated = estimated;
  const nestorEstimated = projectEstimatedUsage(source.nestor_estimated);
  if (nestorEstimated) projected.nestor_estimated = nestorEstimated;
  const opencode = projectOpenCodeBilling(source.opencode);
  if (opencode) projected.opencode = opencode;
  return Object.keys(projected).length > 0 ? projected : null;
}

function projectExchange(
  value: unknown,
  options: { allowUsage: boolean },
): Record<string, unknown> {
  const source = traceRecord(value);
  const sanitized: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(source)) {
    if (key === "model" && isSafeLabel(item)) {
      sanitized[key] = item;
    } else if (traceEfforts.has(key) && isSafeEffort(item)) {
      sanitized[key] = item;
    } else if (key === "reasoning" || key === "output_config") {
      const projected = projectEffortObject(item);
      if (projected) sanitized[key] = projected;
    } else if (key === "usage" && options.allowUsage) {
      const projected = projectUsage(item, { allowRequestMetadata: false });
      if (projected) sanitized.usage = projected;
    } else if (tracePayloads.has(key)) {
      sanitized[key] = item === null ? null : verificationOmitted;
    }
  }
  sanitized.payload = verificationOmitted;
  return sanitized;
}

/** Keep only trace metadata at exact known paths. Never traverse payloads recursively. */
function redactVerificationTrace(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  const isRawProviderResponse = record.event === "provider_response_raw";
  for (const [key, value] of Object.entries(record)) {
    if (
      (traceEventLabels.has(key) && isSafeLabel(value)) ||
      (key === "status" &&
        typeof value === "string" &&
        SAFE_TRACE_STATUSES.has(value)) ||
      (key === "origin" && isSafeOrigin(value)) ||
      (key === "sendCallIdHash" &&
        typeof value === "string" &&
        SAFE_SHA256_PATTERN.test(value)) ||
      (key === "sendControlPresent" &&
        (typeof value === "boolean" || value === null)) ||
      (traceTimestamps.has(key) && isSafeTimestamp(value)) ||
      ((traceEventNumbers.has(key) || key === "ts") && isFiniteNumber(value)) ||
      (traceEfforts.has(key) && isSafeEffort(value))
    ) {
      sanitized[key] = value;
    } else if (key === "request") {
      sanitized.request = projectExchange(value, { allowUsage: false });
    } else if (key === "response") {
      sanitized.response = projectExchange(value, {
        allowUsage: !isRawProviderResponse,
      });
    } else if (key === "effort" && value && typeof value === "object") {
      const projected = projectEffortObject(value);
      if (projected) sanitized.effort = projected;
    } else if (key === "reasoning" || key === "output_config") {
      const projected = projectEffortObject(value);
      if (projected) sanitized[key] = projected;
    } else if (key === "runConfiguration") {
      const projected = projectRunConfiguration(value);
      if (projected) sanitized.runConfiguration = projected;
    } else if (key === "usage" && !isRawProviderResponse) {
      const projected = projectUsage(value, { allowRequestMetadata: true });
      if (projected) sanitized.usage = projected;
    } else if (key === "shot") {
      sanitized.shot = null;
    } else if (tracePayloads.has(key)) {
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
  createResponseTextCompactor,
  MAX_LIVE_RESPONSE_TEXT_CHARS,
  MAX_REPLAY_RESPONSE_TEXT_CHARS,
  type HtmlElementLike,
  type HtmlParserAdapter,
  type HtmlTextLike,
} from "./response-text";
export {
  setAuxiliaryVerificationTraceOmitted,
  isVerificationMailboxUrl,
  setVerificationPagePrivate,
  verificationTextRedactor,
  mailboxTextRedactor,
  type MailboxTextRedactor,
  withVerificationPrivacy,
  holdVerificationTrace,
  markVerificationPrivate,
  verificationHistoryIsPrivate,
  rememberPrivateMailboxText,
  snapshotObservedMailboxTexts,
  redactObservedMailboxText,
  wasObservedInPrivateMailbox,
  hasRememberedVerificationSecrets,
  verificationIsPrivate,
  rememberVerificationSecret,
  rememberTraceValue,
  redactVerificationText,
  redactVerificationData,
  sanitizeDurableMailboxEvidence,
  type DurableMailboxEvidenceOptions,
} from "./verification-privacy.mjs";

type ApplyLifecycleEvent =
  | {
      event: "vault_lookup";
      url: string | null;
      status: "matched" | "not_found" | "unavailable" | "error";
    }
  | {
      event: "vault_fill";
      url: string | null;
      status: "filled" | "not_filled" | "error";
    }
  | {
      event: "verification_code_lookup";
      provider: "gmail" | "outlook" | "webmail";
      status: "matched" | "not_found" | "error";
      durationMs: number;
    }
  | {
      event: "verification_wait";
      url: string | null;
      sendCallId: string;
      outcome: "waiting" | "handed_off";
    }
  | {
      event: "verification_resolved";
      url: string | null;
      sendCallId: string;
      outcome: "confirmed" | "failed";
    }
  | {
      event: "apply_send_press";
      url: string | null;
      sendCallId: string;
      outcome: "submitted" | "not_submitted" | "outcome_uncertain";
      httpStatus: number | null;
      requestCount: number;
      httpErrorCount: number;
      transportFailureCount: number;
      sendControlPresent: boolean | null;
      uploadResetCount: number;
    }
  | {
      event: "apply_send_outcome";
      url: string | null;
      sendCallId: string;
      outcome: "confirmed" | "failed" | "uncertain" | "waiting";
      confirmedCount: number;
      failedCount: number;
      uncertainCount: number;
      waitingCount: number;
      uploadResetCount: number;
    };

/** Write only lifecycle metadata, including while mailbox payload tracing is private. */
export function traceApplyLifecycle(detail: ApplyLifecycleEvent): void {
  const dir = process.env.NESTOR_RUN_TRACE_DIR;
  if (!dir) return;
  const runId = scope.getStore()?.runId;
  const record = {
    event: detail.event,
    at: new Date().toISOString(),
    pid: process.pid,
    seq: ++sequence,
    ...(typeof runId === "string" ? { runId } : {}),
  };
  if (detail.event === "verification_code_lookup") {
    writeTraceRecord(dir, {
      ...record,
      provider: detail.provider,
      status: detail.status,
      durationMs: detail.durationMs,
    });
    return;
  }
  const url = URL.parse(detail.url ?? "");
  const origin =
    url && ["http:", "https:"].includes(url.protocol) ? url.origin : null;
  if (detail.event === "vault_lookup" || detail.event === "vault_fill") {
    writeTraceRecord(dir, { ...record, origin, status: detail.status });
    return;
  }
  const sendCallIdHash = createHash("sha256")
    .update(detail.sendCallId)
    .digest("hex");
  if (detail.event === "apply_send_press") {
    writeTraceRecord(dir, {
      ...record,
      origin: origin && !isVerificationMailboxUrl(origin) ? origin : null,
      sendCallIdHash,
      outcome: detail.outcome,
      httpStatus:
        typeof detail.httpStatus === "number" &&
        Number.isInteger(detail.httpStatus) &&
        detail.httpStatus >= 100 &&
        detail.httpStatus <= 599
          ? detail.httpStatus
          : null,
      requestCount: Math.max(0, Math.trunc(detail.requestCount)),
      httpErrorCount: Math.max(0, Math.trunc(detail.httpErrorCount)),
      transportFailureCount: Math.max(
        0,
        Math.trunc(detail.transportFailureCount),
      ),
      sendControlPresent: detail.sendControlPresent,
      uploadResetCount: Math.max(0, Math.trunc(detail.uploadResetCount)),
    });
    return;
  }
  if (detail.event === "apply_send_outcome") {
    writeTraceRecord(dir, {
      ...record,
      origin: origin && !isVerificationMailboxUrl(origin) ? origin : null,
      sendCallIdHash,
      outcome: detail.outcome,
      confirmedCount: Math.max(0, Math.trunc(detail.confirmedCount)),
      failedCount: Math.max(0, Math.trunc(detail.failedCount)),
      uncertainCount: Math.max(0, Math.trunc(detail.uncertainCount)),
      waitingCount: Math.max(0, Math.trunc(detail.waitingCount)),
      uploadResetCount: Math.max(0, Math.trunc(detail.uploadResetCount)),
    });
    return;
  }
  writeTraceRecord(dir, {
    ...record,
    origin,
    // Tool and provider call IDs can carry arbitrary text. Keep a stable correlation key.
    sendCallIdHash,
    outcome: detail.outcome,
  });
}

const MAILBOX_URL_PATTERN = /\bhttps?:\/\/[^\s"'<>\\`]+/giu;

function containsMailboxUrl(value: unknown, seen = new WeakSet()): boolean {
  if (typeof value === "string") {
    const urls = value.match(MAILBOX_URL_PATTERN);
    return Boolean(urls?.some(isVerificationMailboxUrl));
  }
  if (Array.isArray(value))
    return value.some((item) => containsMailboxUrl(item, seen));
  if (!value || typeof value !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  return Object.values(value).some((entry) => containsMailboxUrl(entry, seen));
}

function registerTypedMailboxCodes(detail: Record<string, unknown>): void {
  const toolName =
    typeof detail.name === "string"
      ? detail.name
      : typeof detail.tool === "string"
        ? detail.tool
        : "";
  if (
    toolName !== "type" &&
    toolName !== "type_keys" &&
    toolName !== "fill_fields" &&
    toolName !== "press_key"
  ) {
    return;
  }
  const rawArgs = detail.arguments;
  const parsed =
    typeof rawArgs === "string"
      ? (() => {
          try {
            return JSON.parse(rawArgs) as unknown;
          } catch {
            return null;
          }
        })()
      : rawArgs;
  const scan = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) scan(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    const ref = typeof obj.ref === "string" ? obj.ref : undefined;
    for (const key of ["text", "key", "value"] as const) {
      const candidate = obj[key];
      if (
        typeof candidate === "string" &&
        wasObservedInPrivateMailbox(candidate)
      ) {
        rememberVerificationSecret(candidate, ref);
      }
    }
    if (Array.isArray(obj.fields)) scan(obj.fields);
    if (Array.isArray(obj.actions)) scan(obj.actions);
  };
  scan(parsed);
}

/** Observation only: failures and observer return values never affect execution. */
export function traceEvent(
  event: string,
  detail: Record<string, unknown>,
): void {
  const dir = process.env.NESTOR_RUN_TRACE_DIR;
  if (!dir) return;
  const isModelExchange =
    event.startsWith("provider_") || event.startsWith("model_turn");
  const isToolExchange =
    event === "tool_call" || event === "tool_call_started";
  const isModelOrToolExchange = isModelExchange || isToolExchange;
  if (auxiliaryVerificationTraceIsOmitted() && !isModelOrToolExchange) return;
  try {
    if (isToolExchange && verificationHistoryIsPrivate()) {
      registerTypedMailboxCodes(detail);
    }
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
    const isMailboxLookupTool =
      isToolExchange &&
      (record.name === "record_verification_code_lookup" ||
        record.tool === "record_verification_code_lookup");
    const isPreMailboxOpenTabStart =
      event === "tool_call_started" &&
      record.name === "open_tab" &&
      !auxiliaryVerificationTraceIsOmitted();
    const shouldRedactEnvelope =
      (auxiliaryVerificationTraceIsOmitted() && isModelOrToolExchange) ||
      (verificationHistoryIsPrivate() && isModelExchange) ||
      (isToolExchange &&
        !isPreMailboxOpenTabStart &&
        (isMailboxLookupTool || containsMailboxUrl(record)));
    if (shouldRedactEnvelope) {
      writeTraceRecord(dir, redactVerificationTrace(record));
      return;
    }
    // Hold active verification-step facts until typed OTP codes are registered.
    if (verificationIsPrivate()) {
      const copy = cloneRecord(record);
      if (
        holdVerificationTrace((codeSeen) => {
          writeTraceRecord(dir, codeSeen ? withoutMailboxImages(copy) : copy);
        })
      )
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
  const store = scope.getStore();
  const runId = store?.runId;
  const applicationKey = store?.applicationKey;
  writeTraceRecord(dir, {
    event: "private_tool_progress",
    name,
    phase,
    tabId,
    ...(typeof runId === "string" ? { runId } : {}),
    ...(typeof applicationKey === "string" &&
    /^[a-z0-9][a-z0-9_.:/-]*$/iu.test(applicationKey) &&
    !applicationKey.includes("://")
      ? { applicationKey }
      : {}),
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
