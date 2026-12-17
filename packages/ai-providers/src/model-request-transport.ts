import { randomUUID } from "node:crypto";
import { runTraceEnabled, traceEvent, traceOurs } from "@nestor/core/run-trace";
import {
  DEFAULT_MODEL_IDLE_TIMEOUT_MS,
  isModelStreamProgress,
  type ModelIdleReason,
  ModelOutputLimitError,
  ModelTurnTimeoutError,
  type ModelTurnConnection,
  type ModelTurnStreamEvent,
} from "@nestor/agent-runtime";
/**
 * Resilient model request transport shared by every OpenAI-compatible call
 * Job Finder makes (text, tools, vision).
 *
 * The problem it solves: a generation can legitimately take minutes on a
 * reasoning model, while a dropped Wi-Fi link or a stalled gateway looks the
 * same to a plain `fetch` with one fixed deadline. Both used to end the same
 * way: "timed out", no retry, deterministic fallback.
 *
 * The approach:
 *
 * - Arriving bytes reset the socket idle clock. An operation can also set a
 *   separate progress idle interval for usable text, reasoning and tool deltas.
 *   A progressing stream can run indefinitely.
 * - Retries with capped exponential backoff and `Retry-After` support for
 *   the failures that are worth retrying: network errors, idle timeouts,
 *   incomplete streams, 408/409/425/429 and 5xx. Never after a request-shape
 *   rejection or a caller abort.
 * - The result is the same normalized Chat Completions payload the rest of
 *   the package already reads, so callers do not care whether the bytes came
 *   as one JSON body or as server-sent events. A gateway that ignores
 *   `stream: true` and answers with JSON still works.
 */

import {
  type ChatCompletionsPayload,
  type ModelApiMode,
  type ModelUsagePayload,
  type ResponsesPayload,
  normalizeModelPayload,
} from "./openai-compatible-transport";
import type { ModelRequestUsage } from "@nestor/contracts";
import { createModelRequestUsage } from "./model-request-usage";
import {
  isOpenCodeBaseUrl,
  OPENCODE_SESSION_HEADER,
} from "./model-request-identity";
import {
  describeMessagesError,
  streamMessagesAttempt,
} from "./anthropic-messages";
import {
  currentModelRequestYield,
  recordModelRequestEvent,
  recordModelRequestRejection,
  recordModelRequestProgress,
  finishModelRequestProgress,
} from "./model-request-events";
import {
  ACCOUNT_REFUSAL_CODE_PATTERN,
  cachedAiProviderRejection,
  describeAiAccessFailure,
  formatRetryAfterDuration,
  isAccountQuotaRefusal,
  isLongRetryAfterAccountPause,
  modelCredentialId,
  nextAiProviderRequestSeq,
  aiKeyOwnerOf,
  noteAiProviderAccessFailure,
  noteAiProviderRequestSucceeded,
  parseAdvisedRetryAfterMs,
  type AiKeyOwner,
} from "./ai-provider-access-state";
import {
  emitModelUsageEvent,
  recordModelRequestAttempt,
  recordModelRequestUsage,
} from "./model-usage-scope";

export { DEFAULT_MODEL_IDLE_TIMEOUT_MS };

/**
 * Model-progress idle for a streamed request that asks for reasoning
 * summaries (ADR 0079 mechanic 5). Summaries and answer deltas keep arriving
 * while the model works, so a stream with no model progress for 90s has
 * stalled even if SSE heartbeats keep the socket busy; the transport
 * reconnects it. The socket clock keeps its own interval, and a stream that
 * keeps progressing has no total time limit.
 */
export const REASONING_SUMMARY_MODEL_PROGRESS_IDLE_TIMEOUT_MS = 90_000;

/**
 * The model-progress idle interval for one request: an explicit progress
 * override first, then (for reasoning-summary streams) an explicit
 * connection-idle override, else 90s. Routes without reasoning summaries
 * keep the socket clock alone.
 */
export function resolveModelProgressIdleTimeoutMs(input: {
  reasoningSummary: boolean;
  idleTimeoutMs?: number | undefined;
  modelProgressIdleTimeoutMs?: number | undefined;
}): number | undefined {
  if (input.modelProgressIdleTimeoutMs !== undefined)
    return input.modelProgressIdleTimeoutMs;
  if (!input.reasoningSummary) return undefined;
  return (
    input.idleTimeoutMs ?? REASONING_SUMMARY_MODEL_PROGRESS_IDLE_TIMEOUT_MS
  );
}
export const DEFAULT_MODEL_RETRY_BASE_DELAY_MS = 1_000;
export const DEFAULT_MODEL_RETRY_MAX_DELAY_MS = 20_000;
/**
 * Sustained-outage backoff ceiling when a route fails continuously past the
 * short-outage window and no explicit `retryMaxDelayMs` was pinned. Keeps
 * probing without retry budgets or lost work (ADR 0079) while preventing
 * 20s-interval retry storms across multi-minute provider outages.
 */
export const DEFAULT_MODEL_RETRY_SUSTAINED_MAX_DELAY_MS = 120_000;
const SUSTAINED_RETRY_ESCALATION_ATTEMPT = 6;

const RETRYABLE_HTTP_STATUSES: ReadonlySet<number> = new Set([
  408, 409, 425, 429,
]);
const REQUEST_SHAPE_STATUSES: ReadonlySet<number> = new Set([
  400, 413, 415, 422,
]);
const ROUTE_OR_ACCOUNT_STATUSES: ReadonlySet<number> = new Set([
  401, 402, 403, 404,
]);

const NON_WHITESPACE_RE = /\S/;

const TRANSIENT_MESSAGE_PATTERN =
  /rate.?limit|overload|temporar|too many requests|try again|prefill_cap_refused|at capacity|econnreset|econnrefused|etimedout|enotfound|eai_again|epipe|socket hang up|network|fetch failed|terminated|premature|502|503|504/i;

export type ModelRequestRetryReason =
  | "network"
  | "idle_timeout"
  | "incomplete_stream"
  | "http_status"
  | "transient_message";

export type ModelRequestEvent =
  | { type: "attempt_started"; attempt: number }
  | { type: "waiting"; delayMs: number }
  | {
      type: "retry_scheduled";
      attempt: number;
      delayMs: number;
      reason: ModelRequestRetryReason;
      detail: string;
    };

/**
 * What a streamed answer looks like while it arrives, normalized across
 * Chat Completions and Responses. Text deltas belong to one attempt: a
 * retried attempt starts with `attempt_started` and its text replaces the
 * earlier partial text rather than extending it.
 */
export type ModelStreamEvent = ModelTurnStreamEvent;

export interface ModelRequestResilienceOptions {
  /** Longest gap without connection activity before an attempt is presumed dead. */
  idleTimeoutMs?: number | undefined;
  /** Send `stream: true` and read server-sent events. Default true. */
  streaming?: boolean | undefined;
  retryBaseDelayMs?: number | undefined;
  retryMaxDelayMs?: number | undefined;
}

export interface PerformModelRequestInput extends ModelRequestResilienceOptions {
  /** Longest gap in model output after successful SSE response headers. */
  modelProgressIdleTimeoutMs?: number | undefined;
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  apiMode: ModelApiMode;
  purpose?: string | undefined;
  onUsage?: ((usage: ModelRequestUsage) => void) | undefined;
  /** @deprecated Ignored per ADR 0079: working streams have no total timeout budget. */
  totalTimeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
  fetchImpl?: typeof fetch | undefined;
  onEvent?: ((event: ModelRequestEvent) => void) | undefined;
  /** Normalized deltas as a streamed answer arrives (see ModelStreamEvent). */
  onStreamEvent?: ((event: ModelStreamEvent) => void) | undefined;
  connection?: ModelTurnConnection | undefined;
}

