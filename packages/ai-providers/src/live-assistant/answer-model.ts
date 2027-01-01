import type { ModelMessage } from "ai";
import type { AiProviderPresetId } from "@nestor/contracts";
import { resolveAssistantModelCapabilities } from "../provider-routing/assistant-model-route";
import {
  catalogContextWindow,
  type ModelCatalog,
} from "../model-catalog/model-catalog";
import type {
  ModelApiMode,
  ModelReasoningEffort,
} from "../provider-routing/default-model-route";
import { askedAgain } from "./asked-again";
import {
  LiveModelError,
  modelErrorStatus,
  modelFailure,
} from "./model-failure";
import {
  recordSdkUsage,
  sdkProviderOptions,
  sdkLanguageModel,
  type LiveSdkConnection,
} from "./sdk-model";

/** Where Live Assistant's answers come from: its own settings plus a key. */
interface LiveAnswerRoute {
  readonly apiKey: string;
  readonly baseUrl: string;
  /** The company's name, for when it refuses the key. */
  readonly provider?: string | undefined;
  readonly model: string;
  readonly apiMode: ModelApiMode;
  readonly reasoningEffort: ModelReasoningEffort;
  /** From the model catalog; models it does not know get 128k. */
  readonly contextWindowTokens?: number | undefined;
  /** The most it may write, from the catalog; unknown models get the provider's own limit. */
  readonly maxOutputTokens?: number | undefined;
  /** The catalog says it thinks before answering, so the effort is always sent. */
  readonly reasoning?: boolean | undefined;
  /** The catalog says it reads no pictures. */
  readonly textOnly?: boolean | undefined;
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
  readonly audio?: Uint8Array | undefined;
  readonly images?: readonly LiveAnswerImage[] | undefined;
}

interface LiveAnswerRequest {
  readonly conversationKey: string;
  readonly system: string;
  readonly messages: readonly LiveAnswerMessage[];
  readonly signal: AbortSignal;
  /** Text as it streams in; `restart` drops what came before (a retried attempt). */
  readonly onText: (text: string, restart: boolean) => void;
  /** Asked before a failed request goes out once more by itself. */
  readonly again?: (() => boolean) | undefined;
}

/** One streamed answer per call; the caller owns cancellation. */
export interface LiveAnswerModel {
  readonly audioInput?: boolean;
  readonly model: string;
  readonly reasoningEffort: string;
  /** Tokens the model accepts; unknown models get the conservative default. */
  readonly contextWindowTokens?: number;
  /** Known to read no pictures, so it isn't sent those of earlier questions. */
  readonly textOnly?: boolean | undefined;
  answer(request: LiveAnswerRequest): Promise<string>;
  /** Whether its address answers at all. Nothing of the call is sent. */
  readonly reachable?: () => Promise<boolean>;
}

function toSdkMessage(message: LiveAnswerMessage): ModelMessage {
  const images = message.images ?? [];
  if (message.role === "assistant" || (!message.audio && images.length === 0))
    return { role: message.role, content: message.text };
  return {
    role: "user",
    content: [
      { type: "text", text: message.text },
      ...(message.audio
        ? [
            {
              type: "file" as const,
              data: message.audio,
              mediaType: "audio/wav",
            },
          ]
        : []),
      ...images.map((image) => ({
        type: "image" as const,
        image: image.bytes,
        mediaType: image.mimeType,
      })),
    ],
  };
}

const REACH_MS = 3_000;

/** A stream can also end politely with half an answer, or with none. */
function checkEnd(
  text: string,
  end: { reason: string; raw: string | undefined } | undefined,
) {
  if (end?.reason === "content-filter") throw new LiveModelError("blocked");
  const stopped = !end || (/interrupted|other/u.test(end.reason) && !end.raw);
  if (text.trim() && stopped) throw new LiveModelError("dropped");
  if (!text.trim()) throw new LiveModelError(stopped ? "unreadable" : "empty");
}

