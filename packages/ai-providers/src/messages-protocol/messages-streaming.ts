import type Anthropic from "@anthropic-ai/sdk";
import {
  APIConnectionError,
  APIError,
  APIUserAbortError,
} from "@anthropic-ai/sdk/core/error";
import type {
  BetaMessage,
  MessageCreateParamsStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { ModelTurnStreamEvent } from "@nestor/agent-runtime";
import type { ChatCompletionsPayload } from "../transport/model-protocol-payloads";
import { isRecord } from "./messages-content";
import {
  messagesUsagePayload,
  normalizeMessagesResponse,
} from "./messages-response";

/**
 * Anthropic's own Messages API, beside the OpenAI-compatible routes.
 *
 * Anthropic's OpenAI-compatible layer has no prompt caching, rejects JSON
 * mode, ignores effort and returns no thinking. This route speaks Messages
 * through the official SDK and hands the rest of the package the same
 * normalized Chat Completions payload every other route returns, so the
 * tools, facts and [AI usage] records stay the same.
 *
 * What the API requires and this file therefore does:
 * - Thinking is always on (adaptive); effort goes in `output_config`.
 * - The assistant's content blocks (thinking with its signature included)
 *   go back unchanged on later turns, carried as the message's continuation.
 * - Caching is explicit: one breakpoint closes tools + system, and on a
 *   conversation the automatic breakpoint follows its growing end.
 * - JSON with a schema uses `output_config.format`; JSON mode does not exist.
 * - A refusal is reported as such, after the server-side fallbacks the
 *   request opted into have also declined.
 */

export const ANTHROPIC_MESSAGES_BETAS = [
  // `fallbacks: "default"`: a policy decline is retried server-side on the
  // model the API routes that category to, inside the same request.
  "server-side-fallback-2026-07-01",
  // `prefix_mismatch_behavior: "drop_block"`: the agent loop sometimes folds
  // an old page view into a receipt (context-fold.ts). On accounts enforced
  // on preserved thinking that edit would turn every later request into a
  // 400; with drop_block the API drops the thinking after the edit instead.
  "thinking-binding-controls-2026-08-01",
] as const;

const NON_WHITESPACE_RE = /\S/;

type AnthropicSdkModule = { default: typeof Anthropic };

let anthropicSdkPromise: Promise<AnthropicSdkModule> | null = null;

function loadAnthropicSdk(): Promise<AnthropicSdkModule> {
  anthropicSdkPromise ??= import("@anthropic-ai/sdk");
  return anthropicSdkPromise;
}

/** The SDK takes the API root; the app's routes name `.../v1`. */
export function messagesSdkBaseUrl(url: string): string {
  return url.replace(/\/v1\/messages\/?$/u, "").replace(/\/+$/u, "");
}

function apiKeyFromHeaders(headers: Record<string, string>): string {
  for (const [name, value] of Object.entries(headers)) {
    if (/^x-api-key$/iu.test(name)) return value;
    if (/^authorization$/iu.test(name))
      return value.replace(/^Bearer\s+/iu, "");
  }
  return "";
}

/**
 * Gateways that speak the Messages format (OpenCode, OpenRouter) reject
 * fields only Anthropic's own API knows: its beta list, server-side
 * fallbacks and thinking block binding. Everything else goes through as is.
 */
function messagesBodyFor(
  url: string,
  body: Record<string, unknown>,
): Record<string, unknown> {
  if (new URL(url).hostname === "api.anthropic.com") return body;
  const rest = { ...body };
  delete rest.betas;
  delete rest.fallbacks;
  if (isRecord(rest.thinking)) {
    const thinking = { ...rest.thinking };
    delete thinking.block_binding;
    rest.thinking = thinking;
  }
  return rest;
}

/**
 * One streamed attempt through the SDK. The transport owns retries and idle
 * detection. SDK retries are disabled.
 */
export async function streamMessagesAttempt(input: {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  fetchImpl: typeof fetch;
  signal: AbortSignal;
  emit?: ((event: ModelTurnStreamEvent) => void) | undefined;
  observeUsage: (payload: unknown) => void;
}): Promise<{ payload: ChatCompletionsPayload; message: BetaMessage }> {
  const extraHeaders = Object.fromEntries(
    Object.entries(input.headers).filter(
      ([name]) =>
        !/^(authorization|x-api-key|content-type|accept)$/iu.test(name),
    ),
  );
  // Job Finder starts the shared transport even with no Messages work.
  // Only a Messages request needs the SDK client and its resource modules.
  const { default: Anthropic } = await loadAnthropicSdk();
  input.signal.throwIfAborted();
  const client = new Anthropic({
    apiKey: apiKeyFromHeaders(input.headers),
    baseURL: messagesSdkBaseUrl(input.url),
    fetch: input.fetchImpl,
    maxRetries: 0,
    timeout: 24 * 60 * 60 * 1000,
    defaultHeaders: extraHeaders,
  });
  const stream = client.beta.messages.stream(
    messagesBodyFor(
      input.url,
      input.body,
    ) as unknown as MessageCreateParamsStreaming,
    { signal: input.signal },
  );
  const observe = () => {
    const usage = stream.currentMessage?.usage;
    if (usage) input.observeUsage({ usage: messagesUsagePayload(usage) });
  };
  // Stop must end the attempt even when a body ignores fetch's abort.
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      stream.abort();
      reject(new DOMException("Aborted", "AbortError"));
    };
    if (input.signal.aborted) onAbort();
    else input.signal.addEventListener("abort", onAbort, { once: true });
  });
  aborted.catch(() => undefined);
  const events = stream[Symbol.asyncIterator]();
  try {
    while (true) {
      const next = await Promise.race([events.next(), aborted]);
      if (next.done) break;
      const event = next.value;
      if (event.type === "message_start" || event.type === "message_delta") {
        observe();
        continue;
      }
      if (event.type === "content_block_start") {
        if (event.content_block.type === "tool_use") {
          input.emit?.({
            type: "tool_call_started",
            index: event.index,
            name: event.content_block.name,
          });
        }
        continue;
      }
      if (event.type !== "content_block_delta") continue;
      const delta = event.delta;
      if (delta.type === "text_delta" && delta.text) {
        input.emit?.({ type: "text_delta", text: delta.text });
      } else if (delta.type === "thinking_delta" && delta.thinking) {
        input.emit?.({ type: "reasoning_delta", text: delta.thinking });
      } else if (
        delta.type === "input_json_delta" &&
        NON_WHITESPACE_RE.test(delta.partial_json)
      ) {
        input.emit?.({ type: "tool_call_delta", index: event.index });
      }
    }
    const message = await Promise.race([stream.finalMessage(), aborted]);
    input.observeUsage({ usage: messagesUsagePayload(message.usage) });
    return { payload: normalizeMessagesResponse(message), message };
  } finally {
    if (onAbort) input.signal.removeEventListener("abort", onAbort);
  }
}

