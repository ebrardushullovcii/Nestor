import { AiApiModeSchema, AiReasoningEffortSchema } from "@nestor/contracts";
import type { ModelApiMode, ModelReasoningEffort } from "./default-model-route";
import type { StringMap } from "../provider-contracts/provider-client-contract";
import {
  catalogContextWindow,
  type ModelCatalog,
} from "../model-catalog/model-catalog";
import { MODEL_CATALOG_SNAPSHOT } from "../model-catalog/model-catalog-snapshot";

function parseApiMode(value: string | undefined): ModelApiMode | undefined {
  const normalized = value?.trim().toLowerCase();
  return AiApiModeSchema.options.find((mode) => mode === normalized);
}

function parseReasoningEffort(
  value: string | undefined,
): ModelReasoningEffort | undefined {
  const normalized = value?.trim().toLowerCase();
  return AiReasoningEffortSchema.options.find(
    (effort) => effort === normalized,
  );
}

function parsePositiveInteger(
  value: string | undefined,
  minimum = 1,
): number | undefined {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed >= minimum ? parsed : undefined;
}

/**
 * The assistant sidebar's model route metadata (ADR 0037), decoupled from
 * HTTP/SDK client construction so status checks do not load provider SDKs.
 */
export const DEFAULT_ASSISTANT_MODEL = "muse-ember-1.1";
export const DEFAULT_ASSISTANT_API_MODE: ModelApiMode = "responses";
export const DEFAULT_ASSISTANT_REASONING_EFFORT: ModelReasoningEffort = "high";
export const ALTERNATIVE_ASSISTANT_MODEL = "deepseek-v4.1-flash";

export interface AssistantModelCapabilities {
  model: string;
  apiMode: ModelApiMode;
  tools: boolean;
  streaming: boolean;
  /** Tokens the route accepts, from the models.dev catalog; 64k when it does not list the model. */
  contextWindowTokens: number;
  /** Output reserved for one answer when budgeting the prompt. */
  reservedOutputTokens: number;
  images: boolean;
  /** Private state that must return to the route on later tool turns. */
  continuation: "reasoning_content" | "message_content" | "none";
  /** True when the table knew the model; unknown models get the conservative row. */
  known: boolean;
}

type CapabilityRow = Omit<
  AssistantModelCapabilities,
  "model" | "known" | "contextWindowTokens"
>;

const CAPABILITY_TABLE: Record<string, CapabilityRow> = {
  "muse-ember-1.1-free": {
    apiMode: "responses",
    tools: true,
    streaming: true,
    reservedOutputTokens: 12_000,
    images: true,
    continuation: "none",
  },
  "muse-ember-1.1": {
    apiMode: "responses",
    tools: true,
    streaming: true,
    reservedOutputTokens: 12_000,
    images: true,
    continuation: "none",
  },
  "deepseek-v4.1-flash": {
    apiMode: "chat_completions",
    tools: true,
    streaming: true,
    reservedOutputTokens: 8_000,
    // Simple image input is accepted on the configured gateway route. This
    // declares transport support, not OCR or visual-task accuracy.
    images: true,
    continuation: "reasoning_content",
  },
  "muse-spark-1.3-contributor": {
    apiMode: "responses",
    tools: true,
    streaming: true,
    reservedOutputTokens: 12_000,
    images: true,
    continuation: "none",
  },
  // Anthropic's native Messages API (anthropic-messages.ts).
  "claude-opus-5-5": {
    apiMode: "messages",
    tools: true,
    streaming: true,
    reservedOutputTokens: 16_000,
    images: true,
    continuation: "message_content",
  },
};

const CONSERVATIVE_ROW: CapabilityRow = {
  apiMode: "chat_completions",
  tools: true,
  streaming: true,
  reservedOutputTokens: 6_000,
  images: false,
  continuation: "none",
};

