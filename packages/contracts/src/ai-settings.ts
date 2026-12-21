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
  "opencode_zen",
  "meta_ai",
  "openrouter",
  "deepseek",
  "openai",
  "anthropic",
  "google",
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
  readonly pricingSummary?: string;
}

export interface AiProviderPresetDefinition {
  readonly id: AiProviderPresetId;
  readonly label: string;
  readonly defaultBaseUrl: string;
  readonly defaultApiMode: AiApiMode;
  readonly defaultModel: string;
  readonly billingUrl?: string;
  /** Where the person creates an API key for this provider. */
  readonly apiKeyUrl?: string;
  readonly pricingNote?: string;
  readonly suggestedModels: readonly AiProviderPresetModel[];
}

export interface AiPaidSwitchOption {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly providerId: AiProviderPresetId;
  readonly baseUrl: string;
  readonly apiMode: AiApiMode;
  readonly model: string;
}

export const AI_PROVIDER_PRESETS: readonly AiProviderPresetDefinition[] = [
  {
    id: "opencode_go",
    label: "OpenCode Go",
    defaultBaseUrl: "https://opencode.ai/zen/go/v1",
    defaultApiMode: "responses",
    defaultModel: "muse-ember-1.1",
    billingUrl: "https://opencode.ai/console",
    apiKeyUrl: "https://opencode.ai/auth",
    pricingNote:
      "Subscription allowance. List price per million tokens, input / output: DeepSeek V4.1 Flash $0.15 / $0.60, Muse Ember 1.1 $0.07 / $0.35.",
    suggestedModels: [
      {
        id: "muse-ember-1.1",
        label: "Muse Ember 1.1",
        apiMode: "responses",
        pricingSummary: "$0.07 in / $0.002 cached / $0.35 out per 1M tokens",
      },
      {
        id: "deepseek-v4.1-flash",
        label: "DeepSeek V4.1 Flash",
        apiMode: "chat_completions",
        pricingSummary: "$0.15 in / $0.003 cached / $0.60 out per 1M tokens",
      },
      {
        id: "muse-spark-1.3-contributor",
        label: "Muse Spark 1.3 Contributor",
        apiMode: "responses",
        pricingSummary: "$0.10 in / $0.002 cached / $0.20 out per 1M tokens",
      },
    ],
  },
  {
    id: "meta_ai",
    label: "Meta Model API",
    defaultBaseUrl: "https://api.meta.ai/v1",
    defaultApiMode: "responses",
    defaultModel: "muse-ember-1.1",
    billingUrl: "https://dev.meta.ai/api-keys",
    apiKeyUrl: "https://dev.meta.ai/api-keys",
    pricingNote:
      "Direct Meta pay-as-you-go. Muse Ember 1.1 per million tokens: $0.07 input, $0.002 cached input, $0.35 output, the same at any context length.",
    suggestedModels: [
      {
        id: "muse-ember-1.1",
        label: "Muse Ember 1.1",
        apiMode: "responses",
        pricingSummary: "$0.07 in / $0.002 cached / $0.35 out per 1M tokens",
      },
      {
        id: "muse-ember-1.0",
        label: "Muse Ember 1.0",
        apiMode: "responses",
        pricingSummary: "$0.10 in / $0.004 cached / $0.50 out per 1M tokens",
      },
      {
        id: "muse-spark-1.3",
        label: "Muse Spark 1.3",
        apiMode: "responses",
        pricingSummary: "$1.25 in / $0.15 cached / $4.25 out per 1M tokens",
      },
    ],
  },
  {
    id: "opencode_zen",
    label: "OpenCode Zen",
    defaultBaseUrl: "https://opencode.ai/zen/v1",
    defaultApiMode: "chat_completions",
    defaultModel: "deepseek-v4.1-flash",
    billingUrl: "https://opencode.ai/console",
    apiKeyUrl: "https://opencode.ai/auth",
    pricingNote:
      "OpenCode pay-as-you-go credits. Price per million tokens, input / output: DeepSeek V4.1 Flash $0.12 / $0.48, Fast $0.60 / $2.40, Muse Ember 1.1 $0.07 / $0.35.",
    suggestedModels: [
      {
        id: "deepseek-v4.1-flash",
        label: "DeepSeek V4.1 Flash",
        apiMode: "chat_completions",
        pricingSummary: "$0.12 in / $0.0024 cached / $0.48 out per 1M tokens",
      },
      {
        id: "deepseek-v4.1-flash-fast",
        label: "DeepSeek V4.1 Flash Fast",
        apiMode: "chat_completions",
        pricingSummary: "$0.60 in / $0.012 cached / $2.40 out per 1M tokens",
      },
      {
        id: "muse-ember-1.1",
        label: "Muse Ember 1.1",
        apiMode: "responses",
        pricingSummary: "$0.07 in / $0.002 cached / $0.35 out per 1M tokens",
      },
      {
        id: "muse-ember-1.0",
        label: "Muse Ember 1.0",
        apiMode: "responses",
        pricingSummary: "$0.10 in / $0.004 cached / $0.50 out per 1M tokens",
      },
    ],
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    defaultApiMode: "chat_completions",
    defaultModel: "deepseek/deepseek-v4.1-flash-1214",
    billingUrl: "https://openrouter.ai/settings/credits",
    apiKeyUrl: "https://openrouter.ai/settings/keys",
    pricingNote:
      "Multi-provider pay-as-you-go gateway with prepaid credits and per-request cost reporting.",
    suggestedModels: [
      {
        id: "deepseek/deepseek-v4.1-flash-1214",
        label: "DeepSeek V4.1 Flash 1214",
        apiMode: "chat_completions",
        pricingSummary: "$0.15 in / $0.003 cached / $0.60 out per 1M tokens",
      },
      {
        id: "meta/muse-ember-1.1",
        label: "Muse Ember 1.1",
        apiMode: "responses",
        pricingSummary: "$0.07 in / $0.002 cached / $0.35 out per 1M tokens",
      },
      {
        id: "deepseek/deepseek-v4.1-flash",
        label: "DeepSeek V4.1 Flash",
        apiMode: "chat_completions",
        pricingSummary: "$0.05 in / $0.018 cached / $0.48 out per 1M tokens",
      },
      {
        id: "meta/muse-ember",
        label: "Muse Ember 1.0",
        apiMode: "responses",
        pricingSummary: "$0.10 in / $0.004 cached / $0.50 out per 1M tokens",
      },
    ],
  },
  {
    id: "deepseek",
    label: "DeepSeek Direct",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    defaultApiMode: "chat_completions",
    defaultModel: "deepseek-chat",
    billingUrl: "https://platform.deepseek.com/usage",
    apiKeyUrl: "https://platform.deepseek.com/api_keys",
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
    billingUrl:
      "https://platform.openai.com/settings/organization/billing/overview",
    apiKeyUrl: "https://platform.openai.com/api-keys",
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
    billingUrl: "https://console.anthropic.com/settings/billing",
    apiKeyUrl: "https://console.anthropic.com/settings/keys",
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
    id: "google",
    label: "Google Gemini",
    // Gemini's OpenAI-compatible endpoint, so no separate client is needed.
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultApiMode: "chat_completions",
    defaultModel: "gemini-3.8-flash",
    billingUrl: "https://aistudio.google.com/usage",
    apiKeyUrl: "https://aistudio.google.com/apikey",
    suggestedModels: [
      {
        id: "gemini-3.8-flash",
        label: "Gemini 3.8 Flash",
        apiMode: "chat_completions",
      },
      {
        id: "gemini-pro-latest",
        label: "Gemini Pro",
        apiMode: "chat_completions",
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

/** One-click paid destinations when migrating off retired/free promo routes (such as muse-ember-1.1-free). */
export const AI_PAID_SWITCH_OPTIONS: readonly AiPaidSwitchOption[] = [
  {
    id: "meta_ai_muse_ember_1_1",
    label: "Meta Model API · muse-ember-1.1",
    detail: "$0.07 in / $0.002 cached / $0.35 out per 1M tokens",
    providerId: "meta_ai",
    baseUrl: "https://api.meta.ai/v1",
    apiMode: "responses",
    model: "muse-ember-1.1",
  },
  {
    id: "opencode_zen_deepseek_v4_1_flash",
    label: "OpenCode Zen · deepseek-v4.1-flash",
    detail: "$0.12 in / $0.0024 cached / $0.48 out per 1M tokens",
    providerId: "opencode_zen",
    baseUrl: "https://opencode.ai/zen/v1",
    apiMode: "chat_completions",
    model: "deepseek-v4.1-flash",
  },
  {
    id: "opencode_go_deepseek_v4_1_flash",
    label: "OpenCode Go · deepseek-v4.1-flash",
    detail: "Included in Go plan ($0.15 / $0.60 list)",
    providerId: "opencode_go",
    baseUrl: "https://opencode.ai/zen/go/v1",
    apiMode: "chat_completions",
    model: "deepseek-v4.1-flash",
  },
  {
    id: "openrouter_deepseek_v4_1_flash_1214",
    label: "OpenRouter · deepseek-v4.1-flash-1214",
    detail: "$0.15 in / $0.003 cached / $0.60 out per 1M tokens",
    providerId: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    apiMode: "chat_completions",
    model: "deepseek/deepseek-v4.1-flash-1214",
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
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    if (host === "opencode.ai" || host.endsWith(".opencode.ai")) {
      const isZenPayAsYouGo =
        (pathname.startsWith("/zen") || pathname.startsWith("/inference")) &&
        !pathname.includes("/go/") &&
        !pathname.endsWith("/go");
      return isZenPayAsYouGo ? "opencode_zen" : "opencode_go";
    }
    if (
      host === "api.meta.ai" ||
      host === "meta.ai" ||
      host.endsWith(".meta.ai")
    ) {
      return "meta_ai";
    }
    if (host === "openrouter.ai" || host.endsWith(".openrouter.ai")) {
      return "openrouter";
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
    if (host === "generativelanguage.googleapis.com") {
      return "google";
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
    model: z.string().trim().max(200).default("muse-ember-1.1"),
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

export const AiProviderQuotaSnapshotSchema = z.object({
  /** Billing or plan label reported by the provider (for example "go", "zen", "meta_ai"). */
  billingSource: z.string().nullable().default(null),
  /** Remaining credit/allowance balance in USD when reported by the endpoint. */
  remainingUsd: z.number().finite().nonnegative().nullable().default(null),
  /** Total credit/allowance limit in USD when reported by the endpoint. */
  limitUsd: z.number().finite().nonnegative().nullable().default(null),
  /** Used credit/allowance in USD when reported by the endpoint. */
  usedUsd: z.number().finite().nonnegative().nullable().default(null),
  /** Per-request allowance charge (e.g. OpenCode `usage.opencode.allowance`), when returned. */
  requestAllowanceUsd: z
    .number()
    .finite()
    .nonnegative()
    .nullable()
    .default(null),
  /** Rate-limit remaining requests from `x-ratelimit-remaining-requests`. */
  rateLimitRemainingRequests: z
    .number()
    .int()
    .nonnegative()
    .nullable()
    .default(null),
  /** Rate-limit request ceiling from `x-ratelimit-limit-requests`. */
  rateLimitLimitRequests: z
    .number()
    .int()
    .nonnegative()
    .nullable()
    .default(null),
  /** Rate-limit remaining tokens from `x-ratelimit-remaining-tokens`. */
  rateLimitRemainingTokens: z
    .number()
    .int()
    .nonnegative()
    .nullable()
    .default(null),
  /** Rate-limit token ceiling from `x-ratelimit-limit-tokens`. */
  rateLimitLimitTokens: z.number().int().nonnegative().nullable().default(null),
  /** Short human-readable summary of the provider-reported allowance/quota. */
  summary: z.string().nullable().default(null),
  observedAt: z.string(),
});
export type AiProviderQuotaSnapshot = z.infer<
  typeof AiProviderQuotaSnapshotSchema
>;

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
  /** Upstream HTTP status when a response was received (e.g. 404 for retired models). */
  httpStatus: z.number().int().positive().nullable().optional(),
  /** Provider-reported allowance, credit balance, or rate-limit headroom when returned. */
  providerQuota: AiProviderQuotaSnapshotSchema.nullable().optional(),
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