export class ModelRequestHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | null;
  /** Structured provider error code/type/name when the response supplied one. */
  readonly errorCode: string | null;
  /** Whose key the refused call used; set by the transport. */
  keyOwner: AiKeyOwner;

  constructor(
    message: string,
    status: number,
    retryAfterMs: number | null,
    keyOwner: AiKeyOwner = "person",
    options?: ErrorOptions & { errorCode?: string | null },
  ) {
    super(message, options);
    this.name = "ModelRequestHttpError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.errorCode = options?.errorCode ?? null;
    this.keyOwner = keyOwner;
  }
}

function canRejectModelRequest(status: number): boolean {
  return (
    status >= 400 &&
    status < 500 &&
    !ROUTE_OR_ACCOUNT_STATUSES.has(status) &&
    !RETRYABLE_HTTP_STATUSES.has(status)
  );
}

function describesInvalidRequest(detail: string): boolean {
  const words = detail.trim().replace(/[_-]+/gu, " ");
  if (
    /^(?:invalid (?:argument|parameter)|(?:request )?validation error)(?::|$)/iu.test(
      words,
    )
  )
    return true;
  return /\b(?:invalid|malformed|bad)\s+(?:request|payload|json|(?:input\s+|tool\s+)?schema)\b|\b(?:request(?:\s+body)?|payload|json|schema)\s+(?:(?:is|was)\s+)?(?:invalid|malformed|failed\s+validation|validation\s+failed)\b/iu.test(
    words,
  );
}

/** A request-shape rejection, with transient, route and account handling taking precedence. */
export function isRejectedModelRequest(
  error: Pick<ModelRequestHttpError, "status" | "message">,
): boolean {
  return (
    canRejectModelRequest(error.status) &&
    (REQUEST_SHAPE_STATUSES.has(error.status) ||
      describesInvalidRequest(error.message))
  );
}

export class ModelRequestTimeoutError extends Error {
  readonly kind: "idle" | "total";

  constructor(
    kind: "idle" | "total",
    waitedMs: number,
    idleReason: ModelIdleReason = "socket_silence",
  ) {
    // The "timed out after Ns" shape is what provenance and studio copy key
    // on to say "the AI took too long" instead of "the AI failed".
    super(
      kind === "idle"
        ? `Model request timed out after ${Math.floor(waitedMs / 1000)}s ${idleReason === "no_model_progress" ? "without model progress" : "of silence from the AI service"}`
        : `Model request timed out after ${Math.floor(waitedMs / 1000)}s`,
    );
    this.name = "AbortError";
    this.kind = kind;
  }
}

export class ModelRequestYieldedError extends Error {
  readonly retryAt: number;
  readonly rateLimited: boolean;
  readonly nextAttempt: number;

  constructor(retryAt = 0, rateLimited = false, nextAttempt = 0) {
    super("Background model request yielded to higher-priority work.");
    this.name = "ModelRequestYieldedError";
    this.retryAt = retryAt;
    this.rateLimited = rateLimited;
    this.nextAttempt = nextAttempt;
  }
}

export function getModelRequestYield(
  error: unknown,
): { retryAt: number; rateLimited: boolean; nextAttempt: number } | null {
  const queue: unknown[] = [error];
  const visited = new Set<unknown>();
  while (queue.length) {
    const current = queue.shift();
    if (!current || visited.has(current)) continue;
    visited.add(current);
    if (current instanceof ModelRequestYieldedError) {
      return {
        retryAt: current.retryAt,
        rateLimited: current.rateLimited,
        nextAttempt: current.nextAttempt,
      };
    }
    if (current instanceof AggregateError) {
      queue.push(...(current.errors as readonly unknown[]));
    }
    if (current instanceof Error && current.cause) {
      queue.push(current.cause);
    }
  }
  return null;
}

class ModelStreamIncompleteError extends Error {
  constructor(detail: string) {
    super(`The AI service closed the stream before finishing: ${detail}`);
    this.name = "ModelStreamIncompleteError";
  }
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

function createAbortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

/**
 * An error the service reported inside a 200 answer or its stream. An empty
 * balance there is the account's refusal, as a 402 would be: OpenAI's
 * Responses stream answers 200, then `insufficient_quota` (R14, live).
 */
function reportedError(message: string): Error {
  return isAccountQuotaRefusal(message)
    ? new ModelRequestHttpError(message, 402, null)
    : new Error(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readStructuredErrorCode(
  source: Record<string, unknown> | null,
): string | null {
  if (!source) return null;
  for (const field of [source.code, source.type, source.name]) {
    if (typeof field === "string" && field.trim()) return field.trim();
  }
  return null;
}

function readErrorCode(payload: unknown): string | null {
  if (!isRecord(payload)) return null;
  const nested = isRecord(payload.error) ? payload.error : null;
  return readStructuredErrorCode(nested) ?? readStructuredErrorCode(payload);
}

function formatStructuredErrorMessage(
  source: Record<string, unknown>,
  rawMessage: string,
): string {
  for (const field of [source.code, source.type, source.name]) {
    if (typeof field !== "string") continue;
    const code = field.trim();
    if (!code || !ACCOUNT_REFUSAL_CODE_PATTERN.test(code)) continue;
    if (
      code.toLowerCase() === "insufficient_quota" ||
      !rawMessage.toLowerCase().includes(code.toLowerCase())
    ) {
      return `[${code}] ${rawMessage}`;
    }
    break;
  }
  return rawMessage;
}

function readErrorMessage(payload: unknown): string | null {
  if (!isRecord(payload)) {
    return null;
  }
  const error = payload.error;
  if (typeof error === "string" && error.trim()) {
    return formatStructuredErrorMessage(payload, error.trim());
  }
  if (isRecord(error) && typeof error.message === "string" && error.message) {
    return formatStructuredErrorMessage(error, error.message);
  }
  if (typeof payload.message === "string" && payload.message.trim()) {
    return formatStructuredErrorMessage(payload, payload.message.trim());
  }
  const data = isRecord(payload.data) ? payload.data : null;
  if (data && typeof data.message === "string" && data.message.trim()) {
    return formatStructuredErrorMessage(payload, data.message.trim());
  }
  return null;
}

/** Read a diagnostic from provider error bodies beyond the usual error.message. */
function readRequestRejectionDetail(
  status: number,
  payload: unknown,
  rawBody: string,
  contentType: string | null,
  message: string | null,
): string | null {
  if (
    !canRejectModelRequest(status) ||
    (message && describesInvalidRequest(message))
  )
    return null;
  const body = isRecord(payload) ? payload : null;
  const error = isRecord(body?.error) ? body.error : body;
  const hasRequestShapeStatus = REQUEST_SHAPE_STATUSES.has(status);
  const detail = [
    error?.message,
    error?.detail,
    error?.title,
    error?.code,
    error?.type,
    payload,
    !contentType || contentType.toLowerCase().startsWith("text/plain")
      ? rawBody.trim()
      : null,
  ].find(
    (value): value is string =>
      typeof value === "string" &&
      Boolean(value.trim()) &&
      ((hasRequestShapeStatus && !message) || describesInvalidRequest(value)),
  );
  return detail ? (message ? `${detail}: ${message}` : detail) : null;
}

function rejectIncompleteOutput(payload: unknown, apiMode: ModelApiMode): void {
  if (!isRecord(payload)) return;
  if (apiMode === "responses" && payload.status === "incomplete") {
    const details = isRecord(payload.incomplete_details)
      ? payload.incomplete_details
      : null;
    const reason =
      typeof details?.reason === "string"
        ? details.reason
        : "unspecified reason";
    if (reason === "max_output_tokens") throw new ModelOutputLimitError(reason);
    throw new Error(
      `The AI service returned an incomplete response: ${reason}`,
    );
  }
  const choice: unknown = Array.isArray(payload.choices)
    ? payload.choices[0]
    : null;
  if (
    apiMode === "chat_completions" &&
    isRecord(choice) &&
    (choice.finish_reason === "length" ||
      choice.finish_reason === "content_filter")
  ) {
    if (choice.finish_reason === "length")
      throw new ModelOutputLimitError("length");
    throw new Error(
      `The AI service returned an incomplete response: ${choice.finish_reason}`,
    );
  }
}

export function parseRetryAfterMs(value: string | null): number | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.max(0, Math.round(Number.parseFloat(trimmed) * 1000));
  }
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) {
    return null;
  }
  return Math.max(0, at - Date.now());
}

function isNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  if (
    error.name === "FetchError" ||
    (error.name === "TypeError" &&
      /fetch|network|load failed|terminated/i.test(error.message))
  ) {
    return true;
  }
  const cause = (error as { cause?: unknown }).cause;
  if (isRecord(cause) && typeof cause.code === "string") {
    return /^E[A-Z]+$/.test(cause.code) || cause.code === "UND_ERR_SOCKET";
  }
  return false;
}

export function computeRetryDelayMs(input: {
  attempt: number;
  baseDelayMs: number;
  maxDelayMs: number;
  sustainedMaxDelayMs?: number | undefined;
  retryAfterMs?: number | null | undefined;
  random?: () => number;
}): number {
  const random = input.random ?? Math.random;
  const effectiveMaxDelayMs =
    input.sustainedMaxDelayMs !== undefined &&
    input.attempt >= SUSTAINED_RETRY_ESCALATION_ATTEMPT
      ? Math.max(input.maxDelayMs, input.sustainedMaxDelayMs)
      : input.maxDelayMs;
  const exponential = Math.min(
    effectiveMaxDelayMs,
    input.baseDelayMs === 0 ? 0 : input.baseDelayMs * 2 ** input.attempt,
  );
  const jitter = Math.floor(random() * Math.min(250, input.baseDelayMs));
  const backoff = Math.min(effectiveMaxDelayMs, exponential + jitter);
  if (input.retryAfterMs != null && Number.isFinite(input.retryAfterMs)) {
    const advised = Math.max(0, input.retryAfterMs);
    // Honor Retry-After verbatim on the first retry; once repeated retries
    // still fail, treat Retry-After as a floor so small values (e.g. 0s..5s)
    // cannot override exponential backoff and drive a retry storm.
    return input.attempt === 0 ? advised : Math.max(advised, backoff);
  }
  return backoff;
}

/** Some gateways give their delay only in the error body. */
function advisedDelayMs(message: string): number | null {
  return parseAdvisedRetryAfterMs(message);
}

async function sleepWithAbort(
  delayMs: number,
  signal: AbortSignal | undefined,
  slotWaiters?: Set<() => void>,
  onWake?: (wake: () => void) => () => void,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    let settled = false;
    let unsubWake: (() => void) | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      slotWaiters?.delete(wake);
      unsubWake?.();
      unsubWake = undefined;
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(createAbortError());
    };
    const wake = () => {
      if (settled) return;
      settled = true;
      cleanup();
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const timer = setTimeout(wake, delayMs);
    slotWaiters?.add(wake);
    signal?.addEventListener("abort", onAbort, { once: true });
    const unsubscribe = onWake?.(wake);
    if (settled) unsubscribe?.();
    else unsubWake = unsubscribe;
  });
}

type ToolCallAccumulator = { id: string; name: string; arguments: string };

/**
 * Folds one Chat Completions stream chunk into the running message. Tool
 * calls stream as fragments keyed by `index`; arguments arrive in pieces.
 */
interface ChatStreamState {
  content: string;
  reasoningContent: string;
  toolCalls: Map<number, ToolCallAccumulator>;
  finished: boolean;
  finishReason: string | null;
  usage: Record<string, unknown> | null;
}

function foldChatCompletionsChunk(
  chunk: unknown,
  state: ChatStreamState,
  emit?: (event: ModelStreamEvent) => void,
): void {
  if (!isRecord(chunk)) {
    return;
  }
  // With `stream_options.include_usage` the usage arrives on a final chunk
  // whose choices are empty.
  if (isRecord(chunk.usage)) {
    state.usage = chunk.usage;
  }
  const choices: unknown[] = Array.isArray(chunk.choices)
    ? (chunk.choices as unknown[])
    : [];
  const choice = choices[0];
  if (!isRecord(choice)) {
    return;
  }
  const delta = isRecord(choice.delta) ? choice.delta : null;
  if (delta) {
    if (typeof delta.content === "string") {
      state.content += delta.content;
      if (delta.content) emit?.({ type: "text_delta", text: delta.content });
    }
    // DeepSeek thinking mode streams its reasoning separately. It is private
    // continuation for later tool turns, never shown to the person. Other
    // OpenAI-compatible gateways may stream reasoning under `reasoning` or
    // `reasoning_text`.
    if (typeof delta.reasoning_content === "string") {
      state.reasoningContent += delta.reasoning_content;
      if (delta.reasoning_content) {
        emit?.({ type: "reasoning_delta", text: delta.reasoning_content });
      }
    } else if (typeof delta.reasoning === "string" && delta.reasoning) {
      emit?.({ type: "reasoning_delta", text: delta.reasoning });
    } else if (
      typeof delta.reasoning_text === "string" &&
      delta.reasoning_text
    ) {
      emit?.({ type: "reasoning_delta", text: delta.reasoning_text });
    }
    const toolCalls: unknown[] = Array.isArray(delta.tool_calls)
      ? (delta.tool_calls as unknown[])
      : [];
    toolCalls.forEach((fragment, position) => {
      if (!isRecord(fragment)) {
        return;
      }
      const index =
        typeof fragment.index === "number" ? fragment.index : position;
      const entry = state.toolCalls.get(index) ?? {
        id: "",
        name: "",
        arguments: "",
      };
      if (typeof fragment.id === "string" && fragment.id) {
        entry.id = fragment.id;
      }
      const fn = isRecord(fragment.function) ? fragment.function : null;
      if (fn) {
        if (typeof fn.name === "string" && fn.name) {
          if (!entry.name.trim() && fn.name.trim()) {
            emit?.({ type: "tool_call_started", index, name: fn.name });
          }
          entry.name = fn.name;
        }
        if (typeof fn.arguments === "string") {
          entry.arguments += fn.arguments;
          if (NON_WHITESPACE_RE.test(fn.arguments))
            emit?.({ type: "tool_call_delta", index });
        }
      }
      state.toolCalls.set(index, entry);
    });
  }
  // Some gateways send the whole message on the final chunk instead of deltas.
  const message = isRecord(choice.message) ? choice.message : null;
  if (message && !delta) {
    if (typeof message.content === "string") {
      state.content += message.content;
    }
    if (typeof message.reasoning_content === "string") {
      state.reasoningContent += message.reasoning_content;
    }
    const toolCalls: unknown[] = Array.isArray(message.tool_calls)
      ? (message.tool_calls as unknown[])
      : [];
    toolCalls.forEach((call, position) => {
      if (!isRecord(call)) {
        return;
      }
      const fn = isRecord(call.function) ? call.function : null;
      state.toolCalls.set(position, {
        id: typeof call.id === "string" ? call.id : "",
        name: fn && typeof fn.name === "string" ? fn.name : "",
        arguments: fn && typeof fn.arguments === "string" ? fn.arguments : "",
      });
    });
  }
  if (typeof choice.finish_reason === "string" && choice.finish_reason) {
    state.finished = true;
    state.finishReason = choice.finish_reason;
  }
}

