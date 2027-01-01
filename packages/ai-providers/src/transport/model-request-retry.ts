import {
  isAccountQuotaRefusal,
  isLongRetryAfterAccountPause,
  parseAdvisedRetryAfterMs,
} from "../provider-routing/ai-provider-access-state";
import type { ModelRequestRetryReason } from "./model-request-options";
import {
  ModelRequestHttpError,
  RETRYABLE_HTTP_STATUSES,
  ModelRequestTimeoutError,
  ModelStreamIncompleteError,
  createAbortError,
  isRecord,
} from "./model-request-errors";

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

const TRANSIENT_MESSAGE_PATTERN =
  /rate.?limit|overload|temporar|too many requests|try again|prefill_cap_refused|at capacity|econnreset|econnrefused|etimedout|enotfound|eai_again|epipe|socket hang up|network|fetch failed|terminated|premature|502|503|504/i;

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

export function isNetworkError(error: unknown): boolean {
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
export function advisedDelayMs(message: string): number | null {
  return parseAdvisedRetryAfterMs(message);
}

export async function sleepWithAbort(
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

export function classifyRetry(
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
