import { z } from "zod";
import type {
  AiUsageSearchQuery,
  AiUsageSearchSummary,
  AiUsageSummary,
  AiUsageSummaryQuery,
  JobSiteYieldMetricsQuery,
  JobSiteYieldMetricsResponse,
} from "./ai-usage";

export const AiProviderPresetIdSchema = z.enum([
  "opencode_go",
  "deepseek",
  "openai",
  "anthropic",
  "custom",
]);
export type AiProviderPresetId = z.infer<typeof AiProviderPresetIdSchema>;

export const AiApiModeSchema = z.enum([
  "chat_completions",
  "responses",
  "messages",
]);
export type AiApiMode = z.infer<typeof AiApiModeSchema>;

export const AiReasoningEffortSchema = z.enum([
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
export type AiReasoningEffort = z.infer<typeof AiReasoningEffortSchema>;

export const AiRoutingStageSchema = z.enum([
  "discovery",
  "fit",
  "writing",
  "apply",
  "assistant",
]);
export type AiRoutingStage = z.infer<typeof AiRoutingStageSchema>;

export interface AiProviderPresetModel {
  readonly id: string;
  readonly label: string;
  readonly apiMode: AiApiMode;
}

export interface AiProviderPresetDefinition {
  readonly id: AiProviderPresetId;
  readonly label: string;
  readonly defaultBaseUrl: string;
  readonly defaultApiMode: AiApiMode;
  readonly defaultModel: string;
  readonly suggestedModels: readonly AiProviderPresetModel[];
}

export const AI_PROVIDER_PRESETS: readonly AiProviderPresetDefinition[] = [
  {
    id: "opencode_go",
    label: "OpenCode Go",
    defaultBaseUrl: "https://opencode.ai/zen/go/v1",
    defaultApiMode: "responses",
    defaultModel: "muse-ember-1.1-free",
    suggestedModels: [
      {
        id: "muse-ember-1.1-free",
        label: "Muse Ember 1.1 Free",
        apiMode: "responses",
      },
      {
        id: "muse-ember-1.1",
        label: "Muse Ember 1.1",
        apiMode: "responses",
      },
      {
        id: "deepseek-v4.1-flash",
        label: "DeepSeek V4.1 Flash",
        apiMode: "chat_completions",
      },
      {
        id: "muse-spark-1.3-contributor",
        label: "Muse Spark 1.3 Contributor",
        apiMode: "responses",
      },
    ],
  },
  {
    id: "deepseek",
    label: "DeepSeek Direct",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    defaultApiMode: "chat_completions",
    defaultModel: "deepseek-chat",
    suggestedModels: [
      {
        id: "deepseek-chat",
        label: "DeepSeek Chat",
        apiMode: "chat_completions",
      },
      {
        id: "deepseek-reasoner",
        label: "DeepSeek Reasoner",
        apiMode: "chat_completions",
      },
    ],
  },
  {
    id: "openai",
    label: "OpenAI",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultApiMode: "responses",
    defaultModel: "gpt-6.2-sol",
    suggestedModels: [
      { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", apiMode: "responses" },
      { id: "gpt-5.6-luna", label: "GPT-5.6 Luna", apiMode: "responses" },
      { id: "gpt-4.1-mini", label: "GPT-4.1 Mini", apiMode: "responses" },
    ],
  },
  {
    id: "anthropic",
    label: "Anthropic",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    defaultApiMode: "messages",
    defaultModel: "claude-opus-5-5",
    suggestedModels: [
      {
        id: "claude-opus-5-5",
        label: "Claude Opus 5.5",
        apiMode: "messages",
      },
      {
        id: "claude-sonnet-4-5",
        label: "Claude Sonnet 4.5",
        apiMode: "messages",
      },
    ],
  },
  {
    id: "custom",
    label: "Custom OpenAI-compatible",
    defaultBaseUrl: "",
    defaultApiMode: "chat_completions",
    defaultModel: "",
    suggestedModels: [],
  },
] as const;

export function getAiProviderPreset(
  providerId: AiProviderPresetId,
): AiProviderPresetDefinition {
  return (
    AI_PROVIDER_PRESETS.find((preset) => preset.id === providerId) ??
    AI_PROVIDER_PRESETS[0]!
  );
}

export function inferAiProviderPresetFromBaseUrl(
  baseUrl: string | null | undefined,
): AiProviderPresetId {
  const raw = baseUrl?.trim();
  if (!raw) return "opencode_go";
  try {
    const host = new URL(raw).hostname.toLowerCase();
    if (host === "opencode.ai" || host.endsWith(".opencode.ai")) {
      return "opencode_go";
    }
    if (host === "api.deepseek.com" || host.endsWith(".deepseek.com")) {
      return "deepseek";
    }
    if (host === "api.openai.com" || host.endsWith(".openai.com")) {
      return "openai";
    }
    if (host === "api.anthropic.com" || host.endsWith(".anthropic.com")) {
      return "anthropic";
    }
    return "custom";
  } catch {
    return "custom";
  }
}

const SafeBaseUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((value) => {
    if (!value) return true;
    try {
      const parsed = new URL(value);
      return (
        ["http:", "https:"].includes(parsed.protocol) &&
        !parsed.username &&
        !parsed.password
      );
    } catch {
      return false;
    }
  }, "Use an http or https URL without embedded credentials.");

export const AiStageRouteOverrideSchema = z
  .object({
    providerId: AiProviderPresetIdSchema.nullable().default(null),
    baseUrl: SafeBaseUrlSchema.nullable().default(null),
    apiMode: AiApiModeSchema.nullable().default(null),
    model: z.string().trim().max(200).nullable().default(null),
    reasoningEffort: AiReasoningEffortSchema.nullable().default(null),
  })
  .strict();
export type AiStageRouteOverride = z.infer<typeof AiStageRouteOverrideSchema>;

export const AiStageOverridesSchema = z
  .object({
    discovery: AiStageRouteOverrideSchema.optional(),
    fit: AiStageRouteOverrideSchema.optional(),
    writing: AiStageRouteOverrideSchema.optional(),
    apply: AiStageRouteOverrideSchema.optional(),
    assistant: AiStageRouteOverrideSchema.optional(),
  })
  .strict();
export type AiStageOverrides = z.infer<typeof AiStageOverridesSchema>;

/** Non-secret AI routing configuration persisted in SQLite. Never stores API keys. */
export const AiProviderSettingsSchema = z
  .object({
    configuredInApp: z.boolean().default(false),
    providerId: AiProviderPresetIdSchema.default("opencode_go"),
    baseUrl: SafeBaseUrlSchema.nullable().default(null),
    apiMode: AiApiModeSchema.default("responses"),
    model: z.string().trim().max(200).default("muse-ember-1.1-free"),
    reasoningEffort: AiReasoningEffortSchema.default("high"),
    stageOverrides: AiStageOverridesSchema.default({}),
    updatedAt: z.string().nullable().default(null),
  })
  .strict();
export type AiProviderSettings = z.infer<typeof AiProviderSettingsSchema>;

export const UpdateAiProviderSettingsInputSchema = z
  .object({
    configuredInApp: z.boolean().optional(),
    providerId: AiProviderPresetIdSchema.optional(),
    baseUrl: SafeBaseUrlSchema.nullable().optional(),
    apiMode: AiApiModeSchema.optional(),
    model: z.string().trim().max(200).optional(),
    reasoningEffort: AiReasoningEffortSchema.optional(),
    stageOverrides: AiStageOverridesSchema.optional(),
  })
  .strict();
export type UpdateAiProviderSettingsInput = z.input<
  typeof UpdateAiProviderSettingsInputSchema
>;

export const AiProviderKeyStatusSchema = z.object({
  providerId: AiProviderPresetIdSchema,
  source: z.enum(["keychain", "env", "none"]),
  maskedKey: z.string().nullable(),
  hasSavedKey: z.boolean(),
  hasEnvKey: z.boolean(),
  updatedAt: z.string().nullable(),
});
export type AiProviderKeyStatus = z.infer<typeof AiProviderKeyStatusSchema>;

export const AiEffectiveRouteSchema = z.object({
  providerId: AiProviderPresetIdSchema,
  baseUrl: z.string(),
  apiMode: AiApiModeSchema,
  model: z.string(),
  reasoningEffort: AiReasoningEffortSchema,
  source: z.enum(["in_app", "env", "default"]),
  hasApiKey: z.boolean(),
  keySource: z.enum(["keychain", "env", "none"]),
  maskedKey: z.string().nullable(),
});
export type AiEffectiveRoute = z.infer<typeof AiEffectiveRouteSchema>;

export const AiProviderControlStateSchema = z.object({
  settings: AiProviderSettingsSchema,
  effective: AiEffectiveRouteSchema,
  /** Present only when writing has its own route. This is the model used for resume import. */
  writing: AiEffectiveRouteSchema.pick({
    providerId: true,
    model: true,
    hasApiKey: true,
  }).optional(),
  encryptionAvailable: z.boolean(),
  keys: z.array(AiProviderKeyStatusSchema),
  envSummary: z.object({
    hasApiKey: z.boolean(),
    baseUrl: z.string().nullable(),
    model: z.string().nullable(),
    apiMode: AiApiModeSchema.nullable(),
    reasoningEffort: AiReasoningEffortSchema.nullable(),
  }),
});
export type AiProviderControlState = z.infer<
  typeof AiProviderControlStateSchema
>;

export const SaveAiProviderApiKeyInputSchema = z
  .object({
    providerId: AiProviderPresetIdSchema,
    apiKey: z.string().trim().min(1).max(4096),
  })
  .strict();
export type SaveAiProviderApiKeyInput = z.input<
  typeof SaveAiProviderApiKeyInputSchema
>;

export const ClearAiProviderApiKeyInputSchema = z
  .object({
    providerId: AiProviderPresetIdSchema,
  })
  .strict();
export type ClearAiProviderApiKeyInput = z.input<
  typeof ClearAiProviderApiKeyInputSchema
>;

export const TestAiConnectionInputSchema = z
  .object({
    providerId: AiProviderPresetIdSchema.optional(),
    baseUrl: SafeBaseUrlSchema.nullable().optional(),
    apiMode: AiApiModeSchema.optional(),
    model: z.string().trim().max(200).optional(),
    reasoningEffort: AiReasoningEffortSchema.optional(),
    apiKey: z.string().trim().max(4096).optional(),
  })
  .strict();
export type TestAiConnectionInput = z.input<typeof TestAiConnectionInputSchema>;

export const TestAiConnectionResultSchema = z.object({
  ok: z.boolean(),
  kind: z.enum([
    "ok",
    "missing_key",
    "authentication",
    "funding",
    "permission",
    "rate_limited",
    "invalid_request",
    "network",
    "error",
  ]),
  provider: z.string(),
  model: z.string(),
  latencyMs: z.number().int().nonnegative(),
  message: z.string(),
  actionUrl: z.string().nullable().default(null),
});
export type TestAiConnectionResult = z.infer<
  typeof TestAiConnectionResultSchema
>;

/** Masks an API key down to its final 4 characters (never reveals full key). */
export function maskAiApiKey(rawKey: string | null | undefined): string | null {
  const trimmed = rawKey?.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 4) return "••••";
  return `••••${trimmed.slice(-4)}`;
}

export interface DesktopAiBridge {
  getState(): Promise<AiProviderControlState>;
  updateSettings(
    input: UpdateAiProviderSettingsInput,
  ): Promise<AiProviderControlState>;
  saveApiKey(input: SaveAiProviderApiKeyInput): Promise<AiProviderControlState>;
  clearApiKey(
    input: ClearAiProviderApiKeyInput,
  ): Promise<AiProviderControlState>;
  testConnection(
    input?: TestAiConnectionInput,
  ): Promise<TestAiConnectionResult>;
  getUsageSummary(input?: AiUsageSummaryQuery): Promise<AiUsageSummary>;
  getSearchUsage(input: AiUsageSearchQuery): Promise<AiUsageSearchSummary>;
  getSiteYieldMetrics(
    input?: JobSiteYieldMetricsQuery,
  ): Promise<JobSiteYieldMetricsResponse>;
}