function buildChatPayloadFromStream(
  state: ChatStreamState,
): ChatCompletionsPayload {
  const toolCalls = [...state.toolCalls.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([, call]) => ({
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: call.arguments },
    }))
    .filter((call) => call.id && call.function.name);
  return {
    choices: [
      {
        message: {
          ...(state.content ? { content: state.content } : {}),
          ...(state.reasoningContent
            ? { reasoning_content: state.reasoningContent }
            : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        ...(state.finishReason ? { finish_reason: state.finishReason } : {}),
      },
    ],
    ...(state.usage ? { usage: state.usage as ModelUsagePayload } : {}),
  };
}

/**
 * Reads a server-sent-event body to completion and returns the normalized
 * payload. The transport sees raw bytes separately from model progress.
 */
async function readStreamedPayload(
  response: Response,
  apiMode: ModelApiMode,
  onBytes: (chunk: Uint8Array) => void,
  signal: AbortSignal,
  emit?: (event: ModelStreamEvent) => void,
  observeUsage?: (payload: unknown) => void,
  observeTracePayload?: (payload: unknown) => void,
): Promise<ChatCompletionsPayload> {
  const body = response.body;
  if (!body) {
    throw new ModelStreamIncompleteError("empty body");
  }
  const reader = body.getReader();
  const cancelOnAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", cancelOnAbort, { once: true });
  if (signal.aborted) cancelOnAbort();
  const decoder = new TextDecoder();
  let buffered = "";
  let dataLines: string[] = [];
  let sawDone = false;
  let reachedEof = false;
  const chat: ChatStreamState = {
    content: "",
    reasoningContent: "",
    toolCalls: new Map<number, ToolCallAccumulator>(),
    finished: false,
    finishReason: null,
    usage: null,
  };
  const responses: {
    completed: ResponsesPayload | null;
    text: string;
    toolCalls: Array<{ call_id: string; name: string; arguments: string }>;
  } = { completed: null, text: "", toolCalls: [] };

  const handleEvent = (data: string) => {
    if (data === "[DONE]") {
      sawDone = true;
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      // A complete data event was lost. Even a later [DONE] cannot make
      // the accumulated text or tool arguments safe to release.
      throw new ModelStreamIncompleteError("malformed JSON in stream event");
    }
    observeUsage?.(parsed);
    const errorMessage = readErrorMessage(parsed);
    if (errorMessage && isRecord(parsed) && parsed.type !== "response.failed") {
      throw reportedError(errorMessage);
    }
    if (apiMode === "chat_completions") {
      foldChatCompletionsChunk(parsed, chat, emit);
      return;
    }
    if (!isRecord(parsed)) {
      return;
    }
    const type = typeof parsed.type === "string" ? parsed.type : "";
    if (type === "error") {
      throw reportedError(
        (typeof parsed.message === "string" && parsed.message) ||
          "The AI service reported an error while streaming.",
      );
    }
    if (type === "response.failed") {
      const failure = isRecord(parsed.response) ? parsed.response : null;
      throw reportedError(
        (failure && readErrorMessage(failure)) ??
          "The AI service reported a failed response.",
      );
    }
    if (
      type === "response.completed" ||
      type === "response.done" ||
      type === "response.incomplete"
    ) {
      if (type === "response.incomplete") {
        rejectIncompleteOutput(
          {
            ...(isRecord(parsed.response) ? parsed.response : {}),
            status: "incomplete",
          },
          "responses",
        );
      }
      if (parsed.response !== undefined && !isRecord(parsed.response)) {
        throw new ModelStreamIncompleteError("malformed completed response");
      }
      rejectIncompleteOutput(parsed.response, "responses");
      if (isRecord(parsed.response)) {
        responses.completed = parsed.response as ResponsesPayload;
      }
      sawDone = true;
      return;
    }
    if (
      type === "response.output_text.delta" &&
      typeof parsed.delta === "string"
    ) {
      responses.text += parsed.delta;
      if (parsed.delta) emit?.({ type: "text_delta", text: parsed.delta });
      return;
    }
    if (
      type === "response.output_item.added" &&
      isRecord(parsed.item) &&
      parsed.item.type === "function_call" &&
      typeof parsed.item.name === "string"
    ) {
      emit?.({
        type: "tool_call_started",
        index:
          typeof parsed.output_index === "number" ? parsed.output_index : 0,
        name: parsed.item.name,
      });
      return;
    }
    if (
      type === "response.function_call_arguments.delta" &&
      typeof parsed.delta === "string" &&
      NON_WHITESPACE_RE.test(parsed.delta)
    ) {
      emit?.({
        type: "tool_call_delta",
        index:
          typeof parsed.output_index === "number" ? parsed.output_index : 0,
      });
      return;
    }
    if (
      type.startsWith("response.reasoning") &&
      type.endsWith(".delta") &&
      typeof parsed.delta === "string" &&
      parsed.delta
    ) {
      emit?.({ type: "reasoning_delta", text: parsed.delta });
      return;
    }
    if (type === "response.output_item.done" && isRecord(parsed.item)) {
      const item = parsed.item;
      if (
        item.type === "function_call" &&
        typeof item.call_id === "string" &&
        typeof item.name === "string" &&
        typeof item.arguments === "string"
      ) {
        responses.toolCalls.push({
          call_id: item.call_id,
          name: item.name,
          arguments: item.arguments,
        });
      }
    }
  };

  const flushEvent = () => {
    if (dataLines.length === 0) {
      return;
    }
    const data = dataLines.join("\n").trim();
    dataLines = [];
    if (data) {
      handleEvent(data);
    }
  };

  const consumeLine = (rawLine: string) => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "") {
      flushEvent();
      return;
    }
    if (line.startsWith(":")) {
      return; // keepalive / heartbeat comment
    }
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).replace(/^ /, ""));
    }
    // `event:` and `id:` lines carry nothing the parsers above need.
  };

  try {
    while (!sawDone) {
      const { value, done } = await reader.read();
      if (done) {
        reachedEof = true;
        break;
      }
      onBytes(value);
      buffered += decoder.decode(value, { stream: true });
      let lineStart = 0;
      let newlineIndex = buffered.indexOf("\n", lineStart);
      while (newlineIndex >= 0 && !sawDone) {
        consumeLine(buffered.slice(lineStart, newlineIndex));
        lineStart = newlineIndex + 1;
        newlineIndex = buffered.indexOf("\n", lineStart);
      }
      if (lineStart > 0) {
        buffered =
          lineStart >= buffered.length ? "" : buffered.slice(lineStart);
      }
    }
    if (sawDone && !reachedEof && !signal.aborted) {
      // If the server already delivered EOF right after [DONE] / completion,
      // consume it in one non-blocking microtask so undici returns the socket
      // to its HTTP keep-alive pool instead of aborting the TCP/TLS connection.
      const pending = Symbol("pending");
      const probe = reader.read();
      const settled = await Promise.race([probe, Promise.resolve(pending)]);
      if (settled !== pending && settled.done) {
        reachedEof = true;
      } else {
        void probe.catch(() => undefined);
      }
    }
    if (!sawDone) {
      buffered += decoder.decode();
      if (buffered) {
        consumeLine(buffered);
      }
      flushEvent();
    }
  } catch (error) {
    if (apiMode === "chat_completions")
      observeTracePayload?.(buildChatPayloadFromStream(chat));
    else
      observeTracePayload?.({
        output_text: responses.text,
        output: responses.toolCalls,
      });
    throw error;
  } finally {
    signal.removeEventListener("abort", cancelOnAbort);
    // A protocol completion marker ends the response, even when a gateway
    // keeps the connection open. Cancel that body (and bodies rejected by
    // the parser) without waiting for network EOF or cancellation to settle.
    if (!reachedEof) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }

  if (signal.aborted) {
    if (apiMode === "chat_completions")
      observeTracePayload?.(buildChatPayloadFromStream(chat));
    else
      observeTracePayload?.({
        output_text: responses.text,
        output: responses.toolCalls,
      });
    // A cancelled reader ends with `done`; never hand back a truncated
    // message as if it were the model's answer.
    throw createAbortError();
  }

  if (apiMode === "chat_completions") {
    if (!sawDone && !chat.finished) {
      // Partial text can be valid JSON too. Require completion before
      // releasing either text or tool calls (ADR 0020).
      throw new ModelStreamIncompleteError("no completion marker arrived");
    }
    const payload = buildChatPayloadFromStream(chat);
    // A truncated Chat answer may send usage after its finish_reason chunk.
    // Reject the answer only after the terminal usage has been collected.
    observeTracePayload?.(payload);
    rejectIncompleteOutput(payload, "chat_completions");
    return payload;
  }

  if (responses.completed) {
    return normalizeModelPayload(responses.completed, "responses");
  }
  if (sawDone && (responses.text || responses.toolCalls.length > 0)) {
    return normalizeModelPayload(
      {
        output_text: responses.text,
        output: responses.toolCalls.map((call) => ({
          type: "function_call",
          call_id: call.call_id,
          name: call.name,
          arguments: call.arguments,
        })),
      },
      "responses",
    );
  }
  throw new ModelStreamIncompleteError("no completed response arrived");
}