const STREAM_ERROR_STATUS: Readonly<Record<string, number>> = {
  overloaded_error: 529,
  api_error: 500,
  rate_limit_error: 429,
  timeout_error: 504,
};

/**
 * Reads an SDK error as the transport's own: an HTTP status (with the
 * provider's message) for status and stream errors, a network error for a
 * connection failure. Returns null for anything else.
 */
export function describeMessagesError(error: unknown):
  | {
      kind: "http";
      status: number;
      message: string;
      retryAfter: string | null;
      errorCode?: string | null;
    }
  | { kind: "network"; message: string }
  | { kind: "abort" }
  | null {
  if (error instanceof APIUserAbortError) return { kind: "abort" };
  if (error instanceof APIConnectionError)
    return { kind: "network", message: error.message };
  if (!(error instanceof APIError)) return null;
  const body = isRecord(error.error) ? error.error : null;
  const detail = body && isRecord(body.error) ? body.error : body;
  const type = typeof detail?.type === "string" ? detail.type : null;
  const message =
    typeof detail?.message === "string" && detail.message
      ? detail.message
      : error.message;
  const status =
    typeof error.status === "number"
      ? error.status
      : type
        ? STREAM_ERROR_STATUS[type]
        : undefined;
  if (status === undefined) return null;
  return {
    kind: "http",
    status,
    message: type ? `${type}: ${message}` : message,
    retryAfter:
      (error.headers as Headers | undefined)?.get("retry-after") ?? null,
    errorCode: type,
  };
}
