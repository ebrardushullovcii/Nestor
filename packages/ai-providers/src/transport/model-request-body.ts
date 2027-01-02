import { modelOutputLimit } from "./model-output-limit";
import { buildMessagesRequestBody } from "../messages-protocol/messages-request-body";
import { modelToolInputSchema } from "./tool-input-schema";
import { splitPromptCachePrefix } from "./prompt-cache-prefix";
import type { ModelImageInput } from "@nestor/contracts";
import {
  DEFAULT_VISION_MODEL_REASONING_EFFORT,
  type ModelApiMode,
  type ModelReasoningEffort,
} from "../provider-routing/default-model-route";
import type {
  CompatibleMessage,
  CompatibleTool,
} from "./model-protocol-payloads";
import { extractContentString } from "./model-payload-normalization";

function toResponsesContent(rawContent: unknown): unknown {
  if (!Array.isArray(rawContent)) {
    return rawContent;
  }

  const content: unknown[] = [];
  for (const part of rawContent as unknown[]) {
    if (!part || typeof part !== "object") {
      continue;
    }

    if (
      "type" in part &&
      part.type === "text" &&
      "text" in part &&
      typeof part.text === "string"
    ) {
      content.push({ type: "input_text", text: part.text });
      continue;
    }

    if (
      "type" in part &&
      part.type === "image_url" &&
      "image_url" in part &&
      part.image_url &&
      typeof part.image_url === "object" &&
      "url" in part.image_url &&
      typeof part.image_url.url === "string"
    ) {
      content.push({
        type: "input_image",
        image_url: part.image_url.url,
        ...("detail" in part.image_url &&
        typeof part.image_url.detail === "string"
          ? { detail: part.image_url.detail }
          : {}),
      });
    }
  }

  return content;
}

function toResponsesInput(
  messages: readonly CompatibleMessage[],
  options?: {
    stableSystem?: string | undefined;
    stableLead?: string | undefined;
    stableLeadEnd?: string | undefined;
    stableLeadBreakpoints?: readonly string[] | undefined;
  },
): { items: unknown[]; hasBreakpoints: boolean } {
  let inOpening = true;
  let firstUser = true;
  let hasBreakpoints = false;
  const stableLeadBreakpointSet = options?.stableLeadBreakpoints?.length
    ? new Set(options.stableLeadBreakpoints)
    : null;
  const items = messages.flatMap((message) => {
    if (message.role === "assistant" || message.role === "tool")
      inOpening = false;
    if (message.role === "tool") {
      return message.tool_call_id
        ? [
            {
              type: "function_call_output",
              call_id: message.tool_call_id,
              output: extractContentString(message.content),
            },
          ]
        : [];
    }

    const items: unknown[] = [];
    const lead =
      inOpening && message.role === "system" && firstUser
        ? options?.stableSystem
        : inOpening && message.role === "user" && firstUser
          ? options?.stableLead
          : undefined;
    const next = message.role === "user" ? options?.stableLeadEnd : undefined;
    const text = typeof message.content === "string" ? message.content : "";
    const { cached, suffix } = splitPromptCachePrefix(
      text,
      inOpening && message.role === "user" && stableLeadBreakpointSet?.has(text)
        ? text
        : lead,
      next,
    );
    if (cached.length > 0) hasBreakpoints = true;
    if (message.role === "user") firstUser = false;
    const content = cached.length
      ? [
          ...cached.map((text) => ({
            type: "input_text",
            text,
            prompt_cache_breakpoint: { mode: "explicit" },
          })),
          ...(suffix ? [{ type: "input_text", text: suffix }] : []),
        ]
      : toResponsesContent(message.content);
    if (
      (typeof content === "string" && content.length > 0) ||
      (Array.isArray(content) && content.length > 0)
    ) {
      items.push({
        role:
          cached.length && message.role === "system"
            ? "developer"
            : message.role,
        content,
      });
    }

    for (const toolCall of message.tool_calls ?? []) {
      items.push({
        type: "function_call",
        call_id: toolCall.id,
        name: toolCall.function.name,
        arguments: toolCall.function.arguments,
      });
    }

    return items;
  });
  return { items, hasBreakpoints };
}

/** GPT-5.6 and later support explicit breakpoints on native Responses. */
function supportsResponsesCacheBreakpoints(model: string): boolean {
  const version = /^gpt-(\d+)(?:\.(\d+))?(?:-|$)/.exec(model);
  const major = Number(version?.[1]);
  return major > 5 || (major === 5 && Number(version?.[2]) >= 6);
}

