import type { ModelRequestUsage } from "@nestor/contracts";
import { traceEvent } from "@nestor/core/run-trace";
import { normalizeModelPayload } from "./model-payload-normalization";
import type { createModelRequestUsage } from "../model-requests/model-request-usage";
import {
  describeMessagesError,
  streamMessagesAttempt,
} from "../messages-protocol/messages-streaming";
import type { PerformModelRequestInput } from "./model-request-options";
import {
  ModelRequestHttpError,
  reportedError,
  isRecord,
  readErrorCode,
  readErrorMessage,
  readRequestRejectionDetail,
  rejectIncompleteOutput,
} from "./model-request-errors";
import { parseRetryAfterMs } from "./model-request-retry";
import {
  readStreamedPayload,
  readTextWithActivity,
  isEventStream,
} from "./model-response-stream";
import type {
  ChatCompletionsPayload,
  ResponsesPayload,
} from "./model-protocol-payloads";
import type { observeModelConnection } from "./model-connection-activity";

export interface ModelAttemptResult {
  outcome: ModelRequestUsage["outcome"];
  httpStatus: number | undefined;
}

export async function sendModelAttempt({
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
}: {
  input: PerformModelRequestInput;
  activity: ReturnType<typeof observeModelConnection>;
  requestBody: string | null;
  requestPayload: Record<string, unknown>;
  headers: Record<string, string>;
  streaming: boolean;
  traceId: string | null;
  traceStarted: number;
  usage: ReturnType<typeof createModelRequestUsage>;
  observedResponse: (payload: unknown) => void;
  observeTraceResponse: (payload: unknown) => void;
  attemptResult: ModelAttemptResult;
}): Promise<ChatCompletionsPayload> {
  const { fetchWithActivity, attemptController, onModelEvent, onBytes } =
    activity;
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
        attemptResult.httpStatus = described.status;
        throw new ModelRequestHttpError(
          described.message,
          described.status,
          parseRetryAfterMs(described.retryAfter),
          "person",
          {
            cause: error,
            ...(described.errorCode ? { errorCode: described.errorCode } : {}),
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
    attemptResult.httpStatus = 200;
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
    attemptResult.outcome = "completed";
    return { ...payload, usage: usage.finish(attemptResult.outcome).payload };
  }
  const response = await fetchWithActivity(input.url, {
    method: "POST",
    headers,
    body: requestBody ?? JSON.stringify(requestPayload),
    signal: attemptController.signal,
  });
  attemptResult.httpStatus = response.status;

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
    attemptResult.outcome = "completed";
    return { ...payload, usage: usage.finish(attemptResult.outcome).payload };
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
  attemptResult.outcome = "completed";
  return { ...payload, usage: usage.finish(attemptResult.outcome).payload };
}
