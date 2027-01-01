import type { ModelRequestUsage } from "@nestor/contracts";
import type { LanguageModelUsage } from "ai";
import type { SdkModel } from "./asked-again";
import {
  buildModelRequestHeaders,
  openAiPromptCacheKey,
} from "../model-requests/model-request-identity";
import {
  emitModelUsageEvent,
  recordModelRequestUsage,
} from "../model-requests/model-usage-scope";
import type { ModelApiMode } from "../provider-routing/default-model-route";

/** Who to call and how: the catalog's format and address for the model, and the person's key. */
export interface LiveSdkConnection {
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiMode: ModelApiMode;
  /** The catalog says it thinks before answering. */
  readonly reasoning?: boolean | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

/** The SDKs take the API root with `/v1`; saved addresses sometimes name the endpoint itself. */
function sdkBaseUrl(url: string) {
  return url
    .replace(/\/+$/u, "")
    .replace(/\/(?:messages|responses|chat\/completions)$/u, "");
}

/** Headers beyond sign-in, such as OpenCode's session id; the SDK sets key and content type itself. */
function extraHeaders(connection: LiveSdkConnection, conversationKey: string) {
  const all = buildModelRequestHeaders({
    apiKey: connection.apiKey,
    baseUrl: connection.baseUrl,
    conversationKey,
  });
  return Object.fromEntries(
    Object.entries(all).filter(
      ([name]) => !/^(authorization|x-api-key|content-type)$/iu.test(name),
    ),
  );
}

/**
 * The AI SDK provider for the model's request format, loaded on first use so
 * the app starts without it. Anthropic's format for Claude, OpenAI's
 * Responses for OpenAI, and Chat Completions for everything else.
 */
export async function sdkLanguageModel(
  connection: LiveSdkConnection,
  conversationKey: string,
): Promise<SdkModel> {
  const settings = {
    apiKey: connection.apiKey,
    baseURL: sdkBaseUrl(connection.baseUrl),
    headers: extraHeaders(connection, conversationKey),
    ...(connection.fetchImpl ? { fetch: connection.fetchImpl } : {}),
  };
  if (connection.apiMode === "messages") {
    const { createAnthropic } = await import("@ai-sdk/anthropic");
    return createAnthropic(settings)(connection.model);
  }
  if (connection.apiMode === "responses") {
    const { createOpenAI } = await import("@ai-sdk/openai");
    return createOpenAI(settings).responses(connection.model);
  }
  const { createOpenAICompatible } = await import("@ai-sdk/openai-compatible");
  return createOpenAICompatible({
    ...settings,
    name: "live",
    includeUsage: true,
  })(connection.model);
}

/**
 * Per-provider options: Anthropic caches the growing prompt; OpenAI keys the
 * cache to the call. The OpenAI package only sends an effort for model names
 * it knows, so a model the catalog marks as reasoning is flagged as one, with
 * a plain system message and nothing stored, as Nestor sent before.
 */
export function sdkProviderOptions(
  connection: LiveSdkConnection,
  conversationKey: string,
) {
  if (connection.apiMode === "messages")
    return { anthropic: { cacheControl: { type: "ephemeral" as const } } };
  const promptCacheKey = openAiPromptCacheKey(
    connection.baseUrl,
    connection.apiMode,
    conversationKey,
  );
  const reasoning =
    connection.apiMode === "responses" && connection.reasoning
      ? {
          forceReasoning: true,
          systemMessageMode: "system" as const,
          store: false,
        }
      : {};
  const openai = {
    ...(promptCacheKey ? { promptCacheKey } : {}),
    ...reasoning,
  };
  return Object.keys(openai).length ? { openai } : {};
}

function tokenCounts(usage: LanguageModelUsage | undefined) {
  const written = usage?.inputTokenDetails.cacheWriteTokens;
  return {
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    cachedInputTokens: usage?.inputTokenDetails.cacheReadTokens ?? 0,
    reasoningTokens: usage?.outputTokenDetails.reasoningTokens ?? 0,
    ...(written ? { cacheWriteInputTokens: written } : {}),
  };
}

/** One request's tokens, recorded the same way as every other model call in the app. */
export function recordSdkUsage(input: {
  connection: LiveSdkConnection;
  reasoningEffort: string;
  startedAt: Date;
  usage: LanguageModelUsage | undefined;
  outcome: ModelRequestUsage["outcome"];
  httpStatus?: number | undefined;
}) {
  const failed = input.outcome === "failed";
  const event: ModelRequestUsage = {
    requestId: crypto.randomUUID(),
    startedAt: input.startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    provider: new URL(input.connection.baseUrl).origin,
    model: input.connection.model,
    purpose: "live_assistant_answer",
    attempt: 0,
    reasoningEffort: input.reasoningEffort,
    outcome: input.outcome,
    ...tokenCounts(input.usage),
    ...(input.httpStatus ? { httpStatus: input.httpStatus } : {}),
    ...(failed
      ? { failureKind: input.httpStatus ? "http_status" : "other" }
      : {}),
  };
  recordModelRequestUsage(event);
  emitModelUsageEvent(event);
  console.info("[AI usage]", JSON.stringify(event));
}
