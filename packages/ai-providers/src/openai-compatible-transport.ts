import { modelOutputLimit } from "./model-output-limit";
import { buildMessagesRequestBody } from "./anthropic-messages";
import { splitPromptCachePrefix } from "./prompt-cache-prefix";
import type { ModelTokenUsage, ModelImageInput } from "@nestor/contracts";

/** `messages` is Anthropic's native Messages API (anthropic-messages.ts). */
export const modelApiModes = [
  "responses",
  "chat_completions",
  "messages",
] as const;
export type ModelApiMode = (typeof modelApiModes)[number];

export const modelReasoningEfforts = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export type ModelReasoningEffort = (typeof modelReasoningEfforts)[number];

export const DEFAULT_OPENCODE_GO_BASE_URL = "https://opencode.ai/zen/go/v1";
// One owner-selected route for product inference. Role-specific effort and
// explicit operator overrides remain independent; no implicit model fallback.
export const DEFAULT_TEXT_MODEL = "muse-ember-1.1-free";
export const DEFAULT_TEXT_MODEL_API_MODE: ModelApiMode = "responses";
export const DEFAULT_TEXT_MODEL_REASONING_EFFORT: ModelReasoningEffort = "high";
export const DEFAULT_AGGRESSIVE_RESUME_MODEL = "muse-ember-1.1-free";
export const DEFAULT_AGGRESSIVE_RESUME_MODEL_API_MODE: ModelApiMode =
  "responses";
export const DEFAULT_AGGRESSIVE_RESUME_MODEL_REASONING_EFFORT: ModelReasoningEffort =
  "high";
export const DEFAULT_VISION_MODEL = DEFAULT_TEXT_MODEL;
export const DEFAULT_VISION_MODEL_API_MODE: ModelApiMode = "responses";
export const DEFAULT_VISION_MODEL_REASONING_EFFORT: ModelReasoningEffort =
  "high";

export type CompatibleMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: unknown;
  images?: ModelImageInput[];
  /** DeepSeek thinking-mode continuation, sent back on later tool turns. */
  reasoning_content?: string;
  /** Anthropic Messages: the assistant's content blocks, sent back unchanged. */
  anthropic_content?: unknown[];
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: string;
    function: { name: string; arguments: string };
  }>;
};

export type CompatibleTool = {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters: unknown;
  };
};

export type ModelUsagePayload = {
  total_tokens?: number | undefined;
  nestor_estimated?: ModelTokenUsage["estimated"];
  prompt_tokens?: number | undefined;
  completion_tokens?: number | undefined;
  prompt_tokens_details?: { cached_tokens?: number | undefined } | undefined;
  completion_tokens_details?:
    | { reasoning_tokens?: number | undefined }
    | undefined;
  /** DeepSeek reports cache hits under its own names. */
  prompt_cache_hit_tokens?: number | undefined;
  /** Anthropic Messages: input written to the prompt cache this request. */
  cache_creation_input_tokens?: number | undefined;
};

export type ChatCompletionsPayload = {
  usage?: ModelUsagePayload;
  choices?: Array<{
    finish_reason?: string;
    message?: {
      content?: string;
      reasoning_content?: string;
      anthropic_content?: unknown[];
      tool_calls?: Array<{
        id: string;
        type: string;
        function: {
          name: string;
          arguments: string;
        };
      }>;
    };
  }>;
  error?: { message?: string };
};

export type ResponsesPayload = {
  output?: Array<{
    type?: string;
    phase?: string;
    call_id?: string;
    name?: string;
    arguments?: string;
    content?: Array<{ type?: string; text?: string }>;
  }>;
  output_text?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
    output_tokens_details?: { reasoning_tokens?: number };
  };
  status?: string;
  error?: { message?: string };
};

function isTextContentPart(value: unknown): value is { text: string } {
  return Boolean(
    value &&
    typeof value === "object" &&
    "text" in value &&
    typeof value.text === "string",
  );
}

