import type { AgentMessage } from "../shared";
import type { Tool } from "@nestor/contracts";
import type { ModelApiMode } from "../provider-routing/default-model-route";
import { normalizeModelUsage } from "../model-requests/model-token-usage";
import type { ChatWithToolsOptions, ChatWithToolsResult } from "../shared";
import { buildModelRequestBody } from "../transport/model-request-body";
import {
  performModelRequest,
  resolveModelProgressIdleTimeoutMs,
} from "../transport/model-request-transport";
import {
  buildModelRequestHeaders,
  openAiPromptCacheKey,
  isOpenCodeBaseUrl,
} from "../model-requests/model-request-identity";
import type { CompatibleClientState } from "./compatible-client-state";
import { normalizeTimeoutLikeError } from "./provider-timeouts";
import { SEARCH_SOCKET_IDLE_TIMEOUT_MS } from "./compatible-listing-extraction";

/** Sampling support was verified on this route, not on arbitrary models. */
function isStableFitRoute(route: {
  model: string;
  baseUrl: string;
  apiMode: ModelApiMode;
}): boolean {
  return (
    route.apiMode === "responses" &&
    route.model === "muse-spark-1.3-contributor" &&
    isOpenCodeBaseUrl(route.baseUrl)
  );
}

const parsedContinuationCache = new WeakMap<
  object,
  { text: string; value: unknown[] | undefined }
>();

function parseCachedMessageContinuation(continuation: {
  text: string;
}): unknown[] | undefined {
  const cached = parsedContinuationCache.get(continuation);
  if (cached && cached.text === continuation.text) return cached.value;
  const value = parseMessageContinuation(continuation.text);
  parsedContinuationCache.set(continuation, { text: continuation.text, value });
  return value;
}

