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
  isOmittedMailboxToolCallId,
  isVerificationMailboxUrl,
  redactVerificationText,
  rememberOmittedMailboxToolCallId,
  verificationHistoryIsPrivate,
  verificationIsPrivate,
} from "./verification-privacy.mjs";

const verificationOmitted = "[verification history omitted]";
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
  "abortOrigin",
  "idleReason",
  "failureKind",
  "phase",
  "tabId",
  "action",
  "network",
  "ai",
]);
const traceMetadataLabels = new Set(["billing_source"]);
const traceTimestamps = new Set(["at", "ts", "startedAt", "finishedAt"]);
const traceNumbers = new Set([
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
const traceMetadataNumbers = new Set([
  "cost",
  "list_cost",
  "allowance",
  "input",
  "output",
  "reasoning",
  "cache_read",
  "cache_write_5m",
  "cache_write_1h",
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
  "opencode",
  "tokens",
  "estimated",
  "nestor_estimated",
  "prompt_tokens_details",
  "completion_tokens_details",
  "input_tokens_details",
  "output_tokens_details",
]);
const traceUrlPattern = /\bhttps?:\/\/[^\s"'<>\\`]+/giu;
const mailboxOrCodePayloadPattern =
  /\b(?:inbox\s*\(\d+\)|webmail|unread\s+(?:email|mail|message)s?|private\s+mailbox)\b|(?:security|verification|authentication|confirm(?:ation)?|one[- ]time|email(?:ed)?)\s*[_-]?\s*code|\botp\b/iu;

function toolValueHasMailboxOrCodeContent(value: unknown): boolean {
  if (typeof value === "string") {
    if (redactVerificationText(value) !== value) return true;
    for (const url of value.match(traceUrlPattern) ?? []) {
      if (isVerificationMailboxUrl(url)) return true;
    }
    if (mailboxOrCodePayloadPattern.test(value)) return true;
    if (/^\s*[[{]/u.test(value)) {
      try {
        return toolValueHasMailboxOrCodeContent(JSON.parse(value));
      } catch {
        return false;
      }
    }
    return false;
  }
  if (Array.isArray(value)) return value.some(toolValueHasMailboxOrCodeContent);
  if (!value || typeof value !== "object") return false;
  return Object.values(value).some(toolValueHasMailboxOrCodeContent);
}

function shouldRedactPostMailboxToolEvent(
  record: Record<string, unknown>,
): boolean {
  const name =
    typeof record.name === "string"
      ? record.name
      : typeof record.tool === "string"
        ? record.tool
        : "";
  if (name === "record_verification_code_lookup") return true;
  const callId =
    typeof record.id === "string"
      ? record.id
      : typeof record.toolCallId === "string"
        ? record.toolCallId
        : null;
  if (
    callId &&
    name !== "close_tab" &&
    name !== "switch_tab" &&
    isOmittedMailboxToolCallId(callId)
  ) {
    return true;
  }
  return (
    toolValueHasMailboxOrCodeContent(record.arguments) ||
    toolValueHasMailboxOrCodeContent(record.result) ||
    toolValueHasMailboxOrCodeContent(record.error) ||
    toolValueHasMailboxOrCodeContent(record.url)
  );
}

/** Keep only trace metadata at known paths. Never traverse a payload as metadata. */
function redactVerificationTrace(
  record: Record<string, unknown>,
  level: "event" | "exchange" | "metadata" = "event",
): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (
      ((traceLabels.has(key) ||
        (level === "metadata" && traceMetadataLabels.has(key))) &&
        (value === null ||
          (typeof value === "string" &&
            /^[a-z0-9][a-z0-9_.:/-]*$/iu.test(value) &&
            !value.includes("://")))) ||
      (traceTimestamps.has(key) &&
        typeof value === "string" &&
        /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/u.test(value)) ||
      ((traceNumbers.has(key) ||
        key === "ts" ||
        (level === "metadata" && traceMetadataNumbers.has(key))) &&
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
    } else if (
      traceMetadataObjects.has(key) &&
      value &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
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
  rememberTraceValue,
  redactVerificationText,
  redactVerificationData,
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
  } else {
    writeTraceRecord(dir, {
      ...record,
      origin,
      // Tool and provider call IDs can carry arbitrary text. Keep a stable correlation key.
      sendCallIdHash: createHash("sha256")
        .update(detail.sendCallId)
        .digest("hex"),
      outcome: detail.outcome,
    });
  }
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
  const isToolExchange = event === "tool_call" || event === "tool_call_started";
  const isModelOrToolExchange = isModelExchange || isToolExchange;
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
    const toolCallId =
      isToolExchange && typeof record.id === "string"
        ? record.id
        : isToolExchange && typeof record.toolCallId === "string"
          ? record.toolCallId
          : null;
    const toolName =
      typeof record.name === "string"
        ? record.name
        : typeof record.tool === "string"
          ? record.tool
          : "";
    const recordOmittedToolCall = () => {
      if (
        isToolExchange &&
        toolCallId &&
        toolName !== "close_tab" &&
        toolName !== "switch_tab"
      ) {
        rememberOmittedMailboxToolCallId(toolCallId);
      }
    };
    const activeVerificationStep =
      auxiliaryVerificationTraceIsOmitted() ||
      (verificationIsPrivate() && verificationHistoryIsPrivate());
    if (activeVerificationStep && isModelOrToolExchange) {
      recordOmittedToolCall();
      writeTraceRecord(dir, redactVerificationTrace(record));
      return;
    }
    if (verificationHistoryIsPrivate() && isModelOrToolExchange) {
      if (isModelExchange || shouldRedactPostMailboxToolEvent(record)) {
        recordOmittedToolCall();
        writeTraceRecord(dir, redactVerificationTrace(record));
        return;
      }
    }
    // Hold verification-step facts until the codes used are known.
    if (verificationIsPrivate()) {
      const copy = cloneRecord(record);
      if (
        holdVerificationTrace((codeSeen) => {
          const safe =
            verificationHistoryIsPrivate() &&
            (isModelExchange ||
              (isToolExchange && shouldRedactPostMailboxToolEvent(copy)))
              ? redactVerificationTrace(copy)
              : codeSeen
                ? withoutMailboxImages(copy)
                : copy;
          writeTraceRecord(dir, safe);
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