function extractContentString(rawContent: unknown): string {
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
      inOpening &&
        message.role === "user" &&
        options?.stableLeadBreakpoints?.includes(text)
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
            tools: input.tools,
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
            parameters: tool.function.parameters,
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

export function parseModelApiMode(
  value: string | undefined,
): ModelApiMode | undefined {
  const normalized = value?.trim().toLowerCase();
  return modelApiModes.find((mode) => mode === normalized);
}

export function parseModelReasoningEffort(
  value: string | undefined,
): ModelReasoningEffort | undefined {
  const normalized = value?.trim().toLowerCase();
  return modelReasoningEfforts.find((effort) => effort === normalized);
}

/**
 * Work that can select its own reasoning effort. An unnamed task uses the
 * client's agent effort.
 */
export const modelReasoningTasks = [
  "resume_writer",
  "resume_import",
  "listing_read",
  "search",
  "page_read",
  "fit_batch",
  "listing_screen",
  "claim_check",
  "apply",
] as const;
export type ModelReasoningTask = (typeof modelReasoningTasks)[number];

/** Explicit task overrides take priority over defaults or the main effort. */
const TASK_REASONING_EFFORT_ENV: Record<ModelReasoningTask, string> = {
  resume_writer: "NESTOR_AI_RESUME_WRITER_REASONING_EFFORT",
  resume_import: "NESTOR_AI_RESUME_IMPORT_REASONING_EFFORT",
  listing_read: "NESTOR_AI_LISTING_READ_REASONING_EFFORT",
  search: "NESTOR_AI_SEARCH_REASONING_EFFORT",
  page_read: "NESTOR_AI_PAGE_READ_REASONING_EFFORT",
  fit_batch: "NESTOR_AI_FIT_REASONING_EFFORT",
  listing_screen: "NESTOR_AI_LISTING_SCREEN_REASONING_EFFORT",
  claim_check: "NESTOR_AI_CLAIM_CHECK_REASONING_EFFORT",
  apply: "NESTOR_AI_APPLY_REASONING_EFFORT",
};

/**
 * Task effort defaults benchmarked on DeepSeek V4.1 Flash (Dec 2 and Dec 9,
 * 2026). They apply only while a DeepSeek model is active: Muse Ember 1.1 at
 * `low` misread 5 of 7 sources (8 false non-vacancies), so Ember and every
 * other model keep the main effort on every task (owner approval 2026-12-11,
 * ADR 0079 amendment). Explicit `NESTOR_AI_*_REASONING_EFFORT` variables
 * always win.
 *
 * - page_read: 2.11x avg / 2.42x p95 faster page reads (47/47 fields) and
 *   1.48x avg / 2.65x p95 faster extractJobsFromPage (39/39 recall).
 * - fit_batch: medium curbs runaway 11k+ thinking essays per batch.
 * - listing_screen: low curbs ~95% invisible reasoning output on card triage.
 */
const DEEPSEEK_TASK_REASONING_EFFORT_DEFAULTS: Partial<
  Record<ModelReasoningTask, ModelReasoningEffort>
> = {
  page_read: "low",
  fit_batch: "medium",
  listing_screen: "low",
};

export function isDeepSeekModel(model: string | undefined): boolean {
  return (model ?? "").trim().toLowerCase().includes("deepseek");
}

/**
 * Resolves per-task effort for the route's model. `model` defaults to the
 * primary route model from the same environment.
 */
export function resolveTaskReasoningEffortsFromEnvironment(
  env: Record<string, string | undefined>,
  model: string = env.NESTOR_AI_MODEL?.trim() || DEFAULT_TEXT_MODEL,
): Partial<Record<ModelReasoningTask, ModelReasoningEffort>> {
  const defaults = isDeepSeekModel(model)
    ? DEEPSEEK_TASK_REASONING_EFFORT_DEFAULTS
    : {};
  const efforts: Partial<Record<ModelReasoningTask, ModelReasoningEffort>> = {};
  for (const task of modelReasoningTasks) {
    const effort =
      parseModelReasoningEffort(env[TASK_REASONING_EFFORT_ENV[task]]) ??
      defaults[task];
    if (effort) efforts[task] = effort;
  }
  return efforts;
}

function stripModelVendorPrefix(model: string): string {
  const slashIndex = model.indexOf("/");
  return slashIndex >= 0 ? model.slice(slashIndex + 1) : model;
}

const MODEL_CONTEXT_WINDOW_TOKENS: ReadonlyArray<{
  matches: (model: string) => boolean;
  tokens: number;
}> = [
  {
    matches: (model) =>
      model.startsWith("muse-ember-1.1") ||
      model === "muse-ember-1.0" ||
      model === "muse-ember" ||
      model.startsWith("muse-spark-1.") ||
      model === "deepseek-v4.1-flash-1214",
    tokens: 1_048_576,
  },
  {
    matches: (model) =>
      model === "deepseek-v4.1-flash" ||
      model === "deepseek-v4.1-flash-fast" ||
      model === "deepseek-v4.1-flash-ultra-fast" ||
      model === "deepseek-v4-pro" ||
      model === "claude-opus-5-5",
    tokens: 1_000_000,
  },
];
const DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS = 196_000;

/**
 * The context window request compaction and status use for a route: the
 * configured value, else the published window of a known model, else the
 * conservative default.
 */
export function resolveModelContextWindowTokens(
  model: string | undefined,
  configured?: number,
): number {
  if (configured) return configured;
  const normalized = stripModelVendorPrefix((model ?? "").trim().toLowerCase());
  return (
    MODEL_CONTEXT_WINDOW_TOKENS.find((entry) => entry.matches(normalized))
      ?.tokens ?? DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS
  );
}

export function buildModelUrl(baseUrl: string, apiMode: ModelApiMode): string {
  if (apiMode === "messages")
    return `${baseUrl.replace(/\/+$/u, "").replace(/\/v1$/u, "")}/v1/messages`;
  const normalizedBaseUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return new URL(
    apiMode === "responses" ? "responses" : "chat/completions",
    normalizedBaseUrl,
  ).toString();
}

export function buildChatCompletionsUrl(baseUrl: string): string {
  return buildModelUrl(baseUrl, "chat_completions");
}

export function buildAudioTranscriptionsUrl(baseUrl: string): string {
  const normalizedBaseUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return new URL("audio/transcriptions", normalizedBaseUrl).toString();
}