export function buildModelRequestBody(input: {
  apiMode: ModelApiMode;
  model: string;
  reasoningEffort?: ModelReasoningEffort | undefined;
  /** Set only by callers whose model route supports sampling controls. */
  temperature?: number | undefined;
  messages: readonly CompatibleMessage[];
  jsonOutput?: boolean;
  /**
   * Responses and Messages; callers must verify strict schema support on a
   * Responses route.
   */
  jsonSchema?: { name: string; schema: Record<string, unknown> } | undefined;
  tools?: readonly CompatibleTool[];
  parallelToolCalls?: boolean | undefined;
  /**
   * Ask the Responses API for reasoning summaries. The text is ignored; the
   * summary events are what keep a streamed request visibly alive while the
   * model thinks for minutes (verified against OpenCode Go: one summary every
   * 4–15s, versus total silence without it).
   */
  reasoningSummary?: boolean | undefined;
  /** Chat Completions only: ask for a usage chunk at the end of a stream. */
  includeStreamUsage?: boolean | undefined;
  /** Messages only: cache the request's stable lead, not its end. */
  oneShot?: boolean | undefined;
  /** Exact reusable opening text in the leading system message. */
  stableSystem?: string | undefined;
  /** Exact reusable opening text in the first user message. */
  stableLead?: string | undefined;
  /** Exact reusable text immediately after stableLead. */
  stableLeadEnd?: string | undefined;
  /** Reusable user blocks in opening order, from least to most likely to change. */
  stableLeadBreakpoints?: readonly string[] | undefined;
  /** Native OpenAI Responses only: the opaque key for a shared prompt prefix. */
  promptCacheKey?: string | undefined;
}): Record<string, unknown> {
  if (input.apiMode === "messages") return buildMessagesRequestBody(input);
  // Complete every tool reply before attaching its images in a user message.
  // Chat Completions tool content is text; both APIs accept user image parts.
  const messages: CompatibleMessage[] = [];
  let images: ModelImageInput[] = [];
  for (const [index, message] of input.messages.entries()) {
    const { images: attached, ...textMessage } = message;
    messages.push(textMessage);
    images.push(...(attached ?? []));
    if (images.length && input.messages[index + 1]?.role !== "tool") {
      messages.push({
        role: "user",
        content: images.flatMap((image) => [
          { type: "text", text: image.label },
          {
            type: "image_url",
            image_url: { url: image.dataUrl, detail: "high" },
          },
        ]),
      });
      images = [];
    }
  }
  const maxOutputTokens = modelOutputLimit(input.model);
  if (input.apiMode === "chat_completions") {
    return {
      ...(input.includeStreamUsage
        ? { stream_options: { include_usage: true } }
        : {}),
      model: input.model,
      ...(input.promptCacheKey
        ? { prompt_cache_key: input.promptCacheKey }
        : {}),
      ...(input.temperature !== undefined
        ? { temperature: input.temperature }
        : !input.reasoningEffort
          ? { temperature: 0.2 }
          : {}),
      ...(input.reasoningEffort
        ? {
            reasoning_effort: input.reasoningEffort,
          }
        : {}),
      ...(input.jsonOutput ? { response_format: { type: "json_object" } } : {}),
      messages,
      ...(input.tools && input.tools.length > 0
        ? {
            tools: input.tools.map((tool) => ({
              ...tool,
              function: {
                ...tool.function,
                parameters: modelToolInputSchema(
                  input.model,
                  tool.function.parameters,
                ),
              },
            })),
            tool_choice: "auto",
            ...(input.parallelToolCalls === undefined
              ? {}
              : { parallel_tool_calls: input.parallelToolCalls }),
          }
        : {}),
      ...(typeof maxOutputTokens === "number"
        ? { max_tokens: maxOutputTokens }
        : {}),
    };
  }

  const cacheOptions =
    input.promptCacheKey &&
    supportsResponsesCacheBreakpoints(input.model) &&
    (input.stableSystem ||
      input.stableLead ||
      input.stableLeadBreakpoints?.length)
      ? input
      : undefined;
  const { items, hasBreakpoints } = toResponsesInput(messages, cacheOptions);
  const explicitOnly =
    input.oneShot &&
    messages.every(({ role }) => role === "system" || role === "user");
  return {
    model: input.model,
    store: false,
    ...(input.promptCacheKey ? { prompt_cache_key: input.promptCacheKey } : {}),
    // Write only the shared opening for a one-shot, and keep the implicit
    // turn checkpoint when the model needs tools or a follow-up.
    ...(hasBreakpoints
      ? {
          prompt_cache_options: {
            mode: explicitOnly ? "explicit" : "implicit",
          },
        }
      : {}),
    ...(input.temperature !== undefined
      ? { temperature: input.temperature }
      : {}),
    reasoning: {
      effort: input.reasoningEffort ?? DEFAULT_VISION_MODEL_REASONING_EFFORT,
      ...(input.reasoningSummary ? { summary: "auto" } : {}),
    },
    input: items,
    ...(input.jsonSchema
      ? {
          text: {
            format: { type: "json_schema", strict: true, ...input.jsonSchema },
          },
        }
      : input.jsonOutput
        ? { text: { format: { type: "json_object" } } }
        : {}),
    ...(input.tools && input.tools.length > 0
      ? {
          tools: input.tools.map((tool) => ({
            type: "function",
            name: tool.function.name,
            description: tool.function.description,
            parameters: modelToolInputSchema(
              input.model,
              tool.function.parameters,
            ),
          })),
          tool_choice: "auto",
          ...(input.parallelToolCalls === undefined
            ? {}
            : { parallel_tool_calls: input.parallelToolCalls }),
        }
      : {}),
    ...(typeof maxOutputTokens === "number"
      ? { max_output_tokens: maxOutputTokens }
      : {}),
  };
}
