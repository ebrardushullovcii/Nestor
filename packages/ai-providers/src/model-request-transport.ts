import { randomUUID } from "node:crypto";
import { runTraceEnabled, traceEvent, traceOurs } from "@nestor/core/run-trace";
import {
  DEFAULT_MODEL_IDLE_TIMEOUT_MS,
  isModelStreamProgress,
  type ModelIdleReason,
  ModelTurnTimeoutError,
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

import { normalizeModelPayload } from "./openai-compatible-transport";
import type { ModelRequestUsage } from "@nestor/contracts";
import { createModelRequestUsage } from "./model-request-usage";
import { OPENCODE_SESSION_HEADER } from "./model-request-identity";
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
  cachedAiProviderRejection,
  describeAiAccessFailure,
  formatRetryAfterDuration,
  modelCredentialId,
  nextAiProviderRequestSeq,
  aiKeyOwnerOf,
  noteAiProviderAccessFailure,
  noteAiProviderRequestSucceeded,
} from "./ai-provider-access-state";
import {
  emitModelUsageEvent,
  recordModelRequestAttempt,
  recordModelRequestUsage,
} from "./model-usage-scope";
import type {
  ModelRequestEvent,
  ModelStreamEvent,
  PerformModelRequestInput,
} from "./transport/model-request-options";
import {
  ModelRequestHttpError,
  isRejectedModelRequest,
  ModelRequestTimeoutError,
  ModelRequestYieldedError,
  ModelStreamIncompleteError,
  toError,
  createAbortError,
  reportedError,
  isRecord,
  readErrorCode,
  readErrorMessage,
  readRequestRejectionDetail,
  rejectIncompleteOutput,
} from "./transport/model-request-errors";
import {
  DEFAULT_MODEL_RETRY_BASE_DELAY_MS,
  DEFAULT_MODEL_RETRY_MAX_DELAY_MS,
  DEFAULT_MODEL_RETRY_SUSTAINED_MAX_DELAY_MS,
  parseRetryAfterMs,
  isNetworkError,
  computeRetryDelayMs,
  advisedDelayMs,
  sleepWithAbort,
  classifyRetry,
} from "./transport/model-request-retry";

import {
  readStreamedPayload,
  readTextWithActivity,
  isEventStream,
} from "./transport/model-response-stream";
import {
  sanitizeDiagnosticErrorCode,
  sanitizeDiagnosticSnippet,
  describeError,
} from "./transport/model-request-diagnostics";
import {
  MODEL_AUTH_FAILURE_PAUSE_MS,
  providerRoute,
  noteRouteFailure,
  releaseProviderSlot,
  originOf,
} from "./transport/model-provider-route";
import type {
  ChatCompletionsPayload,
  ResponsesPayload,
} from "./transport/model-protocol-payloads";

export { DEFAULT_MODEL_IDLE_TIMEOUT_MS };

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
      if (
        modelProgressIdleTimer === undefined &&
        modelProgressIdleMs !== null
      ) {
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

export {
  REASONING_SUMMARY_MODEL_PROGRESS_IDLE_TIMEOUT_MS,
  resolveModelProgressIdleTimeoutMs,
  parseConfiguredBoolean,
  parseConfiguredPositiveInteger,
  type ModelRequestRetryReason,
  type ModelRequestEvent,
  type ModelStreamEvent,
  type ModelRequestResilienceOptions,
  type PerformModelRequestInput,
} from "./transport/model-request-options";
export {
  ModelRequestHttpError,
  isRejectedModelRequest,
  ModelRequestTimeoutError,
  ModelRequestYieldedError,
  getModelRequestYield,
} from "./transport/model-request-errors";
export {
  DEFAULT_MODEL_RETRY_BASE_DELAY_MS,
  DEFAULT_MODEL_RETRY_MAX_DELAY_MS,
  DEFAULT_MODEL_RETRY_SUSTAINED_MAX_DELAY_MS,
  parseRetryAfterMs,
  computeRetryDelayMs,
} from "./transport/model-request-retry";
export { MODEL_AUTH_FAILURE_PAUSE_MS } from "./transport/model-provider-route";