async function readTextWithActivity(
  response: Response,
  onBytes: (chunk: Uint8Array) => void,
  signal: AbortSignal,
): Promise<string> {
  const body = response.body;
  if (!body) {
    return "";
  }
  const reader = body.getReader();
  const cancelOnAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", cancelOnAbort, { once: true });
  if (signal.aborted) cancelOnAbort();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      onBytes(value);
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    signal.removeEventListener("abort", cancelOnAbort);
    reader.releaseLock();
  }
  if (signal.aborted) {
    throw createAbortError();
  }
  return text;
}

function classifyRetry(
  error: unknown,
): { reason: ModelRequestRetryReason; retryAfterMs: number | null } | null {
  if (
    error instanceof Error &&
    isAccountQuotaRefusal(
      error.message,
      error instanceof ModelRequestHttpError ? error.errorCode : null,
    )
  )
    return null;
  if (error instanceof ModelRequestTimeoutError) {
    return error.kind === "idle"
      ? { reason: "idle_timeout", retryAfterMs: null }
      : null;
  }
  if (error instanceof ModelRequestHttpError) {
    const retryAfterMs = error.retryAfterMs ?? advisedDelayMs(error.message);
    if (isLongRetryAfterAccountPause(error.status, retryAfterMs)) {
      return null;
    }
    return RETRYABLE_HTTP_STATUSES.has(error.status) || error.status >= 500
      ? {
          reason: "http_status",
          retryAfterMs,
        }
      : null;
  }
  if (error instanceof ModelStreamIncompleteError) {
    return { reason: "incomplete_stream", retryAfterMs: null };
  }
  if (isNetworkError(error)) {
    return { reason: "network", retryAfterMs: null };
  }
  if (
    error instanceof Error &&
    error.name !== "AbortError" &&
    TRANSIENT_MESSAGE_PATTERN.test(error.message)
  ) {
    return {
      reason: "transient_message",
      retryAfterMs: advisedDelayMs(error.message),
    };
  }
  return null;
}

const SAFE_DIAGNOSTIC_ERROR_CODE_RE = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/u;
const SECRET_LIKE_CODE_PREFIX_RE =
  /^(?:sk|rk|pk|ak|ghp|gho|glpat|xox[baprs])-|^(?:eyJ|bearer)/iu;

