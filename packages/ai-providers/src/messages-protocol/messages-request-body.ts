import type {
  BetaContentBlockParam,
  BetaMessageParam,
  BetaTextBlockParam,
  BetaToolResultBlockParam,
  MessageCreateParamsStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { modelOutputLimit } from "../transport/model-output-limit";
import { splitPromptCachePrefix } from "../transport/prompt-cache-prefix";
import type { ModelReasoningEffort } from "../provider-routing/default-model-route";
import type {
  CompatibleMessage,
  CompatibleTool,
} from "../transport/model-protocol-payloads";
import {
  textBlocks,
  cachedText,
  userContentBlocks,
  imageInputBlocks,
  contentText,
  assistantContentBlocks,
} from "./messages-content";
import {
  cachedTransformJSONSchema,
  messagesToolInputSchema,
} from "./messages-tool-schema";
import { ANTHROPIC_MESSAGES_BETAS } from "./messages-streaming";

/**
 * Anthropic requires `max_tokens`. Send each model's published output limit
 * (https://platform.claude.com/docs/en/about-claude/models), thinking
 * included; an unlisted Claude route gets the SDK's streaming default.
 */
const MESSAGES_OUTPUT_LIMITS: Readonly<Record<string, number>> = {
  "claude-opus-5-5": 128_000,
  "claude-opus-5": 128_000,
  "claude-sonnet-5-5": 128_000,
  "claude-fable-5-2": 128_000,
  "claude-haiku-5-5": 128_000,
};

const DEFAULT_MESSAGES_MAX_TOKENS = 64_000;

/** Messages has no `none` effort; its lowest is `low`. */
function messagesEffort(
  effort: ModelReasoningEffort | undefined,
): "low" | "medium" | "high" | "xhigh" | "max" | undefined {
  if (!effort) return undefined;
  return effort === "none" ? "low" : effort;
}

type BuiltMessage =
  | { role: "user" | "assistant"; content: BetaContentBlockParam[] }
  | { role: "system"; content: string };

function appendUserBlocks(
  messages: BuiltMessage[],
  blocks: BetaContentBlockParam[],
): void {
  if (blocks.length === 0) return;
  const last = messages.at(-1);
  if (last?.role === "user") last.content.push(...blocks);
  else messages.push({ role: "user", content: [...blocks] });
}

/**
 * Builds a Messages request from the app's message list. Leading system
 * messages become the top-level `system`; tool replies become `tool_result`
 * blocks in one user message, with their screenshots inside the result.
 */
export function buildMessagesRequestBody(input: {
  model: string;
  reasoningEffort?: ModelReasoningEffort | undefined;
  messages: readonly CompatibleMessage[];
  jsonSchema?: { name: string; schema: Record<string, unknown> } | undefined;
  tools?: readonly CompatibleTool[];
  parallelToolCalls?: boolean | undefined;
  /**
   * The answer to this request usually ends its work, even when it is offered
   * a tool. Only its stable lead is cached: tools, system and every message
   * before the last, never the per-call material at its end.
   */
  oneShot?: boolean | undefined;
  stableSystem?: string | undefined;
  /**
   * Reusable text ahead of per-task data in the first user text block.
   * Conversations also cache the evolving turn.
   */
  stableLead?: string | undefined;
  /** A later reusable text block in the opening, after the stable lead. */
  stableLeadEnd?: string | undefined;
  stableLeadBreakpoints?: readonly string[] | undefined;
}): Record<string, unknown> {
  let leading = 0;
  while (input.messages[leading]?.role === "system") leading += 1;
  const system: BetaTextBlockParam[] = input.messages
    .slice(0, leading)
    .flatMap((message) => textBlocks(contentText(message.content)));
  const firstSystem = system[0];
  const stableSystem =
    firstSystem &&
    input.stableSystem &&
    splitPromptCachePrefix(firstSystem.text, input.stableSystem);
  if (stableSystem && stableSystem.cached.length) {
    system.splice(
      0,
      1,
      ...stableSystem.cached.map(cachedText),
      ...textBlocks(stableSystem.suffix),
    );
  } else {
    const lastSystem = system.at(-1);
    if (lastSystem) lastSystem.cache_control = { type: "ephemeral" };
  }

  const built: BuiltMessage[] = [];
  // The last block each message produced, so a message boundary is known
  // after consecutive user turns are joined.
  const endsOfMessages: BetaContentBlockParam[] = [];
  const noteEnd = (blocks: readonly BetaContentBlockParam[]) => {
    const last = blocks.at(-1);
    if (last) endsOfMessages.push(last);
  };
  for (const message of input.messages.slice(leading)) {
    if (message.role === "tool") {
      const result: BetaToolResultBlockParam = {
        type: "tool_result",
        tool_use_id: message.tool_call_id ?? "",
        content: [
          ...userContentBlocks(message.content),
          ...imageInputBlocks(message.images),
        ],
      };
      appendUserBlocks(built, [result]);
      noteEnd([result]);
      continue;
    }
    if (message.role === "user") {
      const blocks = [
        ...userContentBlocks(message.content),
        ...imageInputBlocks(message.images),
      ];
      appendUserBlocks(built, blocks);
      noteEnd(blocks);
      continue;
    }
    if (message.role === "assistant") {
      const content = assistantContentBlocks(message);
      if (content.length > 0) built.push({ role: "assistant", content });
      noteEnd(content);
      continue;
    }
    const text = contentText(message.content);
    if (text) built.push({ role: "system", content: text });
  }
  const tools = input.tools ?? [];
  // Where caching pays: a conversation's end is the next turn's prefix, so it
  // is written; a one-shot request's end is never read again, so only its
  // lead is (a cache write costs more than uncached input).
  const continuesConversation =
    built.some((message) => message.role === "assistant") ||
    (tools.length > 0 && input.oneShot !== true);
  const lead = continuesConversation ? undefined : endsOfMessages.at(-2);
  if (lead && lead.type !== "thinking" && lead.type !== "redacted_thinking")
    (lead as BetaTextBlockParam).cache_control = { type: "ephemeral" };
  const stableLead = input.stableLead ?? input.stableLeadBreakpoints?.[0];
  const first = built[0];
  const firstBlock = first?.role === "user" ? first.content[0] : undefined;
  if (
    continuesConversation &&
    stableLead &&
    first?.role === "user" &&
    firstBlock?.type === "text" &&
    firstBlock.text === stableLead
  ) {
    firstBlock.cache_control = { type: "ephemeral" };
    // This uses the remaining slot beside system, stableLead and the automatic turn breakpoint.
    const stableEnd = input.stableLeadEnd ?? input.stableLeadBreakpoints?.[1];
    const end = first.content.find(
      (block) =>
        block !== firstBlock &&
        block.type === "text" &&
        block.text === stableEnd,
    );
    if (end?.type === "text") end.cache_control = { type: "ephemeral" };
  }
  // Keep a split opening identical even when a tool turn adds more input.
  if (
    first?.role === "user" &&
    firstBlock?.type === "text" &&
    input.stableLead
  ) {
    const { cached, suffix } = splitPromptCachePrefix(
      firstBlock.text,
      input.stableLead,
      input.stableLeadEnd,
    );
    if (cached.length && suffix) {
      first.content.splice(
        0,
        1,
        ...cached.map(cachedText),
        ...textBlocks(suffix),
      );
    }
  }
  // A mid-conversation system message must follow a user turn and be last
  // or followed by an assistant turn; elsewhere it is said in a user turn.
  const messages: BetaMessageParam[] = [];
  built.forEach((message, index) => {
    if (message.role !== "system") {
      const last = messages.at(-1);
      if (message.role === "user" && last?.role === "user")
        (last.content as BetaContentBlockParam[]).push(...message.content);
      else messages.push({ role: message.role, content: [...message.content] });
      return;
    }
    const next = built[index + 1];
    if (
      messages.at(-1)?.role === "user" &&
      (next === undefined || next.role === "assistant")
    ) {
      messages.push({
        role: "system",
        content: message.content,
      } as unknown as BetaMessageParam);
      return;
    }
    const block: BetaTextBlockParam = { type: "text", text: message.content };
    const last = messages.at(-1);
    if (last?.role === "user")
      (last.content as BetaContentBlockParam[]).push(block);
    else messages.push({ role: "user", content: [block] });
  });

  const effort = messagesEffort(input.reasoningEffort);
  const body: Omit<MessageCreateParamsStreaming, "stream"> = {
    model: input.model,
    max_tokens:
      MESSAGES_OUTPUT_LIMITS[input.model] ??
      modelOutputLimit(input.model) ??
      DEFAULT_MESSAGES_MAX_TOKENS,
    betas: [...ANTHROPIC_MESSAGES_BETAS],
    fallbacks: "default",
    // Summaries keep a long thought visibly alive on the stream; display
    // changes what is returned, not what is thought or billed.
    thinking: {
      type: "adaptive",
      display: "summarized",
      block_binding: { prefix_mismatch_behavior: "drop_block" },
    },
    ...(effort || input.jsonSchema
      ? {
          output_config: {
            ...(effort ? { effort } : {}),
            ...(input.jsonSchema
              ? {
                  format: {
                    type: "json_schema" as const,
                    schema: cachedTransformJSONSchema(input.jsonSchema.schema),
                  },
                }
              : {}),
          },
        }
      : {}),
    ...(continuesConversation
      ? { cache_control: { type: "ephemeral" as const } }
      : {}),
    ...(system.length > 0 ? { system } : {}),
    messages,
    ...(tools.length > 0
      ? {
          tools: tools.map((tool) => ({
            name: tool.function.name,
            ...(tool.function.description
              ? { description: tool.function.description }
              : {}),
            input_schema: messagesToolInputSchema(tool.function.parameters),
          })),
          ...(input.parallelToolCalls === false
            ? {
                tool_choice: {
                  type: "auto" as const,
                  disable_parallel_tool_use: true,
                },
              }
            : {}),
        }
      : {}),
  };
  return body as unknown as Record<string, unknown>;
}
