import type {
  ChatCompletionsPayload,
  ModelUsagePayload,
} from "../openai-compatible-transport";
import type { ModelStreamEvent } from "./model-request-options";
import { isRecord } from "./model-request-errors";

export type ToolCallAccumulator = {
  id: string;
  name: string;
  arguments: string;
};

/**
 * Folds one Chat Completions stream chunk into the running message. Tool
 * calls stream as fragments keyed by `index`; arguments arrive in pieces.
 */
export interface ChatStreamState {
  content: string;
  reasoningContent: string;
  toolCalls: Map<number, ToolCallAccumulator>;
  finished: boolean;
  finishReason: string | null;
  usage: Record<string, unknown> | null;
}

export function foldChatCompletionsChunk(
  chunk: unknown,
  state: ChatStreamState,
  emit?: (event: ModelStreamEvent) => void,
): void {
  if (!isRecord(chunk)) {
    return;
  }
  // With `stream_options.include_usage` the usage arrives on a final chunk
  // whose choices are empty.
  if (isRecord(chunk.usage)) {
    state.usage = chunk.usage;
  }
  const choices: unknown[] = Array.isArray(chunk.choices)
    ? (chunk.choices as unknown[])
    : [];
  const choice = choices[0];
  if (!isRecord(choice)) {
    return;
  }
  const delta = isRecord(choice.delta) ? choice.delta : null;
  if (delta) {
    if (typeof delta.content === "string") {
      state.content += delta.content;
      if (delta.content) emit?.({ type: "text_delta", text: delta.content });
    }
    // DeepSeek thinking mode streams its reasoning separately. It is private
    // continuation for later tool turns, never shown to the person. Other
    // OpenAI-compatible gateways may stream reasoning under `reasoning` or
    // `reasoning_text`.
    if (typeof delta.reasoning_content === "string") {
      state.reasoningContent += delta.reasoning_content;
      if (delta.reasoning_content) {
        emit?.({ type: "reasoning_delta", text: delta.reasoning_content });
      }
    } else if (typeof delta.reasoning === "string" && delta.reasoning) {
      emit?.({ type: "reasoning_delta", text: delta.reasoning });
    } else if (
      typeof delta.reasoning_text === "string" &&
      delta.reasoning_text
    ) {
      emit?.({ type: "reasoning_delta", text: delta.reasoning_text });
    }
    const toolCalls: unknown[] = Array.isArray(delta.tool_calls)
      ? (delta.tool_calls as unknown[])
      : [];
    toolCalls.forEach((fragment, position) => {
      if (!isRecord(fragment)) {
        return;
      }
      const index =
        typeof fragment.index === "number" ? fragment.index : position;
      const entry = state.toolCalls.get(index) ?? {
        id: "",
        name: "",
        arguments: "",
      };
      if (typeof fragment.id === "string" && fragment.id) {
        entry.id = fragment.id;
      }
      const fn = isRecord(fragment.function) ? fragment.function : null;
      if (fn) {
        if (typeof fn.name === "string" && fn.name) {
          if (!entry.name.trim() && fn.name.trim()) {
            emit?.({ type: "tool_call_started", index, name: fn.name });
          }
          entry.name = fn.name;
        }
        if (typeof fn.arguments === "string") {
          entry.arguments += fn.arguments;
          if (NON_WHITESPACE_RE.test(fn.arguments))
            emit?.({ type: "tool_call_delta", index });
        }
      }
      state.toolCalls.set(index, entry);
    });
  }
  // Some gateways send the whole message on the final chunk instead of deltas.
  const message = isRecord(choice.message) ? choice.message : null;
  if (message && !delta) {
    if (typeof message.content === "string") {
      state.content += message.content;
    }
    if (typeof message.reasoning_content === "string") {
      state.reasoningContent += message.reasoning_content;
    }
    const toolCalls: unknown[] = Array.isArray(message.tool_calls)
      ? (message.tool_calls as unknown[])
      : [];
    toolCalls.forEach((call, position) => {
      if (!isRecord(call)) {
        return;
      }
      const fn = isRecord(call.function) ? call.function : null;
      state.toolCalls.set(position, {
        id: typeof call.id === "string" ? call.id : "",
        name: fn && typeof fn.name === "string" ? fn.name : "",
        arguments: fn && typeof fn.arguments === "string" ? fn.arguments : "",
      });
    });
  }
  if (typeof choice.finish_reason === "string" && choice.finish_reason) {
    state.finished = true;
    state.finishReason = choice.finish_reason;
  }
}

export function buildChatPayloadFromStream(
  state: ChatStreamState,
): ChatCompletionsPayload {
  const toolCalls = [...state.toolCalls.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([, call]) => ({
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: call.arguments },
    }))
    .filter((call) => call.id && call.function.name);
  return {
    choices: [
      {
        message: {
          ...(state.content ? { content: state.content } : {}),
          ...(state.reasoningContent
            ? { reasoning_content: state.reasoningContent }
            : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        ...(state.finishReason ? { finish_reason: state.finishReason } : {}),
      },
    ],
    ...(state.usage ? { usage: state.usage as ModelUsagePayload } : {}),
  };
}

export const NON_WHITESPACE_RE = /\S/;
