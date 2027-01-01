import {
  type ModelIdleReason,
  ModelOutputLimitError,
} from "@nestor/agent-runtime";
import type { ModelApiMode } from "../provider-routing/default-model-route";
import {
  ACCOUNT_REFUSAL_CODE_PATTERN,
  isAccountQuotaRefusal,
  type AiKeyOwner,
} from "../provider-routing/ai-provider-access-state";

const REQUEST_SHAPE_STATUSES: ReadonlySet<number> = new Set([
  400, 413, 415, 422,
]);

const ROUTE_OR_ACCOUNT_STATUSES: ReadonlySet<number> = new Set([
  401, 402, 403, 404,
]);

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

export class ModelStreamIncompleteError extends Error {
  constructor(detail: string) {
    super(`The AI service closed the stream before finishing: ${detail}`);
    this.name = "ModelStreamIncompleteError";
  }
}

export function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

export function createAbortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

/**
 * An error the service reported inside a 200 answer or its stream. An empty
 * balance there is the account's refusal, as a 402 would be: OpenAI's
 * Responses stream answers 200, then `insufficient_quota` (R14, live).
 */
export function reportedError(message: string): Error {
  return isAccountQuotaRefusal(message)
    ? new ModelRequestHttpError(message, 402, null)
    : new Error(message);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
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

export function readErrorCode(payload: unknown): string | null {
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

export function readErrorMessage(payload: unknown): string | null {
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
export function readRequestRejectionDetail(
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

export function rejectIncompleteOutput(
  payload: unknown,
  apiMode: ModelApiMode,
): void {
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

export const RETRYABLE_HTTP_STATUSES: ReadonlySet<number> = new Set([
  408, 409, 425, 429,
]);
