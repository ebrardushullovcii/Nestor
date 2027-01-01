import type { ResumeVisionProvider } from "../model-resume-import/resume-import";
import {
  DEFAULT_OPENCODE_GO_BASE_URL,
  DEFAULT_VISION_MODEL_API_MODE,
  DEFAULT_VISION_MODEL_REASONING_EFFORT,
} from "../provider-routing/default-model-route";
import {
  parseModelApiMode,
  parseModelReasoningEffort,
} from "../transport/model-route-options";
import {
  parseConfiguredBoolean,
  parseConfiguredPositiveInteger,
} from "../transport/model-request-transport";
import {
  resolveResumeVisionEnv,
  type StageRoutedClientResolution,
} from "../provider-routing/route-env";
import { createDeterministicResumeVisionProvider } from "./resume-image-text-fallback";
import {
  DEFAULT_RESUME_VISION_MODEL,
  DEFAULT_VISION_CONTEXT_WINDOW_TOKENS,
  DEFAULT_VISION_RESERVED_HEADROOM_TOKENS,
  MAX_PAGES_PER_BATCH,
  type StringMap,
  createOpenAiCompatibleResumeVisionProvider,
} from "./resume-image-provider";

export function createResumeVisionProviderFromEnvironment(
  env: StringMap = process.env,
): ResumeVisionProvider {
  const apiKey =
    env.NESTOR_RESUME_VISION_API_KEY ??
    env.NESTOR_AI_VISION_API_KEY ??
    env.NESTOR_AI_API_KEY;
  if (!apiKey) {
    return createDeterministicResumeVisionProvider();
  }

  return createOpenAiCompatibleResumeVisionProvider({
    apiKey,
    baseUrl:
      env.NESTOR_RESUME_VISION_BASE_URL ??
      env.NESTOR_AI_VISION_BASE_URL ??
      env.NESTOR_AI_BASE_URL ??
      DEFAULT_OPENCODE_GO_BASE_URL,
    model:
      env.NESTOR_RESUME_VISION_MODEL ??
      env.NESTOR_AI_VISION_MODEL ??
      DEFAULT_RESUME_VISION_MODEL,
    apiMode:
      parseModelApiMode(
        env.NESTOR_RESUME_VISION_API_MODE ?? env.NESTOR_AI_VISION_API_MODE,
      ) ?? DEFAULT_VISION_MODEL_API_MODE,
    reasoningEffort:
      parseModelReasoningEffort(
        env.NESTOR_RESUME_VISION_REASONING_EFFORT ??
          env.NESTOR_AI_VISION_REASONING_EFFORT,
      ) ?? DEFAULT_VISION_MODEL_REASONING_EFFORT,
    label: "Resume visual scan",
    idleTimeoutMs: parseConfiguredPositiveInteger(
      env.NESTOR_AI_IDLE_TIMEOUT_MS,
    ),

    streaming: parseConfiguredBoolean(env.NESTOR_AI_STREAMING),
    retryBaseDelayMs: parseConfiguredPositiveInteger(
      env.NESTOR_AI_RETRY_BASE_DELAY_MS,
      0,
    ),
    contextWindowTokens:
      parseConfiguredPositiveInteger(
        env.NESTOR_RESUME_VISION_CONTEXT_WINDOW_TOKENS,
      ) ?? DEFAULT_VISION_CONTEXT_WINDOW_TOKENS,
    reservedHeadroomTokens:
      parseConfiguredPositiveInteger(
        env.NESTOR_RESUME_VISION_HEADROOM_TOKENS,
      ) ?? DEFAULT_VISION_RESERVED_HEADROOM_TOKENS,
    maxPagesPerBatch:
      parseConfiguredPositiveInteger(
        env.NESTOR_RESUME_VISION_MAX_PAGES_PER_BATCH,
      ) ?? MAX_PAGES_PER_BATCH,
  });
}

/** Resolve on each scan and status read. A provider is just a validated
 * options snapshot, so there is no second cache of credentials to invalidate. */
export function createDynamicResumeVisionProvider(
  resolve: () => StageRoutedClientResolution,
): ResumeVisionProvider {
  const current = () =>
    createResumeVisionProviderFromEnvironment(
      resolveResumeVisionEnv(resolve()),
    );
  return {
    getStatus: () => current().getStatus(),
    extractResumeVision: (input) => current().extractResumeVision(input),
  };
}
