import { createOpenAiCompatibleJobFinderAiClient } from "./openai-compatible";
import {
  DEFAULT_OPENCODE_GO_BASE_URL,
  type ModelApiMode,
  type ModelReasoningEffort,
} from "./provider-routing/default-model-route";
import {
  parseConfiguredBoolean,
  parseConfiguredPositiveInteger,
} from "./transport/model-request-transport";
import type {
  AgentCapableJobFinderAiClient,
  StringMap,
} from "./provider-contracts/provider-client-contract";
import {
  assistantApiKey,
  describeAssistantModelRouteFromEnvironment,
  type AssistantModelCapabilities,
  type AssistantModelRouteSummary,
} from "./provider-routing/assistant-model-route";

export {
  ALTERNATIVE_ASSISTANT_MODEL,
  ASSISTANT_MODEL_OUTAGE_DETAIL,
  DEFAULT_ASSISTANT_API_MODE,
  DEFAULT_ASSISTANT_MODEL,
  DEFAULT_ASSISTANT_REASONING_EFFORT,
  describeAssistantModelRouteFromEnvironment,
  resolveAssistantModelCapabilities,
  type AssistantModelCapabilities,
  type AssistantModelRouteSummary,
  type AssistantModelRouteSummaryResolution,
} from "./provider-routing/assistant-model-route";

export interface AssistantModelRoute {
  model: string;
  apiMode: ModelApiMode;
  reasoningEffort: ModelReasoningEffort;
  capabilities: AssistantModelCapabilities;
  client: AgentCapableJobFinderAiClient;
}

export type AssistantModelRouteResolution =
  | {
      available: true;
      route: AssistantModelRoute;
      fallback: AssistantModelRoute | null;
    }
  | { available: false; detail: string };

function buildRoute(
  env: StringMap,
  summary: AssistantModelRouteSummary,
): AssistantModelRoute {
  const client = createOpenAiCompatibleJobFinderAiClient({
    apiKey: assistantApiKey(env),
    baseUrl:
      env.NESTOR_AI_ASSISTANT_BASE_URL?.trim() ||
      env.NESTOR_AI_BASE_URL ||
      DEFAULT_OPENCODE_GO_BASE_URL,
    model: summary.model,
    apiMode: summary.apiMode,
    reasoningEffort: summary.reasoningEffort,
    agentReasoningEffort: summary.reasoningEffort,
    label: "Job Finder assistant",
    contextWindowTokens: summary.capabilities.contextWindowTokens,
    requestTimeoutMs: parseConfiguredPositiveInteger(
      env.NESTOR_AI_ASSISTANT_TIMEOUT_MS,
      1_000,
    ),
    idleTimeoutMs: parseConfiguredPositiveInteger(
      env.NESTOR_AI_IDLE_TIMEOUT_MS,
      1_000,
    ),
    streaming: parseConfiguredBoolean(env.NESTOR_AI_STREAMING),
  });
  return {
    model: summary.model,
    apiMode: summary.apiMode,
    reasoningEffort: summary.reasoningEffort,
    capabilities: summary.capabilities,
    client,
  };
}

/**
 * Reads `NESTOR_AI_ASSISTANT_MODEL`, `..._API_MODE`,
 * `..._REASONING_EFFORT` and `..._CONTEXT_WINDOW_TOKENS`, falling back to the
 * shared key and base URL. The default route is Muse Ember 1.1 Free on
 * Responses; DeepSeek V4.1 Flash on Chat Completions is the alternative. A
 * fallback route is used only when `NESTOR_AI_ASSISTANT_FALLBACK_MODEL`
 * names one.
 */
export function resolveAssistantModelRouteFromEnvironment(
  env: StringMap = process.env,
): AssistantModelRouteResolution {
  const summary = describeAssistantModelRouteFromEnvironment(env);
  if (!summary.available) {
    return summary;
  }
  return {
    available: true,
    route: buildRoute(env, summary.route),
    fallback: summary.fallback ? buildRoute(env, summary.fallback) : null,
  };
}