const bareModel = (model: string) => model.slice(model.lastIndexOf("/") + 1);

/** The models.dev catalog's window; models it does not list get 128k, which current chat models accept. */
export function liveContextWindow(
  catalog: ModelCatalog,
  providerId: AiProviderPresetId,
  model: string,
) {
  return catalogContextWindow(catalog, providerId, model) ?? 128_000;
}

function answerTransport(
  connection: LiveSdkConnection,
  request: LiveAnswerRequest,
  audioInput: boolean,
): LiveSdkConnection {
  const voice = request.messages.some((message) => message.audio);
  if (voice && !audioInput)
    throw new Error("Choose GPT-6.3 Astra to send audio.");
  return voice
    ? { ...connection, apiMode: "responses", reasoning: true }
    : connection;
}

/**
 * Answers through the Vercel AI SDK, the library OpenCode uses: one provider
 * package per request format, so each provider's quirks (headers, caching,
 * effort) are handled where they are maintained. Usage is recorded like every
 * other model call.
 */
export function createLiveAnswerModel(route: LiveAnswerRoute): LiveAnswerModel {
  // Astra accepts inline sound on Responses, including through CLIProxy.
  // Keep existing text and picture requests on their configured transport.
  const audioInput =
    /^gpt-6\.3-astra(?:-\d{4}-\d{2}-\d{2})?$/u.test(bareModel(route.model)) &&
    route.apiMode !== "messages";
  const connection: LiveSdkConnection = route;
  async function answer(request: LiveAnswerRequest): Promise<string> {
    const transport = answerTransport(connection, request, audioInput);
    const { streamText } = await import("ai");
    const startedAt = new Date();
    let text = "";
    let usage;
    let end;
    try {
      const result = streamText({
        model: await askedAgain(
          await sdkLanguageModel(transport, request.conversationKey),
          request.again,
          transport !== connection,
        ),
        system: request.system,
        messages: request.messages.map(toSdkMessage),
        reasoning: route.reasoningEffort,
        providerOptions: sdkProviderOptions(transport, request.conversationKey),
        abortSignal: request.signal,
        // Its own log would write out the whole request: the call and the pictures.
        onError: () => undefined,
        ...(route.maxOutputTokens
          ? { maxOutputTokens: route.maxOutputTokens }
          : {}),
      });
      for await (const part of result.fullStream) {
        if (part.type === "error") throw part.error;
        if (part.type === "finish") {
          usage = part.totalUsage;
          end = { reason: part.finishReason, raw: part.rawFinishReason };
        }
        if (part.type !== "text-delta") continue;
        text += part.text;
        request.onText(part.text, false);
      }
      request.signal.throwIfAborted();
      checkEnd(text, end);
      recordSdkUsage({ ...meta(startedAt), usage, outcome: "completed" });
      return text.trim();
    } catch (error) {
      recordSdkUsage({
        ...meta(startedAt),
        usage,
        outcome: request.signal.aborted ? "cancelled" : "failed",
        httpStatus: modelErrorStatus(error),
      });
      if (request.signal.aborted) throw error;
      throw modelFailure(error, { ...route, partial: !!text.trim() });
    }
  }
  const meta = (startedAt: Date) => ({
    connection,
    reasoningEffort: route.reasoningEffort,
    startedAt,
  });
  return {
    audioInput,
    model: route.model,
    reasoningEffort: route.reasoningEffort,
    textOnly: route.textOnly,
    // Routers prefix the model with its maker ("meta/muse-ember-1.1").
    contextWindowTokens:
      route.contextWindowTokens ??
      resolveAssistantModelCapabilities({ model: bareModel(route.model) })
        .contextWindowTokens,
    answer,
    reachable: () =>
      (route.fetchImpl ?? fetch)(route.baseUrl, {
        method: "HEAD",
        signal: AbortSignal.timeout(REACH_MS),
      }).then(
        () => true,
        () => false,
      ),
  };
}
