import type {
  AiApiMode,
  AiReasoningEffort,
  AiRoutingStage,
} from "@nestor/contracts";
import type { StringMap } from "./shared";

export interface ResolvedAiRouteConfig {
  readonly apiKey: string | null;
  readonly baseUrl: string;
  readonly apiMode: AiApiMode;
  readonly model: string;
  readonly reasoningEffort: AiReasoningEffort;
  /** True when the user explicitly chose an effort override for this stage. */
  readonly overrideTaskEfforts?: boolean;
}

export interface StageRoutedClientResolution {
  readonly fingerprint: string;
  readonly useLegacyEnvClient: boolean;
  readonly baseEnv: StringMap;
  readonly primary: ResolvedAiRouteConfig;
  readonly stages: Partial<Record<AiRoutingStage, ResolvedAiRouteConfig>>;
}

const STAGE_TASK_ENV_VARS: Record<AiRoutingStage, readonly string[]> = {
  discovery: [
    "NESTOR_AI_SEARCH_REASONING_EFFORT",
    "NESTOR_AI_PAGE_READ_REASONING_EFFORT",
    "NESTOR_AI_LISTING_SCREEN_REASONING_EFFORT",
    "NESTOR_AI_LISTING_READ_REASONING_EFFORT",
  ],
  fit: ["NESTOR_AI_FIT_REASONING_EFFORT"],
  writing: [
    "NESTOR_AI_RESUME_WRITER_REASONING_EFFORT",
    "NESTOR_AI_RESUME_IMPORT_REASONING_EFFORT",
    "NESTOR_AI_CLAIM_CHECK_REASONING_EFFORT",
  ],
  apply: ["NESTOR_AI_APPLY_REASONING_EFFORT"],
  assistant: ["NESTOR_AI_ASSISTANT_REASONING_EFFORT"],
};

/**
 * Builds an isolated env snapshot for one resolved route so the existing
 * `createJobFinderAiClientFromEnvironment` and `resolveAssistantModelRouteFromEnvironment`
 * factories construct full agentic clients without mutating `process.env`.
 */
export function buildEnvForResolvedAiRoute(
  baseEnv: StringMap,
  route: ResolvedAiRouteConfig,
  stage?: AiRoutingStage,
): StringMap {
  const next: Record<string, string | undefined> = { ...baseEnv };
  if (route.apiKey) {
    next.NESTOR_AI_API_KEY = route.apiKey;
    next.NESTOR_AI_ASSISTANT_API_KEY = route.apiKey;
    next.NESTOR_AI_VISION_API_KEY = route.apiKey;
    next.NESTOR_RESUME_VISION_API_KEY = route.apiKey;
    next.NESTOR_BROWSER_VISION_API_KEY = route.apiKey;
  } else {
    delete next.NESTOR_AI_API_KEY;
    delete next.NESTOR_AI_ASSISTANT_API_KEY;
    delete next.NESTOR_AI_VISION_API_KEY;
    delete next.NESTOR_RESUME_VISION_API_KEY;
    delete next.NESTOR_BROWSER_VISION_API_KEY;
  }
  next.NESTOR_AI_BASE_URL = route.baseUrl;
  next.NESTOR_AI_MODEL = route.model;
  next.NESTOR_AI_API_MODE = route.apiMode;
  next.NESTOR_AI_REASONING_EFFORT = route.reasoningEffort;
  next.NESTOR_AI_AGENT_REASONING_EFFORT = route.reasoningEffort;
  // ADR 0018: apply route selection consistently across all tailoring levels.
  next.NESTOR_AI_AGGRESSIVE_MODEL = route.model;
  next.NESTOR_AI_AGGRESSIVE_API_MODE = route.apiMode;
  next.NESTOR_AI_AGGRESSIVE_REASONING_EFFORT = route.reasoningEffort;
  next.NESTOR_AI_VISION_BASE_URL = route.baseUrl;
  next.NESTOR_AI_VISION_MODEL = route.model;
  next.NESTOR_AI_VISION_API_MODE = route.apiMode;
  next.NESTOR_AI_VISION_REASONING_EFFORT = route.reasoningEffort;
  next.NESTOR_RESUME_VISION_BASE_URL = route.baseUrl;
  next.NESTOR_RESUME_VISION_MODEL = route.model;
  next.NESTOR_RESUME_VISION_API_MODE = route.apiMode;
  next.NESTOR_BROWSER_VISION_BASE_URL = route.baseUrl;
  next.NESTOR_BROWSER_VISION_MODEL = route.model;
  next.NESTOR_BROWSER_VISION_API_MODE = route.apiMode;
  next.NESTOR_AI_ASSISTANT_BASE_URL = route.baseUrl;
  next.NESTOR_AI_ASSISTANT_MODEL = route.model;
  next.NESTOR_AI_ASSISTANT_API_MODE = route.apiMode;
  next.NESTOR_AI_ASSISTANT_REASONING_EFFORT = route.reasoningEffort;

  // When routing a specific stage override, clear/apply only that stage's
  // task-effort env vars so unrelated stage defaults stay untouched.
  if (stage) {
    for (const key of STAGE_TASK_ENV_VARS[stage]) {
      if (route.overrideTaskEfforts) {
        next[key] = route.reasoningEffort;
      } else {
        delete next[key];
      }
    }
  } else {
    for (const vars of Object.values(STAGE_TASK_ENV_VARS)) {
      for (const key of vars) {
        delete next[key];
      }
    }
  }
  return next;
}
