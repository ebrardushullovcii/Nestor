import { type ModelApiMode } from "../provider-routing/default-model-route";
import { normalizeModelPayload } from "./model-payload-normalization";
import type { ModelStreamEvent } from "./model-request-options";
import {
  ModelStreamIncompleteError,
  createAbortError,
  reportedError,
  isRecord,
  readErrorMessage,
  rejectIncompleteOutput,
} from "./model-request-errors";
import {
  type ToolCallAccumulator,
  type ChatStreamState,
  foldChatCompletionsChunk,
  NON_WHITESPACE_RE,
  buildChatPayloadFromStream,
} from "./chat-stream-folding";
import type {
  ChatCompletionsPayload,
  ResponsesPayload,
} from "./model-protocol-payloads";

/**
 * Reads a server-sent-event body to completion and returns the normalized
 * payload. The transport sees raw bytes separately from model progress.
 */
export async function readStreamedPayload(
  response: Response,
  apiMode: ModelApiMode,
  onBytes: (chunk: Uint8Array) => void,
  signal: AbortSignal,
  emit?: (event: ModelStreamEvent) => void,
  observeUsage?: (payload: unknown) => void,
  observeTracePayload?: (payload: unknown) => void,
): Promise<ChatCompletionsPayload> {
  const body = response.body;
  if (!body) {
    throw new ModelStreamIncompleteError("empty body");
  }
  const reader = body.getReader();
  const cancelOnAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", cancelOnAbort, { once: true });
  if (signal.aborted) cancelOnAbort();
  const decoder = new TextDecoder();
  let buffered = "";
  let dataLines: string[] = [];
  let sawDone = false;
  let reachedEof = false;
  const chat: ChatStreamState = {
    content: "",
    reasoningContent: "",
    toolCalls: new Map<number, ToolCallAccumulator>(),
    finished: false,
    finishReason: null,
    usage: null,
  };
  const responses: {
    completed: ResponsesPayload | null;
    text: string;
    toolCalls: Array<{ call_id: string; name: string; arguments: string }>;
  } = { completed: null, text: "", toolCalls: [] };

  const handleEvent = (data: string) => {
    if (data === "[DONE]") {
      sawDone = true;
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      // A complete data event was lost. Even a later [DONE] cannot make
      // the accumulated text or tool arguments safe to release.
      throw new ModelStreamIncompleteError("malformed JSON in stream event");
    }
    observeUsage?.(parsed);
    const errorMessage = readErrorMessage(parsed);
    if (errorMessage && isRecord(parsed) && parsed.type !== "response.failed") {
      throw reportedError(errorMessage);
    }
    if (apiMode === "chat_completions") {
      foldChatCompletionsChunk(parsed, chat, emit);
      return;
    }
    if (!isRecord(parsed)) {
      return;
    }
    const type = typeof parsed.type === "string" ? parsed.type : "";
    if (type === "error") {
      throw reportedError(
        (typeof parsed.message === "string" && parsed.message) ||
          "The AI service reported an error while streaming.",
      );
    }
    if (type === "response.failed") {
      const failure = isRecord(parsed.response) ? parsed.response : null;
      throw reportedError(
        (failure && readErrorMessage(failure)) ??
          "The AI service reported a failed response.",
      );
    }
    if (
      type === "response.completed" ||
      type === "response.done" ||
      type === "response.incomplete"
    ) {
      if (type === "response.incomplete") {
        rejectIncompleteOutput(
          {
            ...(isRecord(parsed.response) ? parsed.response : {}),
            status: "incomplete",
          },
          "responses",
        );
      }
      if (parsed.response !== undefined && !isRecord(parsed.response)) {
        throw new ModelStreamIncompleteError("malformed completed response");
      }
      rejectIncompleteOutput(parsed.response, "responses");
      if (isRecord(parsed.response)) {
        responses.completed = parsed.response as ResponsesPayload;
      }
      sawDone = true;
      return;
    }
    if (
      type === "response.output_text.delta" &&
      typeof parsed.delta === "string"
    ) {
      responses.text += parsed.delta;
      if (parsed.delta) emit?.({ type: "text_delta", text: parsed.delta });
      return;
    }
    if (
      type === "response.output_item.added" &&
      isRecord(parsed.item) &&
      parsed.item.type === "function_call" &&
      typeof parsed.item.name === "string"
    ) {
      emit?.({
        type: "tool_call_started",
        index:
          typeof parsed.output_index === "number" ? parsed.output_index : 0,
        name: parsed.item.name,
      });
      return;
    }
    if (
      type === "response.function_call_arguments.delta" &&
      typeof parsed.delta === "string" &&
      NON_WHITESPACE_RE.test(parsed.delta)
    ) {
      emit?.({
        type: "tool_call_delta",
        index:
          typeof parsed.output_index === "number" ? parsed.output_index : 0,
      });
      return;
    }
    if (
      type.startsWith("response.reasoning") &&
      type.endsWith(".delta") &&
      typeof parsed.delta === "string" &&
      parsed.delta
    ) {
      emit?.({ type: "reasoning_delta", text: parsed.delta });
      return;
    }
    if (type === "response.output_item.done" && isRecord(parsed.item)) {
      const item = parsed.item;
      if (
        item.type === "function_call" &&
        typeof item.call_id === "string" &&
        typeof item.name === "string" &&
        typeof item.arguments === "string"
      ) {
        responses.toolCalls.push({
          call_id: item.call_id,
          name: item.name,
          arguments: item.arguments,
        });
      }
    }
  };

  const flushEvent = () => {
    if (dataLines.length === 0) {
      return;
    }
    const data = dataLines.join("\n").trim();
    dataLines = [];
    if (data) {
      handleEvent(data);
    }
  };

  const consumeLine = (rawLine: string) => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "") {
      flushEvent();
      return;
    }
    if (line.startsWith(":")) {
      return; // keepalive / heartbeat comment
    }
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).replace(/^ /, ""));
    }
    // `event:` and `id:` lines carry nothing the parsers above need.
  };

  try {
    while (!sawDone) {
      const { value, done } = await reader.read();
      if (done) {
        reachedEof = true;
        break;
      }
      onBytes(value);
      buffered += decoder.decode(value, { stream: true });
      let lineStart = 0;
      let newlineIndex = buffered.indexOf("\n", lineStart);
      while (newlineIndex >= 0 && !sawDone) {
        consumeLine(buffered.slice(lineStart, newlineIndex));
        lineStart = newlineIndex + 1;
        newlineIndex = buffered.indexOf("\n", lineStart);
      }
      if (lineStart > 0) {
        buffered =
          lineStart >= buffered.length ? "" : buffered.slice(lineStart);
      }
    }
    if (sawDone && !reachedEof && !signal.aborted) {
      // If the server already delivered EOF right after [DONE] / completion,
      // consume it in one non-blocking microtask so undici returns the socket
      // to its HTTP keep-alive pool instead of aborting the TCP/TLS connection.
      const pending = Symbol("pending");
      const probe = reader.read();
      const settled = await Promise.race([probe, Promise.resolve(pending)]);
      if (settled !== pending && settled.done) {
        reachedEof = true;
      } else {
        void probe.catch(() => undefined);
      }
    }
    if (!sawDone) {
      buffered += decoder.decode();
      if (buffered) {
        consumeLine(buffered);
      }
      flushEvent();
    }
  } catch (error) {
    if (apiMode === "chat_completions")
      observeTracePayload?.(buildChatPayloadFromStream(chat));
    else
      observeTracePayload?.({
        output_text: responses.text,
        output: responses.toolCalls,
      });
    throw error;
  } finally {
    signal.removeEventListener("abort", cancelOnAbort);
    // A protocol completion marker ends the response, even when a gateway
    // keeps the connection open. Cancel that body (and bodies rejected by
    // the parser) without waiting for network EOF or cancellation to settle.
    if (!reachedEof) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }

  if (signal.aborted) {
    if (apiMode === "chat_completions")
      observeTracePayload?.(buildChatPayloadFromStream(chat));
    else
      observeTracePayload?.({
        output_text: responses.text,
        output: responses.toolCalls,
      });
    // A cancelled reader ends with `done`; never hand back a truncated
    // message as if it were the model's answer.
    throw createAbortError();
  }

  if (apiMode === "chat_completions") {
    if (!sawDone && !chat.finished) {
      // Partial text can be valid JSON too. Require completion before
      // releasing either text or tool calls (ADR 0020).
      throw new ModelStreamIncompleteError("no completion marker arrived");
    }
    const payload = buildChatPayloadFromStream(chat);
    // A truncated Chat answer may send usage after its finish_reason chunk.
    // Reject the answer only after the terminal usage has been collected.
    observeTracePayload?.(payload);
    rejectIncompleteOutput(payload, "chat_completions");
    return payload;
  }

  if (responses.completed) {
    return normalizeModelPayload(responses.completed, "responses");
  }
  if (sawDone && (responses.text || responses.toolCalls.length > 0)) {
    return normalizeModelPayload(
      {
        output_text: responses.text,
        output: responses.toolCalls.map((call) => ({
          type: "function_call",
          call_id: call.call_id,
          name: call.name,
          arguments: call.arguments,
        })),
      },
      "responses",
    );
  }
  throw new ModelStreamIncompleteError("no completed response arrived");
}

export async function readTextWithActivity(
  response: Response,
  onBytes: (chunk: Uint8Array) => void,
  signal: AbortSignal,
): Promise<string> {
  const body = response.body;
  if (!body) {
    return "";
  }
  const reader = body.getReader();
  const cancelOnAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", cancelOnAbort, { once: true });
  if (signal.aborted) cancelOnAbort();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      onBytes(value);
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    signal.removeEventListener("abort", cancelOnAbort);
    reader.releaseLock();
  }
  if (signal.aborted) {
    throw createAbortError();
  }
  return text;
}

export function isEventStream(response: Response): boolean {
  return (response.headers.get("content-type") ?? "")
    .toLowerCase()
    .includes("text/event-stream");
}