function parseMessageContinuation(text: string): unknown[] | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export async function chatWithTools(
  state: CompatibleClientState,
  messages: AgentMessage[],
  tools: Tool[],
  options?: ChatWithToolsOptions,
) {
  const {
    validatedOptions,
    configuredApiMode,
    configuredModelUrl,
    resilience,
    instanceConversationKey,
    configuredContinuationRoute,
    reasoningEffortFor,
  } = state;
  if (!validatedOptions) {
    throw new Error(
      "The configured AI provider settings are invalid. Check the model and base URL before making model requests.",
    );
  }

  const timeoutMs = validatedOptions.requestTimeoutMs;

  if (options?.signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  try {
    const apiMode = configuredApiMode;
    const url = configuredModelUrl!;
    const streamingEnabled = resilience.streaming !== false;
    const conversationKey = options?.conversationKey ?? instanceConversationKey;
    const promptCacheKey =
      options?.stableSystem ||
      options?.stableLead ||
      options?.stableLeadBreakpoints?.length
        ? openAiPromptCacheKey(url, apiMode, conversationKey)
        : undefined;
    const continuationRoute = configuredContinuationRoute;
    const payload = await performModelRequest({
      purpose: [
        options?.reasoningTask ?? "chat",
        ...tools.map((tool) => tool.function.name),
      ].join(":"),
      onUsage: options?.onRequestUsage,
      url,
      headers: buildModelRequestHeaders({
        apiKey: validatedOptions.apiKey,
        baseUrl: validatedOptions.baseUrl,
        conversationKey,
      }),
      body: buildModelRequestBody({
        apiMode,
        model: validatedOptions.model,
        reasoningEffort: reasoningEffortFor(options?.reasoningTask),
        ...(options?.reasoningTask === "listing_screen" &&
        validatedOptions.model === "mimo-v2.6-flash" &&
        isOpenCodeBaseUrl(validatedOptions.baseUrl)
          ? { temperature: 0 }
          : {}),
        ...(options?.jsonOutput ? { jsonOutput: true } : {}),
        ...(options?.jsonSchema &&
        (apiMode === "messages" ||
          isStableFitRoute({ ...validatedOptions, apiMode }))
          ? { jsonSchema: options.jsonSchema }
          : {}),
        reasoningSummary: streamingEnabled,
        includeStreamUsage:
          streamingEnabled &&
          (options?.includeUsage === true ||
            options?.onStreamEvent !== undefined),
        messages: messages.map((msg) => {
          const base = { role: msg.role, content: msg.content };
          if (msg.role === "assistant") {
            return {
              ...base,
              // Private continuation goes back only to the route that
              // produced it.
              ...(msg.continuation?.kind === "reasoning_content" &&
              msg.continuation.route === continuationRoute &&
              apiMode === "chat_completions"
                ? { reasoning_content: msg.continuation.text }
                : {}),
              ...(msg.continuation?.kind === "message_content" &&
              msg.continuation.route === continuationRoute &&
              apiMode === "messages"
                ? {
                    anthropic_content: parseCachedMessageContinuation(
                      msg.continuation,
                    ),
                  }
                : {}),
              ...(msg.toolCalls
                ? {
                    tool_calls: msg.toolCalls.map((tc) => ({
                      id: tc.id,
                      type: tc.type,
                      function: tc.function,
                    })),
                  }
                : {}),
            };
          }
          if (msg.role === "tool") {
            return {
              ...base,
              tool_call_id: msg.toolCallId,
              ...(msg.images ? { images: msg.images } : {}),
            };
          }
          return base;
        }),
        tools: tools.map((tool) => ({
          type: tool.type,
          function: {
            name: tool.function.name,
            description: tool.function.description,
            parameters: tool.function.parameters,
          },
        })),
        parallelToolCalls: options?.parallelToolCalls,
        promptCacheKey,
        stableLeadBreakpoints: options?.stableLeadBreakpoints,
        ...(options?.oneShot ? { oneShot: true } : {}),
        ...(options?.stableSystem
          ? { stableSystem: options.stableSystem }
          : {}),
        ...(options?.stableLead ? { stableLead: options.stableLead } : {}),
        ...(options?.stableLeadEnd
          ? { stableLeadEnd: options.stableLeadEnd }
          : {}),
      }),
      apiMode,
      ...resilience,
      modelProgressIdleTimeoutMs: resolveModelProgressIdleTimeoutMs({
        reasoningSummary: streamingEnabled,
        idleTimeoutMs: resilience.idleTimeoutMs,
      }),
      ...(options?.reasoningTask === "search"
        ? {
            idleTimeoutMs:
              resilience.idleTimeoutMs ?? SEARCH_SOCKET_IDLE_TIMEOUT_MS,
            modelProgressIdleTimeoutMs: resolveModelProgressIdleTimeoutMs({
              reasoningSummary: streamingEnabled,
              idleTimeoutMs: resilience.idleTimeoutMs,
              modelProgressIdleTimeoutMs:
                validatedOptions.searchModelProgressIdleTimeoutMs,
            }),
          }
        : {}),
      signal: options?.signal,
      onStreamEvent: options?.onStreamEvent,
      connection: options?.connection,
      onEvent: (event) => {
        if (event.type === "attempt_started")
          options?.onRequestAttempt?.({
            attempt: event.attempt,
          });
      },
    });

    const choice = payload.choices?.[0];
    const message = choice?.message;

    // All three protocols reuse prompt prefixes. Editing an earlier tool
    // result makes the provider read everything after the edit again.
    const result: ChatWithToolsResult = { appendOnlyHistory: true };

    if (message?.content) {
      result.content = message.content;
    }
    if (message?.reasoning_content) {
      result.continuation = {
        kind: "reasoning_content",
        route: continuationRoute,
        text: message.reasoning_content,
      };
    }
    if (message?.anthropic_content?.length) {
      // Thinking blocks (with their signatures) go back unchanged on the
      // next turn; the API reads them only in the conversation that made them.
      result.continuation = {
        kind: "message_content",
        route: continuationRoute,
        text: JSON.stringify(message.anthropic_content),
      };
    }
    if (choice?.finish_reason) {
      result.finishReason = choice.finish_reason;
    }
    if (payload.usage) {
      result.usage = normalizeModelUsage(payload.usage);
    }

    if (Array.isArray(message?.tool_calls) && message.tool_calls.length > 0) {
      const toolCalls = message.tool_calls.flatMap((toolCall) => {
        if (
          toolCall?.type !== "function" ||
          typeof toolCall.id !== "string" ||
          !toolCall.function ||
          typeof toolCall.function.name !== "string" ||
          typeof toolCall.function.arguments !== "string"
        ) {
          return [];
        }

        // A model can recall a tool from an earlier chat turn even when
        // a lazy catalog no longer offers it. Preserve the call so the
        // runtime can validate it or return an unknown-tool result;
        // silently discarding it looks like a provider outage.

        return [
          {
            id: toolCall.id,
            type: "function" as const,
            function: {
              name: toolCall.function.name,
              arguments: toolCall.function.arguments,
            },
          },
        ];
      });

      if (toolCalls.length > 0) {
        result.toolCalls = toolCalls;
      }
    }

    return result;
  } catch (error) {
    if (options?.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    throw normalizeTimeoutLikeError(error, timeoutMs);
  }
}
