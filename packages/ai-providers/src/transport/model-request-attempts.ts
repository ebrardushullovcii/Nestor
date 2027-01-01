import { randomUUID } from "node:crypto";
import { runTraceEnabled, traceEvent, traceOurs } from "@nestor/core/run-trace";
import {
  DEFAULT_MODEL_IDLE_TIMEOUT_MS,
  ModelTurnTimeoutError,
} from "@nestor/agent-runtime";
import type { ModelRequestUsage } from "@nestor/contracts";
import { createModelRequestUsage } from "../model-requests/model-request-usage";
import { OPENCODE_SESSION_HEADER } from "../model-requests/model-request-identity";
import {
  currentModelRequestYield,
  recordModelRequestEvent,
} from "../model-requests/model-request-events";
import {
  describeAiAccessFailure,
  formatRetryAfterDuration,
  aiKeyOwnerOf,
} from "../provider-routing/ai-provider-access-state";
import {
  emitModelUsageEvent,
  recordModelRequestAttempt,
  recordModelRequestUsage,
} from "../model-requests/model-usage-scope";
import type {
  ModelRequestEvent,
  PerformModelRequestInput,
} from "./model-request-options";
import {
  ModelRequestHttpError,
  isRejectedModelRequest,
  ModelRequestTimeoutError,
  ModelRequestYieldedError,
  ModelStreamIncompleteError,
  toError,
  createAbortError,
} from "./model-request-errors";
import {
  DEFAULT_MODEL_RETRY_BASE_DELAY_MS,
  DEFAULT_MODEL_RETRY_MAX_DELAY_MS,
  DEFAULT_MODEL_RETRY_SUSTAINED_MAX_DELAY_MS,
  isNetworkError,
  computeRetryDelayMs,
  advisedDelayMs,
  sleepWithAbort,
  classifyRetry,
} from "./model-request-retry";
import {
  sanitizeDiagnosticErrorCode,
  sanitizeDiagnosticSnippet,
  describeError,
  observeModelTraceResponse,
} from "./model-request-diagnostics";
import {
  providerRoute,
  noteRouteFailure,
  releaseProviderSlot,
  originOf,
} from "./model-provider-route";
import type { ChatCompletionsPayload } from "./model-protocol-payloads";
import { observeModelConnection } from "./model-connection-activity";
import {
  sendModelAttempt,
  type ModelAttemptResult,
} from "./model-attempt-response";

export async function performModelRequestAttempts(
  input: PerformModelRequestInput,
): Promise<ChatCompletionsPayload> {
  const {
    fetchImpl,
    socketIdleMs,
    streaming,
    baseDelayMs,
    maxDelayMs,
    sustainedMaxDelayMs,
    requestPayload,
    requestBody,
    headers,
    route,
    emit,
    yieldControl,
    initialBackoffAttempt,
  } = prepareModelRequest(input);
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
    const attemptResult: ModelAttemptResult = {
      outcome: "failed",
      httpStatus: undefined,
    };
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
    const observeTraceResponse = observeModelTraceResponse(traceId);
    const observedResponse = (payload: unknown) => {
      usage.observe(payload);
      observeTraceResponse(payload);
    };
    const activity = observeModelConnection(
      input,
      fetchImpl,
      streaming,
      socketIdleMs,
      traceId,
    );
    const { armSocketIdle, clearIdleTimers, onCallerAbort } = activity;

    const generation = route.generation;
    route.active++;
    try {
      armSocketIdle();
      return await sendModelAttempt({
        input,
        activity,
        requestBody,
        requestPayload,
        headers,
        streaming,
        traceId,
        traceStarted,
        usage,
        observedResponse,
        observeTraceResponse,
        attemptResult,
      });
    } catch (error) {
      const { abortOrigin, idleReason, modelProgressIdleMs } = activity;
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
          "packages/ai-providers/src/transport/model-request-attempts.ts:performModelRequestAttempts",
          "timed_out",
          `idle request liveness timeout (${idleReason})`,
        );
      if (input.signal?.aborted) {
        attemptResult.outcome = "cancelled";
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
      const { httpStatus } = attemptResult;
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
      const { outcome, httpStatus } = attemptResult;
      releaseProviderSlot(route, generation, outcome === "completed");
      clearIdleTimers();
      input.signal?.removeEventListener("abort", onCallerAbort);
      const { event } = usage.finish(outcome);
      if (traceId) {
        traceEvent("provider_connection", {
          id: traceId,
          attempt,
          ...activity.connectionTimings(),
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

function prepareModelRequest(input: PerformModelRequestInput) {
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
  return {
    fetchImpl,
    socketIdleMs,
    streaming,
    baseDelayMs,
    maxDelayMs,
    sustainedMaxDelayMs,
    requestPayload,
    requestBody,
    headers,
    route,
    emit,
    yieldControl,
    initialBackoffAttempt,
  };
}
