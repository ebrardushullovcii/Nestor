import type {
  BetaMessage,
  BetaUsage,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { ModelOutputLimitError } from "@nestor/agent-runtime";
import type {
  ChatCompletionsPayload,
  ModelUsagePayload,
} from "../transport/model-protocol-payloads";

export class ModelRefusalError extends Error {
  readonly category: string | null;

  constructor(category: string | null, explanation: string | null) {
    super(
      `The AI declined this request${category ? ` (${category})` : ""}${explanation ? `: ${explanation}` : "."}`,
    );
    this.name = "ModelRefusalError";
    this.category = category;
  }
}

/** Anthropic's input excludes cache reads and writes; the app's input includes both. */
export function messagesUsagePayload(
  usage: Partial<BetaUsage> | null | undefined,
): ModelUsagePayload & { cache_creation_input_tokens?: number } {
  if (!usage) return {};
  const read = usage.cache_read_input_tokens ?? 0;
  const write = usage.cache_creation_input_tokens ?? 0;
  return {
    ...(typeof usage.input_tokens === "number"
      ? { prompt_tokens: usage.input_tokens + read + write }
      : {}),
    ...(typeof usage.output_tokens === "number"
      ? { completion_tokens: usage.output_tokens }
      : {}),
    prompt_tokens_details: { cached_tokens: read },
    cache_creation_input_tokens: write,
    ...(usage.output_tokens_details
      ? {
          completion_tokens_details: {
            reasoning_tokens: usage.output_tokens_details.thinking_tokens,
          },
        }
      : {}),
  };
}

const UNPAIRED_BEFORE_FALLBACK = new Set([
  "thinking",
  "redacted_thinking",
  "tool_use",
  "server_tool_use",
]);

/**
 * Normalizes a final Messages response. After a mid-output fallback only the
 * blocks the API accepts back are kept: the declined model's thinking and
 * tool calls before the last `fallback` block are omitted, the block stays.
 */
export function normalizeMessagesResponse(
  message: BetaMessage,
): ChatCompletionsPayload {
  if (message.stop_reason === "refusal") {
    throw new ModelRefusalError(
      message.stop_details?.category ?? null,
      message.stop_details?.explanation ?? null,
    );
  }
  if (message.stop_reason === "max_tokens")
    throw new ModelOutputLimitError("max_tokens");
  if (message.stop_reason === "model_context_window_exceeded")
    throw new Error(
      "The AI service returned an incomplete response: model context window exceeded",
    );
  const boundary = message.content.findLastIndex(
    (block) => block.type === "fallback",
  );
  const replay = message.content.filter(
    (block, index) =>
      index >= boundary || !UNPAIRED_BEFORE_FALLBACK.has(block.type),
  );
  const text = message.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("");
  const toolCalls = message.content.flatMap((block, index) =>
    block.type === "tool_use" && index > boundary
      ? [
          {
            id: block.id,
            type: "function",
            function: {
              name: block.name,
              arguments: JSON.stringify(block.input ?? {}),
            },
          },
        ]
      : [],
  );
  return {
    choices: [
      {
        message: {
          ...(text ? { content: text } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
          anthropic_content: replay,
        },
        finish_reason:
          message.stop_reason === "tool_use"
            ? "tool_calls"
            : message.stop_reason === "end_turn"
              ? "stop"
              : (message.stop_reason ?? "stop"),
      },
    ],
    usage: messagesUsagePayload(message.usage),
  };
}
