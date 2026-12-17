import {
  buildModelRequestHeaders,
  openAiPromptCacheKey,
} from "../model-request-identity";
import { performModelRequest } from "../model-request-transport";
import {
  buildModelRequestBody,
  buildModelUrl,
  type CompatibleMessage,
  type ModelApiMode,
  type ModelReasoningEffort,
} from "../openai-compatible-transport";

/** Where Live Assistant's answers come from: its own settings plus a key. */
interface LiveAnswerRoute {
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiMode: ModelApiMode;
  readonly reasoningEffort: ModelReasoningEffort;
  readonly fetchImpl?: typeof fetch | undefined;
}

interface LiveAnswerImage {
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface LiveAnswerMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly images?: readonly LiveAnswerImage[] | undefined;
}

interface LiveAnswerRequest {
  readonly conversationKey: string;
  readonly system: string;
  readonly messages: readonly LiveAnswerMessage[];
  readonly signal: AbortSignal;
  /** Text as it streams in; `restart` drops what came before (a retried attempt). */
  readonly onText: (text: string, restart: boolean) => void;
}

/** One streamed answer per call; the caller owns cancellation. */
export interface LiveAnswerModel {
  readonly model: string;
  readonly reasoningEffort: string;
  answer(request: LiveAnswerRequest): Promise<string>;
}

function toCompatibleMessage(message: LiveAnswerMessage): CompatibleMessage {
  const images = (message.images ?? []).map((image) => ({
    label: image.name,
    dataUrl: `data:${image.mimeType};base64,${Buffer.from(image.bytes.buffer, image.bytes.byteOffset, image.bytes.byteLength).toString("base64")}`,
  }));
  return images.length > 0
    ? { role: message.role, content: message.text, images }
    : { role: message.role, content: message.text };
}

function payloadText(content: unknown): string {
  return typeof content === "string" ? content : "";
}

export function createLiveAnswerModel(route: LiveAnswerRoute): LiveAnswerModel {
  async function answer(request: LiveAnswerRequest): Promise<string> {
    let streamed = "";
    const payload = await performModelRequest({
      purpose: "live_assistant_answer",
      url: buildModelUrl(route.baseUrl, route.apiMode),
      headers: buildModelRequestHeaders({
        apiKey: route.apiKey,
        baseUrl: route.baseUrl,
        conversationKey: request.conversationKey,
      }),
      body: buildModelRequestBody({
        apiMode: route.apiMode,
        model: route.model,
        promptCacheKey: openAiPromptCacheKey(
          route.baseUrl,
          route.apiMode,
          request.conversationKey,
        ),
        reasoningEffort: route.reasoningEffort,
        messages: [
          { role: "system", content: request.system },
          ...request.messages.map(toCompatibleMessage),
        ],
      }),
      apiMode: route.apiMode,
      signal: request.signal,
      fetchImpl: route.fetchImpl,
      onStreamEvent(event) {
        if (event.type === "attempt_started" && streamed.length > 0) {
          streamed = "";
          request.onText("", true);
        }
        if (event.type !== "text_delta") return;
        streamed += event.text;
        request.onText(event.text, false);
      },
    });
    const final = payloadText(payload.choices?.[0]?.message?.content);
    return streamed.length > 0 ? streamed : final.trim();
  }
  return {
    model: route.model,
    reasoningEffort: route.reasoningEffort,
    answer,
  };
}
