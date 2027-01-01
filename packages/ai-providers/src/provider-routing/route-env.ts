import type {
  AiApiMode,
  AiReasoningEffort,
  AiRoutingStage,
} from "@nestor/contracts";
import {
  DEFAULT_OPENCODE_GO_BASE_URL,
  DEFAULT_TEXT_MODEL,
  DEFAULT_TEXT_MODEL_API_MODE,
  DEFAULT_TEXT_MODEL_REASONING_EFFORT,
} from "./default-model-route";
import type { StringMap } from "../shared";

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

// A single host can expose separate providers under different API paths.
// A trailing slash is immaterial to the endpoint used by the transport.
function sameEndpoint(left: string, right: string): boolean {
  return left.replace(/\/+$/u, "") === right.replace(/\/+$/u, "");
}

function applyVisionRoleEnv(
  next: Record<string, string | undefined>,
  env: StringMap,
  route: ResolvedAiRouteConfig,
  prefix: "NESTOR_RESUME_VISION" | "NESTOR_BROWSER_VISION",
) {
  const setting = (key: string) => env[key]?.trim() || undefined;
  const role = (key: string) => setting(`${prefix}_${key}`);
  const shared = (key: string) => setting(`NESTOR_AI_VISION_${key}`);
  const original =
    setting("NESTOR_AI_BASE_URL") ?? DEFAULT_OPENCODE_GO_BASE_URL;
  const explicitUrl = role("BASE_URL") ?? shared("BASE_URL");
  // A visual credential specified without a URL belongs to the original
  // provider. Changing Settings must never move it to the new provider.
  const baseUrl =
    explicitUrl ??
    (role("API_KEY") || shared("API_KEY") ? original : route.baseUrl);
  const sharesEndpoint = sameEndpoint(baseUrl, shared("BASE_URL") ?? original);
  const dedicatedKey =
    role("API_KEY") ?? (sharesEndpoint ? shared("API_KEY") : undefined);
  const inheritsRoute = !dedicatedKey && sameEndpoint(baseUrl, route.baseUrl);

  next[`${prefix}_BASE_URL`] = baseUrl;
  // Factories fall back to the primary key for undefined. Empty string
  // represents an independently configured endpoint with no credential.
  next[`${prefix}_API_KEY`] =
    dedicatedKey ?? (inheritsRoute ? route.apiKey : null) ?? "";

  // The example environment mirrors the text defaults under AI_VISION.
  // Follow changes in Settings unless the person chose a distinct vision
  // route. Keep per-role overrides local to their configured endpoint.
  const fields = [
    ["MODEL", route.model, DEFAULT_TEXT_MODEL],
    ["API_MODE", route.apiMode, DEFAULT_TEXT_MODEL_API_MODE],
    [
      "REASONING_EFFORT",
      route.reasoningEffort,
      DEFAULT_TEXT_MODEL_REASONING_EFFORT,
    ],
  ] as const;
  const customVision = fields.some(
    ([key, , fallback]) =>
      role(key) ||
      (shared(key) &&
        shared(key) !== (setting(`NESTOR_AI_${key}`) ?? fallback)),
  );
  const useOverride =
    explicitUrl ||
    dedicatedKey ||
    (sameEndpoint(baseUrl, original) && customVision);
  for (const [key, routeValue] of fields) {
    const override =
      role(key) ??
      (!shared("BASE_URL") || sharesEndpoint ? shared(key) : undefined);
    next[`${prefix}_${key}`] =
      (useOverride ? override : undefined) ??
      (inheritsRoute ? routeValue : undefined);
  }
}

/**
 * Builds an isolated env snapshot for one resolved route so the existing
 * `createJobFinderAiClientFromEnvironment`, `resolveAssistantModelRouteFromEnvironment`,
 * and vision factories construct full clients without mutating `process.env`.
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
  } else {
    delete next.NESTOR_AI_API_KEY;
    delete next.NESTOR_AI_ASSISTANT_API_KEY;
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
  next.NESTOR_AI_ASSISTANT_BASE_URL = route.baseUrl;
  next.NESTOR_AI_ASSISTANT_MODEL = route.model;
  next.NESTOR_AI_ASSISTANT_API_MODE = route.apiMode;
  next.NESTOR_AI_ASSISTANT_REASONING_EFFORT = route.reasoningEffort;

  // Clear shared vision vars before writing explicit per-role vision routes so
  // stale shared env entries cannot bleed into a role that left them unset.
  delete next.NESTOR_AI_VISION_API_KEY;
  delete next.NESTOR_AI_VISION_BASE_URL;
  delete next.NESTOR_AI_VISION_MODEL;
  delete next.NESTOR_AI_VISION_API_MODE;
  delete next.NESTOR_AI_VISION_REASONING_EFFORT;

  applyVisionRoleEnv(next, baseEnv, route, "NESTOR_RESUME_VISION");
  applyVisionRoleEnv(next, baseEnv, route, "NESTOR_BROWSER_VISION");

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

/**
 * Resolves the isolated env snapshot for resume vision: follows the writing
 * stage override when configured, otherwise the primary Settings > AI route,
 * while preserving explicit visual env overrides and legacy env-only setups.
 */
export function resolveResumeVisionEnv(
  resolution: StageRoutedClientResolution,
): StringMap {
  if (!resolution.stages.writing && resolution.useLegacyEnvClient) {
    return resolution.baseEnv;
  }
  const route = resolution.stages.writing ?? resolution.primary;
  return buildEnvForResolvedAiRoute(
    resolution.baseEnv,
    route,
    resolution.stages.writing ? "writing" : undefined,
  );
}