function sanitizeDiagnosticErrorCode(
  code: string | null | undefined,
): string | null {
  if (!code) return null;
  const trimmed = code.trim();
  if (
    !SAFE_DIAGNOSTIC_ERROR_CODE_RE.test(trimmed) ||
    SECRET_LIKE_CODE_PREFIX_RE.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function sanitizeDiagnosticSnippet(text: string, maxLength = 200): string {
  const scrubbed = text
    .replace(
      /\b(cookie|set-cookie)\s*([:=])\s*(?:"[^"]*"|'[^']*'|[^\r\n"')]+)/giu,
      "$1$2[redacted]",
    )
    .replace(
      /\b(authorization)\s*([:=])\s*(?:[A-Za-z0-9_-]+\s+)?(?:"[^"]*"|'[^']*'|[^\s,;'"]+)/giu,
      "$1$2[redacted]",
    )
    .replace(
      /\b(x-api-key|api[-_]?key|access[-_]?token|auth[-_]?token|secret|password|passwd|session[-_]?id)\s*([:=])\s*(?:"[^"]*"|'[^']*'|[^\s,;'"]+)/giu,
      "$1$2[redacted]",
    )
    .replace(/\b(?:Bearer|Basic)\s+\S+/giu, "Bearer [redacted]")
    .replace(
      /\b(?:sk|rk|pk|ak|ghp|gho|glpat|xox[baprs])-[A-Za-z0-9_-]{8,}\b/gu,
      "[redacted-key]",
    )
    .replace(
      /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/gu,
      "[redacted-jwt]",
    )
    .replace(/(https?:\/\/[^\s<>"'`?]+)\?[^\s<>"'`]+/giu, "$1?[redacted-query]")
    .replace(/\s+/gu, " ")
    .trim();
  return scrubbed.length > maxLength
    ? `${scrubbed.slice(0, maxLength - 1)}…`
    : scrubbed;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A rejected key, or an account out of funds, does not start working
 * mid-session. After a 401 or 402 the same endpoint and credentials are not
 * asked again for a while; every request
 * in that time fails at once with the same error. An expired key otherwise
 * met 140 requests from one small search (each listing read, fit batch and
 * full read failing in turn), and retried them on the next search.
 */
export const MODEL_AUTH_FAILURE_PAUSE_MS = 5 * 60_000;
interface ProviderRoute {
  retryAt: number;
  active: number;
  capacity: number;
  reportedLimit: number;
  generation: number;
  successes: number;
  consecutiveFailures: number;
  slotWaiters: Set<() => void>;
}

// One provider route's cooldown and working capacity are shared by apply,
// search, fit and documents, including OpenCode's alternate API paths.
const providerRoutes = new WeakMap<typeof fetch, Map<string, ProviderRoute>>();
function providerRoute(
  fetchImpl: typeof fetch,
  input: PerformModelRequestInput,
): ProviderRoute {
  let routes = providerRoutes.get(fetchImpl);
  if (!routes) {
    routes = new Map();
    providerRoutes.set(fetchImpl, routes);
  }
  const key = `${isOpenCodeBaseUrl(input.url) ? originOf(input.url) : input.url}\0${modelCredentialId(input.url, input.headers)}\0${typeof input.body.model === "string" ? input.body.model : ""}`;
  let route = routes.get(key);
  if (!route) {
    route = {
      retryAt: 0,
      active: 0,
      capacity: Infinity,
      reportedLimit: Infinity,
      generation: 0,
      successes: 0,
      consecutiveFailures: 0,
      slotWaiters: new Set(),
    };
    routes.set(key, route);
  }
  return route;
}

function noteRouteFailure(
  route: ProviderRoute,
  generation: number,
  rateLimitError?: ModelRequestHttpError,
): void {
  if (rateLimitError) {
    const advertised = Number(
      /concurrency limit for this model \(current limit:\s*(\d+)\)/iu.exec(
        rateLimitError.message,
      )?.[1],
    );
    if (Number.isSafeInteger(advertised) && advertised > 0) {
      route.reportedLimit = advertised;
      route.capacity = Math.min(route.capacity, advertised);
    }
  }
  // Several in-flight requests can report the same saturation or outage.
  // Back off once for that group, leaving peers queued behind a recovery probe.
  if (generation !== route.generation) return;
  route.capacity = Math.max(
    1,
    Math.floor(Math.min(route.capacity, route.active) / 2),
  );
  route.generation++;
  route.successes = 0;
  route.consecutiveFailures++;
}

function releaseProviderSlot(
  route: ProviderRoute,
  generation: number,
  succeeded: boolean,
): void {
  route.active--;
  if (succeeded) {
    route.consecutiveFailures = 0;
  }
  if (
    succeeded &&
    generation === route.generation &&
    route.capacity < route.reportedLimit
  ) {
    route.successes++;
    if (route.successes >= route.capacity) {
      route.capacity++;
      route.successes = 0;
    }
  }
  if (route.active < route.capacity)
    for (const wake of route.slotWaiters) wake();
}
function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

export { resetModelCredentialRejections } from "./ai-provider-access-state";

/**
 * Performs one logical model request with streaming liveness and retries.
 * Resolves with the normalized Chat Completions payload or rejects with a
 * `ModelRequestTimeoutError`, or an `AbortError` when the caller cancelled.
 */
export async function performModelRequest(
  input: PerformModelRequestInput,
): Promise<ChatCompletionsPayload> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const credentials = modelCredentialId(input.url, input.headers);
  const rejection = cachedAiProviderRejection(credentials, fetchImpl);
  const keyOwner = aiKeyOwnerOf(input.headers);
  if (rejection) {
    throw new ModelRequestHttpError(
      rejection.providerMessage,
      rejection.status,
      rejection.retryAfterMs,
      keyOwner,
      { errorCode: rejection.errorCode },
    );
  }
  const startedSeq = nextAiProviderRequestSeq();
  try {
    const payload = await performModelRequestAttempts(input);
    noteAiProviderRequestSucceeded(credentials, startedSeq);
    return payload;
  } catch (error) {
    if (error instanceof ModelRequestHttpError) {
      error.keyOwner = keyOwner;
      const effectiveRetryAfterMs =
        error.retryAfterMs ?? advisedDelayMs(error.message);
      const accessFailure = describeAiAccessFailure(
        error.status,
        error.message,
        keyOwner,
        effectiveRetryAfterMs,
        error.errorCode,
      );
      let retryAt = Date.now();
      // Queued calls wait on the refusal instead of each asking again; a
      // retired model or missing route answers 404 until Settings change.
      if (
        error.status === 401 ||
        error.status === 402 ||
        accessFailure?.reason === "funding" ||
        accessFailure?.reason === "route"
      )
        retryAt += MODEL_AUTH_FAILURE_PAUSE_MS;
      noteAiProviderAccessFailure({
        credentials,
        startedSeq,
        fetchImpl,
        provider: originOf(input.url),
        status: error.status,
        providerMessage: error.message,
        errorCode: error.errorCode,
        retryAfterMs: effectiveRetryAfterMs,
        retryAt,
        owner: keyOwner,
      });
      if (isRejectedModelRequest(error)) recordModelRequestRejection(error);
    }
    throw error;
  } finally {
    finishModelRequestProgress(input);
  }
}

async function performModelRequestAttempts(
  input: PerformModelRequestInput,
): Promise<ChatCompletionsPayload> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const socketIdleMs = input.idleTimeoutMs ?? DEFAULT_MODEL_IDLE_TIMEOUT_MS;
  const streaming = input.streaming ?? true;
  const baseDelayMs =
    input.retryBaseDelayMs ?? DEFAULT_MODEL_RETRY_BASE_DELAY_MS;
  const maxDelayMs = input.retryMaxDelayMs ?? DEFAULT_MODEL_RETRY_MAX_DELAY_MS;
  const sustainedMaxDelayMs =
    input.retryMaxDelayMs === undefined
      ? DEFAULT_MODEL_RETRY_SUSTAINED_MAX_DELAY_MS
      : maxDelayMs;
  // The Anthropic SDK serializes its own body; avoid a duplicate full-history
  // JSON.stringify on every Messages turn when tracing is off.
  const requestPayload =
    streaming && input.apiMode !== "messages"
      ? {
          ...input.body,
          stream: true,
          ...(input.apiMode === "chat_completions"
            ? { stream_options: { include_usage: true } }
            : {}),
        }
      : input.body;
  const requestBody =
    input.apiMode === "messages" ? null : JSON.stringify(requestPayload);
  const headers = {
    ...input.headers,
    ...(streaming ? { Accept: "text/event-stream, application/json" } : {}),
  };
  const route = providerRoute(fetchImpl, input);
  const emit = (event: ModelRequestEvent) => {
    input.onEvent?.(event);
    recordModelRequestEvent(event, input);
  };

  const yieldControl = currentModelRequestYield();
  const initialBackoffAttempt = Math.max(0, yieldControl?.initialAttempt ?? 0);
  let retryAt = 0;
  let rateLimitedOnThisCall = false;
  input.connection?.onTransportManaged();

  for (let attempt = 0; ; attempt += 1) {
    // A Retry-After deadline is a shared earliest start, not a release of
    // every caller. Slots stay occupied until their response has been read.
    for (;;) {
      if (yieldControl?.shouldYield()) {
        throw new ModelRequestYieldedError(
          Math.max(retryAt, route.retryAt),
          rateLimitedOnThisCall,
          initialBackoffAttempt + attempt,
        );
      }
      const delay = Math.max(retryAt, route.retryAt) - Date.now();
      const waitForSlot = delay <= 0 && route.active >= route.capacity;
      if (delay <= 0 && !waitForSlot) break;
      const delayMs = waitForSlot ? 1_000 : delay;
      emit({ type: "waiting", delayMs });
      input.onStreamEvent?.({ type: "provider_wait", delayMs });
      await sleepWithAbort(
        Math.min(delayMs, 1_000),
        input.signal,
        waitForSlot ? route.slotWaiters : undefined,
        yieldControl?.onYield,
      );
    }
    if (input.signal?.aborted) {
      throw createAbortError();
    }

    emit({ type: "attempt_started", attempt });
    recordModelRequestAttempt();
    input.onStreamEvent?.({ type: "attempt_started", attempt });
    const usage = createModelRequestUsage(input, attempt);
    console.info("[AI request]", JSON.stringify(usage.metadata));
    let outcome: ModelRequestUsage["outcome"] = "failed";
    let httpStatus: number | undefined;
    let failureKind: ModelRequestUsage["failureKind"];

    const traceId = runTraceEnabled() ? randomUUID() : null;
    const traceStarted = Date.now();
    if (traceId)
      traceEvent("provider_request", {
        id: traceId,
        endpoint: input.url,
        purpose: usage.metadata.purpose,
        apiMode: input.apiMode,
        attempt,
        openCodeSessionId: input.headers[OPENCODE_SESSION_HEADER],
        request:
          requestBody !== null ? JSON.parse(requestBody) : requestPayload,
      });
    let reportedSignature = "";
    const observeTraceResponse = (payload: unknown) => {
      if (traceId && isRecord(payload)) {
        const signature = JSON.stringify({
          model: payload.model,
          effort: payload.reasoning_effort ?? payload.reasoning,
        });
        if (
          (payload.model || payload.reasoning_effort || payload.reasoning) &&
          signature !== reportedSignature
        ) {
          reportedSignature = signature;
          traceEvent("provider_reported", {
            id: traceId,
            model: payload.model ?? null,
            effort:
              payload.reasoning_effort ??
              (isRecord(payload.reasoning) ? payload.reasoning.effort : null) ??
              null,
          });
        }
        const choice: unknown = Array.isArray(payload.choices)
          ? payload.choices[0]
          : null;
        if (
          (isRecord(choice) && choice.message) ||
          payload.output ||
          payload.output_text
        )
          traceEvent("provider_response_raw", {
            id: traceId,
            response: payload,
          });
      }
    };
    const observedResponse = (payload: unknown) => {
      usage.observe(payload);
      observeTraceResponse(payload);
    };
    const attemptController = new AbortController();
    let abortOrigin: "transport_idle" | "caller_stop" | "outer_idle" | null =
      null;
    let idleReason: ModelIdleReason | null = null;
    let headersReceivedAtMs: number | null = null;
    let firstByteAtMs: number | null = null;
    let lastByteAtMs: number | null = null;
    let firstModelDeltaAtMs: number | null = null;
    let lastModelDeltaAtMs: number | null = null;
    let maxInterDeltaMs: number | null = null;
    let modelProgressIdleMs: number | null = null;
    let heartbeatCount = 0;
    let socketIdleTimer: ReturnType<typeof setTimeout> | undefined;
    let modelProgressIdleTimer: ReturnType<typeof setTimeout> | undefined;
    let lastSocketActivityAt = Date.now();
    let lastModelProgressAt = Date.now();
    const clearIdleTimers = () => {
      clearTimeout(socketIdleTimer);
      socketIdleTimer = undefined;
      clearTimeout(modelProgressIdleTimer);
      modelProgressIdleTimer = undefined;
    };
    const scheduleDeadlineTimer = (
      delay: number | null,
      reason: ModelIdleReason,
      getLastAt: () => number,
      setTimer: (t: ReturnType<typeof setTimeout> | undefined) => void,
    ) => {
      if (
        delay === null ||
        !Number.isFinite(delay) ||
        attemptController.signal.aborted
      ) {
        setTimer(undefined);
        return;
      }
      const fire = () => {
        if (attemptController.signal.aborted) {
          setTimer(undefined);
          return;
        }
        const remaining = delay - (Date.now() - getLastAt());
        if (remaining > 0) {
          setTimer(setTimeout(fire, remaining));
          return;
        }
        abortOrigin = "transport_idle";
        idleReason = reason;
        clearIdleTimers();
        attemptController.abort();
      };
      setTimer(setTimeout(fire, delay));
    };
    const armSocketIdle = () => {
      lastSocketActivityAt = Date.now();
      if (socketIdleTimer === undefined) {
        scheduleDeadlineTimer(
          socketIdleMs,
          "socket_silence",
          () => lastSocketActivityAt,
          (timer) => {
            socketIdleTimer = timer;
          },
        );
      }
    };
    const armModelProgressIdle = () => {
      lastModelProgressAt = Date.now();
      if (modelProgressIdleTimer === undefined && modelProgressIdleMs !== null) {
        scheduleDeadlineTimer(
          modelProgressIdleMs,
          "no_model_progress",
          () => lastModelProgressAt,
          (timer) => {
            modelProgressIdleTimer = timer;
          },
        );
      }
    };
    const onCallerAbort = () => {
      abortOrigin ??=
        input.signal?.reason instanceof ModelTurnTimeoutError
          ? input.signal.reason.origin
          : "caller_stop";
      clearIdleTimers();
      attemptController.abort();
    };
    input.signal?.addEventListener("abort", onCallerAbort, { once: true });
    if (input.signal?.aborted) onCallerAbort();

    const onModelEvent = (event: ModelStreamEvent) => {
      if (attemptController.signal.aborted) return;
      if (isModelStreamProgress(event)) {
        recordModelRequestProgress(input);
        armModelProgressIdle();
        if (traceId) {
          const at = Date.now();
          firstModelDeltaAtMs ??= at;
          if (lastModelDeltaAtMs !== null)
            maxInterDeltaMs = Math.max(
              maxInterDeltaMs ?? 0,
              at - lastModelDeltaAtMs,
            );
          lastModelDeltaAtMs = at;
        }
      }
      input.onStreamEvent?.(event);
    };
    let countHeartbeats = false;
    let atLineStart = true;
    const onBytes = (bytes: Uint8Array) => {
      if (!bytes.byteLength) return;
      armSocketIdle();
      if (!traceId) return;
      lastByteAtMs = Date.now();
      firstByteAtMs ??= lastByteAtMs;
      if (!countHeartbeats) return;
      // Count SSE comment lines even when the colon or newline crosses chunks.
      for (let offset = 0; offset < bytes.length; ) {
        if (atLineStart && bytes[offset] === 0x3a) heartbeatCount++;
        const newline = bytes.indexOf(0x0a, offset);
        atLineStart = newline !== -1;
        if (newline === -1) break;
        offset = newline + 1;
      }
    };
    const fetchWithActivity: typeof fetch = async (url, init) => {
      attemptController.signal.throwIfAborted();
      const response = await fetchImpl(url, init);
      headersReceivedAtMs = Date.now();
      armSocketIdle();
      const eventStream = isEventStream(response);
      countHeartbeats = Boolean(traceId) && eventStream;
      if (streaming && response.ok && eventStream && response.body) {
        modelProgressIdleMs = input.modelProgressIdleTimeoutMs ?? null;
        armModelProgressIdle();
      }
      return response;
    };

    const generation = route.generation;
    route.active++;
    try {
      armSocketIdle();
      if (input.apiMode === "messages") {
        const { payload, message } = await streamMessagesAttempt({
          url: input.url,
          headers: input.headers,
          body: input.body,
          fetchImpl: async (url, init) => {
            const response = await fetchWithActivity(url, init);
            if (!response.body) return response;
            // The SDK filters SSE comments before exposing its events.
            const body = response.body.pipeThrough(
              new TransformStream<Uint8Array, Uint8Array>({
                transform(bytes, controller) {
                  onBytes(bytes);
                  controller.enqueue(bytes);
                },
              }),
              { signal: attemptController.signal },
            );
            return new Response(body, response);
          },
          signal: attemptController.signal,
          emit: onModelEvent,
          observeUsage: (observed) => usage.observe(observed),
        }).catch((error: unknown) => {
          const described = describeMessagesError(error);
          if (described?.kind === "http") {
            httpStatus = described.status;
            throw new ModelRequestHttpError(
              described.message,
              described.status,
              parseRetryAfterMs(described.retryAfter),
              "person",
              {
                cause: error,
                ...(described.errorCode
                  ? { errorCode: described.errorCode }
                  : {}),
              },
            );
          }
          if (described?.kind === "network") {
            const network = new Error(described.message, { cause: error });
            network.name = "FetchError";
            throw network;
          }
          throw error;
        });
        httpStatus = 200;
        if (traceId) {
          traceEvent("provider_reported", {
            id: traceId,
            model: message.model,
            effort: input.body.output_config ?? null,
          });
          traceEvent("provider_response", {
            id: traceId,
            response: message,
            durationMs: Date.now() - traceStarted,
          });
        }
        outcome = "completed";
        return { ...payload, usage: usage.finish(outcome).payload };
      }
      const response = await fetchWithActivity(input.url, {
        method: "POST",
        headers,
        body: requestBody ?? JSON.stringify(requestPayload),
        signal: attemptController.signal,
      });
      httpStatus = response.status;

      if (!response.ok) {
        const rawBody = await readTextWithActivity(
          response,
          onBytes,
          attemptController.signal,
        );
        let parsed: unknown = null;
        try {
          parsed = rawBody ? JSON.parse(rawBody) : null;
        } catch {
          parsed = null;
        }
        observedResponse(parsed);
        const message = readErrorMessage(parsed);
        const errorCode = readErrorCode(parsed);
        const finalMessage =
          readRequestRejectionDetail(
            response.status,
            parsed,
            rawBody,
            response.headers.get("content-type"),
            message,
          ) ??
          message ??
          `Model request failed with status ${response.status}`;
        throw new ModelRequestHttpError(
          finalMessage,
          response.status,
          parseRetryAfterMs(response.headers.get("retry-after")),
          "person",
          errorCode ? { errorCode } : undefined,
        );
      }

      if (streaming && isEventStream(response)) {
        const payload = await readStreamedPayload(
          response,
          input.apiMode,
          onBytes,
          attemptController.signal,
          onModelEvent,
          observedResponse,
          traceId ? observeTraceResponse : undefined,
        );
        if (traceId)
          traceEvent("provider_response", {
            id: traceId,
            response: payload,
            durationMs: Date.now() - traceStarted,
          });
        outcome = "completed";
        return { ...payload, usage: usage.finish(outcome).payload };
      }

      const rawBody = await readTextWithActivity(
        response,
        onBytes,
        attemptController.signal,
      );
      let rawPayload: unknown = null;
      try {
        rawPayload = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        rawPayload = null;
        usage.observeText(rawBody);
      }
      observedResponse(rawPayload);
      if (!isRecord(rawPayload)) {
        throw new Error("Model returned a non-JSON response");
      }
      const payloadError = readErrorMessage(rawPayload);
      if (payloadError) {
        throw reportedError(payloadError);
      }
      rejectIncompleteOutput(rawPayload, input.apiMode);
      const payload = normalizeModelPayload(
        rawPayload as ChatCompletionsPayload | ResponsesPayload,
        input.apiMode,
      );
      if (traceId)
        traceEvent("provider_response", {
          id: traceId,
          response: rawPayload,
          durationMs: Date.now() - traceStarted,
        });
      outcome = "completed";
      return { ...payload, usage: usage.finish(outcome).payload };
    } catch (error) {
      if (traceId)
        traceEvent("provider_error", {
          id: traceId,
          error,
          ...(error instanceof ModelRequestHttpError
            ? {
                httpStatus: error.status,
                retryAfterMs: error.retryAfterMs,
                rejectedNestorRequest: isRejectedModelRequest(error),
              }
            : {}),
          abortOrigin,
          durationMs: Date.now() - traceStarted,
        });
      if (abortOrigin === "transport_idle")
        traceOurs(
          "packages/ai-providers/src/model-request-transport.ts:performModelRequestAttempts",
          "timed_out",
          `idle request liveness timeout (${idleReason})`,
        );
      if (input.signal?.aborted) {
        outcome = "cancelled";
        failureKind = "cancelled";
        throw createAbortError();
      }
      if (abortOrigin === "transport_idle" && input.connection?.recoverOnIdle) {
        failureKind = "timeout";
        throw new ModelTurnTimeoutError(
          "idle",
          abortOrigin,
          idleReason ?? undefined,
        );
      }
      const normalized: unknown =
        abortOrigin === "transport_idle"
          ? new ModelRequestTimeoutError(
              "idle",
              idleReason === "no_model_progress"
                ? (modelProgressIdleMs ?? socketIdleMs)
                : socketIdleMs,
              idleReason ?? undefined,
            )
          : error;
      failureKind =
        normalized instanceof ModelRequestHttpError
          ? "http_status"
          : normalized instanceof ModelRequestTimeoutError
            ? "timeout"
            : normalized instanceof ModelStreamIncompleteError
              ? "incomplete_stream"
              : httpStatus === undefined && isNetworkError(normalized)
                ? "network"
                : "other";

      const retry = classifyRetry(normalized);
      if (
        normalized instanceof ModelRequestHttpError &&
        normalized.status === 429
      ) {
        const effectiveRetryAfterMs =
          normalized.retryAfterMs ??
          retry?.retryAfterMs ??
          advisedDelayMs(normalized.message);
        const isAccountRefusal =
          !retry &&
          describeAiAccessFailure(
            normalized.status,
            normalized.message,
            aiKeyOwnerOf(input.headers),
            effectiveRetryAfterMs,
            normalized.errorCode,
          ) !== null;
        const safeErrorCode = sanitizeDiagnosticErrorCode(normalized.errorCode);
        console.warn(
          "[AI http 429]",
          JSON.stringify({
            provider: originOf(input.url),
            ...(typeof input.body.model === "string"
              ? { model: input.body.model }
              : {}),
            purpose: usage.metadata.purpose,
            attempt,
            httpStatus: 429,
            ...(safeErrorCode ? { errorCode: safeErrorCode } : {}),
            retryAfterMs: effectiveRetryAfterMs,
            retryAfterFormatted:
              effectiveRetryAfterMs !== null
                ? formatRetryAfterDuration(effectiveRetryAfterMs)
                : null,
            disposition: retry
              ? "retry_scheduled"
              : isAccountRefusal
                ? "ai_account_refusal"
                : "failed",
            snippet: sanitizeDiagnosticSnippet(normalized.message),
          }),
        );
      }
      if (!retry) {
        throw toError(normalized);
      }
      const isRouteFailure =
        retry.reason === "http_status" ||
        retry.reason === "transient_message" ||
        retry.reason === "incomplete_stream" ||
        retry.reason === "network" ||
        retry.reason === "idle_timeout";
      const routeAttempt = isRouteFailure
        ? generation === route.generation
          ? route.consecutiveFailures
          : Math.max(0, route.consecutiveFailures - 1)
        : 0;
      const backoffAttempt = Math.max(
        initialBackoffAttempt + attempt,
        routeAttempt,
      );
      const delayMs = computeRetryDelayMs({
        attempt: backoffAttempt,
        baseDelayMs,
        maxDelayMs,
        sustainedMaxDelayMs,
        retryAfterMs: retry.retryAfterMs,
      });
      retryAt = Date.now() + delayMs;
      if (isRouteFailure) {
        route.retryAt = Math.max(route.retryAt, retryAt);
        const rateLimitError =
          normalized instanceof ModelRequestHttpError &&
          normalized.status === 429
            ? normalized
            : undefined;
        if (rateLimitError) rateLimitedOnThisCall = true;
        noteRouteFailure(route, generation, rateLimitError);
      }
      if (yieldControl?.shouldYield()) {
        throw new ModelRequestYieldedError(
          Math.max(retryAt, route.retryAt),
          rateLimitedOnThisCall,
          backoffAttempt + 1,
        );
      }
      emit({
        type: "retry_scheduled",
        attempt,
        delayMs,
        reason: retry.reason,
        detail: describeError(normalized),
      });
    } finally {
      releaseProviderSlot(route, generation, outcome === "completed");
      clearIdleTimers();
      input.signal?.removeEventListener("abort", onCallerAbort);
      const { event } = usage.finish(outcome);
      if (traceId) {
        traceEvent("provider_connection", {
          id: traceId,
          attempt,
          headersReceivedAtMs,
          firstByteAtMs,
          lastByteAtMs,
          firstModelDeltaAtMs,
          lastModelDeltaAtMs,
          maxInterDeltaMs,
          socketIdleMs,
          modelProgressIdleMs,
          idleReason,
          heartbeatCount,
          abortOrigin,
        });
        traceEvent("provider_finished", {
          id: traceId,
          outcome,
          usage: event,
          durationMs: Date.now() - traceStarted,
        });
      }
      if (httpStatus !== undefined) event.httpStatus = httpStatus;
      if (failureKind !== undefined) event.failureKind = failureKind;
      recordModelRequestUsage(event);
      emitModelUsageEvent(event);
      console.info("[AI usage]", JSON.stringify(event));
      try {
        input.onUsage?.(event);
      } catch {
        /* Usage observers cannot change a model result or start another request. */
      }
    }
  }
}

function isEventStream(response: Response): boolean {
  return (response.headers.get("content-type") ?? "")
    .toLowerCase()
    .includes("text/event-stream");
}

export function parseConfiguredBoolean(
  value: string | undefined,
): boolean | undefined {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  return undefined;
}

export function parseConfiguredPositiveInteger(
  value: string | undefined,
  minimum = 1,
): number | undefined {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed >= minimum ? parsed : undefined;
}
