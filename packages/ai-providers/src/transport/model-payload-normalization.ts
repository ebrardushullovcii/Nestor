import type { ModelApiMode } from "../provider-routing/default-model-route";
import type {
  ChatCompletionsPayload,
  ResponsesPayload,
} from "./model-protocol-payloads";

function isTextContentPart(value: unknown): value is { text: string } {
  return Boolean(
    value &&
    typeof value === "object" &&
    "text" in value &&
    typeof value.text === "string",
  );
}

export function extractContentString(rawContent: unknown): string {
  if (typeof rawContent === "string") {
    return rawContent;
  }

  if (Array.isArray(rawContent)) {
    return rawContent
      .flatMap((entry) => {
        if (typeof entry === "string") {
          return [entry];
        }
        if (isTextContentPart(entry)) {
          return [entry.text];
        }
        return [];
      })
      .join("\n");
  }

  return "";
}

function extractJsonString(rawContent: string): string {
  const fencedMatches = [
    ...rawContent.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi),
  ]
    .map((match) => match[1]?.trim())
    .filter((value): value is string => Boolean(value));

  for (const candidate of fencedMatches) {
    try {
      JSON.parse(candidate);
      return candidate;
    } catch {
      // Keep scanning fenced blocks until one parses as JSON.
    }
  }

  if (fencedMatches[0]) {
    return fencedMatches[0];
  }

  const firstBraceIndex = rawContent.indexOf("{");
  const firstBracketIndex = rawContent.indexOf("[");
  const startsWithArray =
    firstBracketIndex >= 0 &&
    (firstBraceIndex < 0 || firstBracketIndex < firstBraceIndex);

  if (startsWithArray) {
    const lastBracketIndex = rawContent.lastIndexOf("]");
    if (lastBracketIndex > firstBracketIndex) {
      return rawContent.slice(firstBracketIndex, lastBracketIndex + 1);
    }
  }

  const lastBraceIndex = rawContent.lastIndexOf("}");
  if (firstBraceIndex >= 0 && lastBraceIndex > firstBraceIndex) {
    return rawContent.slice(firstBraceIndex, lastBraceIndex + 1);
  }

  return rawContent.trim();
}

function normalizeResponsesPayload(
  payload: ResponsesPayload,
): ChatCompletionsPayload {
  const messages = payload.output?.filter((item) => item.type === "message");
  const answer =
    messages?.filter((item) => item.phase === "final_answer").at(-1) ??
    messages?.at(-1);
  const content =
    answer?.content
      ?.flatMap((part) => (typeof part.text === "string" ? [part.text] : []))
      .join("\n") ||
    payload.output_text?.trim() ||
    undefined;
  const toolCalls = payload.output?.flatMap((item) => {
    if (
      item.type !== "function_call" ||
      typeof item.call_id !== "string" ||
      typeof item.name !== "string" ||
      typeof item.arguments !== "string"
    ) {
      return [];
    }

    return [
      {
        id: item.call_id,
        type: "function",
        function: { name: item.name, arguments: item.arguments },
      },
    ];
  });

  return {
    choices: [
      {
        message: {
          ...(content ? { content } : {}),
          ...(toolCalls && toolCalls.length > 0
            ? { tool_calls: toolCalls }
            : {}),
        },
        ...(payload.status ? { finish_reason: payload.status } : {}),
      },
    ],
    ...(payload.usage
      ? {
          usage: {
            prompt_tokens: payload.usage.input_tokens,
            completion_tokens: payload.usage.output_tokens,
            prompt_tokens_details: {
              cached_tokens: payload.usage.input_tokens_details?.cached_tokens,
            },
            completion_tokens_details: {
              reasoning_tokens:
                payload.usage.output_tokens_details?.reasoning_tokens,
            },
          },
        }
      : {}),
    ...(payload.error ? { error: payload.error } : {}),
  };
}

/** Normalizes either API's JSON body into the Chat Completions shape. */
export function normalizeModelPayload(
  rawPayload: ChatCompletionsPayload | ResponsesPayload,
  apiMode: ModelApiMode,
): ChatCompletionsPayload {
  return apiMode === "responses"
    ? normalizeResponsesPayload(rawPayload as ResponsesPayload)
    : (rawPayload as ChatCompletionsPayload);
}

/** Reads the JSON object the model was asked to return from a normalized payload. */
export function extractModelJsonFromPayload(
  payload: ChatCompletionsPayload,
): unknown {
  const rawContent = extractContentString(
    payload.choices?.[0]?.message?.content,
  );
  const jsonString = extractJsonString(rawContent);

  try {
    return JSON.parse(jsonString) as unknown;
  } catch (error) {
    throw new Error(
      `Model returned invalid JSON: ${error instanceof Error ? error.message : "Unknown parse error"}`,
    );
  }
}

async function parseNormalizedPayload(
  response: Response,
  apiMode: ModelApiMode,
): Promise<ChatCompletionsPayload> {
  const rawBody = await response.text();
  let rawPayload: ChatCompletionsPayload | ResponsesPayload | null = null;

  if (rawBody.length > 0) {
    try {
      rawPayload = JSON.parse(rawBody) as
        | ChatCompletionsPayload
        | ResponsesPayload;
    } catch {
      rawPayload = null;
    }
  }

  if (!response.ok) {
    throw new Error(
      rawPayload?.error?.message ??
        `Model request failed with status ${response.status}`,
    );
  }

  if (!rawPayload) {
    throw new Error("Model returned a non-JSON response");
  }

  return normalizeModelPayload(rawPayload, apiMode);
}

export async function parseModelJsonResponse(
  response: Response,
  apiMode: ModelApiMode = "chat_completions",
): Promise<unknown> {
  const payload = await parseNormalizedPayload(response, apiMode);
  return extractModelJsonFromPayload(payload);
}

export async function parseResponsePayload(
  response: Response,
  apiMode: ModelApiMode = "chat_completions",
): Promise<ChatCompletionsPayload> {
  return parseNormalizedPayload(response, apiMode);
}
