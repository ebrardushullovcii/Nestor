import { DEFAULT_MODEL_IDLE_TIMEOUT_MS } from "@nestor/agent-runtime";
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
  recordModelRequestRejection,
  finishModelRequestProgress,
} from "./model-request-events";
import {
  cachedAiProviderRejection,
  describeAiAccessFailure,
  modelCredentialId,
  nextAiProviderRequestSeq,
  aiKeyOwnerOf,
  noteAiProviderAccessFailure,
  noteAiProviderRequestSucceeded,
} from "./ai-provider-access-state";

import type { PerformModelRequestInput } from "./transport/model-request-options";
import {
  ModelRequestHttpError,
  isRejectedModelRequest,
} from "./transport/model-request-errors";
import { advisedDelayMs } from "./transport/model-request-retry";

import {
  MODEL_AUTH_FAILURE_PAUSE_MS,
  originOf,
} from "./transport/model-provider-route";
import type { ChatCompletionsPayload } from "./transport/model-protocol-payloads";

import { performModelRequestAttempts } from "./transport/model-request-attempts";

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