export function resolveAssistantModelCapabilities(input: {
  model: string;
  apiMode?: ModelApiMode | undefined;
  contextWindowTokens?: number | undefined;
  images?: boolean | undefined;
  catalog?: ModelCatalog | undefined;
}): AssistantModelCapabilities {
  const row = CAPABILITY_TABLE[input.model];
  const base = row ?? CONSERVATIVE_ROW;
  const catalog = input.catalog ?? MODEL_CATALOG_SNAPSHOT;
  return {
    ...base,
    model: input.model,
    apiMode: input.apiMode ?? base.apiMode,
    contextWindowTokens:
      input.contextWindowTokens ??
      catalogContextWindow(catalog, null, input.model) ??
      64_000,
    images: input.images ?? base.images,
    known: row !== undefined,
  };
}

/** The outage sentence: the model ships with the product, so this is never a setup task. */
export const ASSISTANT_MODEL_OUTAGE_DETAIL =
  "The assistant's AI service is not reachable right now. Your messages are kept; try again in a moment.";

export interface AssistantModelRouteSummary {
  model: string;
  apiMode: ModelApiMode;
  reasoningEffort: ModelReasoningEffort;
  capabilities: AssistantModelCapabilities;
}

export type AssistantModelRouteSummaryResolution =
  | {
      available: true;
      route: AssistantModelRouteSummary;
      fallback: AssistantModelRouteSummary | null;
    }
  | { available: false; detail: string };

export function assistantApiKey(env: StringMap): string {
  return (
    env.NESTOR_AI_ASSISTANT_API_KEY?.trim() ||
    env.NESTOR_AI_API_KEY?.trim() ||
    ""
  );
}

/** Resolves the configured assistant route without instantiating SDK clients. */
export function describeAssistantModelRouteFromEnvironment(
  env: StringMap = process.env,
  catalog: ModelCatalog = MODEL_CATALOG_SNAPSHOT,
): AssistantModelRouteSummaryResolution {
  if (!assistantApiKey(env)) {
    return { available: false, detail: ASSISTANT_MODEL_OUTAGE_DETAIL };
  }
  const model =
    env.NESTOR_AI_ASSISTANT_MODEL?.trim() || DEFAULT_ASSISTANT_MODEL;
  const known = resolveAssistantModelCapabilities({ model });
  const apiMode =
    parseApiMode(env.NESTOR_AI_ASSISTANT_API_MODE) ??
    (model === DEFAULT_ASSISTANT_MODEL
      ? DEFAULT_ASSISTANT_API_MODE
      : known.apiMode);
  const reasoningEffort =
    parseReasoningEffort(env.NESTOR_AI_ASSISTANT_REASONING_EFFORT) ??
    parseReasoningEffort(env.NESTOR_AI_REASONING_EFFORT) ??
    DEFAULT_ASSISTANT_REASONING_EFFORT;
  const contextWindowTokens = parsePositiveInteger(
    env.NESTOR_AI_ASSISTANT_CONTEXT_WINDOW_TOKENS,
    1_000,
  );
  const route: AssistantModelRouteSummary = {
    model,
    apiMode,
    reasoningEffort,
    capabilities: resolveAssistantModelCapabilities({
      model,
      apiMode,
      contextWindowTokens,
      catalog,
    }),
  };
  const fallbackModel = env.NESTOR_AI_ASSISTANT_FALLBACK_MODEL?.trim();
  const fallbackApiMode =
    fallbackModel && fallbackModel !== model
      ? (parseApiMode(env.NESTOR_AI_ASSISTANT_FALLBACK_API_MODE) ??
        resolveAssistantModelCapabilities({ model: fallbackModel }).apiMode)
      : null;
  const fallback: AssistantModelRouteSummary | null =
    fallbackModel && fallbackModel !== model && fallbackApiMode
      ? {
          model: fallbackModel,
          apiMode: fallbackApiMode,
          reasoningEffort,
          capabilities: resolveAssistantModelCapabilities({
            model: fallbackModel,
            apiMode: fallbackApiMode,
            catalog,
          }),
        }
      : null;
  return { available: true, route, fallback };
}
