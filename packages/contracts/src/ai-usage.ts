import { z } from "zod";

export const AiUsageStatusSchema = z.enum(["ok", "error", "cancelled"]);
export type AiUsageStatus = z.infer<typeof AiUsageStatusSchema>;

export const AiUsageStageBucketSchema = z.enum([
  "discovery",
  "fit",
  "writing",
  "apply",
  "assistant",
  "other",
]);
export type AiUsageStageBucket = z.infer<typeof AiUsageStageBucketSchema>;

export const AiUsageRecordInputSchema = z
  .object({
    requestId: z.string().trim().min(1).max(200),
    attempt: z.number().int().min(1).default(1),
    createdAt: z.number().int().nonnegative(),
    purpose: z.string().trim().min(1).max(240),
    provider: z.string().trim().min(1).max(300),
    model: z.string().trim().min(1).max(200),
    reasoningEffort: z.string().trim().max(40).nullable().optional(),
    inputTokens: z.number().int().nonnegative().default(0),
    cachedInputTokens: z.number().int().nonnegative().default(0),
    outputTokens: z.number().int().nonnegative().default(0),
    reasoningTokens: z.number().int().nonnegative().default(0),
    estimatedCostUsd: z.number().finite().nonnegative().default(0),
    searchId: z.string().trim().max(120).nullable().optional(),
    siteId: z.number().int().positive().nullable().optional(),
    jobId: z.number().int().positive().nullable().optional(),
    applicationId: z.number().int().positive().nullable().optional(),
    status: AiUsageStatusSchema,
  })
  .strict();
export type AiUsageRecordInput = z.input<typeof AiUsageRecordInputSchema>;

export const AiUsageWindowTotalsSchema = z.object({
  calls: z.number().int().nonnegative(),
  okCalls: z.number().int().nonnegative(),
  errorCalls: z.number().int().nonnegative(),
  cancelledCalls: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  reasoningTokens: z.number().int().nonnegative(),
  cacheHitRate: z.number().finite().min(0).max(1),
  reasoningShare: z.number().finite().min(0).max(1),
  estimatedCostUsd: z.number().finite().nonnegative(),
});
export type AiUsageWindowTotals = z.infer<typeof AiUsageWindowTotalsSchema>;

const AiUsageBreakdownCountersSchema = z.object({
  calls: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  reasoningTokens: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().finite().nonnegative(),
});

export const AiUsageStageBreakdownSchema =
  AiUsageBreakdownCountersSchema.extend({
    stage: AiUsageStageBucketSchema,
  });
export type AiUsageStageBreakdown = z.infer<typeof AiUsageStageBreakdownSchema>;

export const AiUsagePurposeBreakdownSchema =
  AiUsageBreakdownCountersSchema.extend({
    purpose: z.string(),
    stage: AiUsageStageBucketSchema,
  });
export type AiUsagePurposeBreakdown = z.infer<
  typeof AiUsagePurposeBreakdownSchema
>;

export const AiUsageModelBreakdownSchema =
  AiUsageBreakdownCountersSchema.extend({
    provider: z.string(),
    model: z.string(),
  });
export type AiUsageModelBreakdown = z.infer<typeof AiUsageModelBreakdownSchema>;

export const AiUsageSiteBreakdownSchema = AiUsageBreakdownCountersSchema.extend(
  {
    siteId: z.number().int().positive(),
  },
);
export type AiUsageSiteBreakdown = z.infer<typeof AiUsageSiteBreakdownSchema>;

export const AiUsageSummaryQuerySchema = z
  .object({
    windowDays: z.number().int().min(1).max(365).default(30),
  })
  .strict();
export type AiUsageSummaryQuery = z.input<typeof AiUsageSummaryQuerySchema>;

export const AiUsageSummarySchema = z.object({
  generatedAt: z.string(),
  windowDays: z.number().int().min(1).max(365),
  today: AiUsageWindowTotalsSchema,
  last7d: AiUsageWindowTotalsSchema,
  last30d: AiUsageWindowTotalsSchema,
  byStage: z.array(AiUsageStageBreakdownSchema),
  byPurpose: z.array(AiUsagePurposeBreakdownSchema),
  byModel: z.array(AiUsageModelBreakdownSchema),
  bySite: z.array(AiUsageSiteBreakdownSchema),
});
export type AiUsageSummary = z.infer<typeof AiUsageSummarySchema>;

export const AiUsageSearchQuerySchema = z
  .object({
    searchId: z.string().trim().min(1).max(120),
  })
  .strict();
export type AiUsageSearchQuery = z.input<typeof AiUsageSearchQuerySchema>;

export const AiUsageSearchSummarySchema = z.object({
  searchId: z.string(),
  totals: AiUsageWindowTotalsSchema,
  byPurpose: z.array(AiUsagePurposeBreakdownSchema),
  byModel: z.array(AiUsageModelBreakdownSchema),
  bySite: z.array(AiUsageSiteBreakdownSchema),
});
export type AiUsageSearchSummary = z.infer<typeof AiUsageSearchSummarySchema>;

export const JobSiteYieldMetricsSchema = z.object({
  siteId: z.number().int().positive(),
  windowDays: z.number().int().min(1).max(365),
  spendUsd: z.number().finite().nonnegative(),
  aiCalls: z.number().int().nonnegative(),
  jobsFound: z.number().int().nonnegative(),
  fit65Found: z.number().int().nonnegative(),
  /**
   * Jobs in jobsFound that no other job site listed: the openings this site
   * alone added. Absent from older responses.
   */
  jobsOnlyHere: z.number().int().nonnegative().optional(),
  /** fit65Found jobs that no other job site listed. */
  fit65OnlyHere: z.number().int().nonnegative().optional(),
  costPerFit65Usd: z.number().finite().nonnegative().nullable(),
  applicationsStarted: z.number().int().nonnegative(),
  applicationsSubmitted: z.number().int().nonnegative(),
  submitRate: z.number().finite().min(0).max(1).nullable(),
});
export type JobSiteYieldMetrics = z.infer<typeof JobSiteYieldMetricsSchema>;

export const JobSiteYieldMetricsQuerySchema = z
  .object({
    windowDays: z.number().int().min(1).max(365).default(30),
    siteIds: z.array(z.number().int().positive()).max(500).optional(),
  })
  .strict();
export type JobSiteYieldMetricsQuery = z.input<
  typeof JobSiteYieldMetricsQuerySchema
>;

export const JobSiteYieldMetricsResponseSchema = z.object({
  windowDays: z.number().int().min(1).max(365),
  generatedAt: z.string(),
  bySiteId: z.record(z.string(), JobSiteYieldMetricsSchema),
});
export type JobSiteYieldMetricsResponse = z.infer<
  typeof JobSiteYieldMetricsResponseSchema
>;

/** Maps raw request `purpose` strings (including `<task>:<tools>` forms) to high-level product stages. */
export function classifyAiUsageStage(purpose: string): AiUsageStageBucket {
  const normalized = purpose.trim().toLowerCase();
  if (!normalized) return "other";
  const head = (normalized.split(":")[0] ?? normalized).trim();
  if (
    head === "apply" ||
    head.startsWith("apply_") ||
    head.startsWith("application")
  ) {
    return "apply";
  }
  if (
    head === "fit_batch" ||
    head === "fit" ||
    head === "job_fit" ||
    head.includes("assessjobfit") ||
    head.includes("judgejobfit")
  ) {
    return "fit";
  }
  if (
    head === "resume_writer" ||
    head === "resume_import" ||
    head === "resume_edit" ||
    head === "claim_check" ||
    head.includes("resume") ||
    head.includes("claim") ||
    head.includes("tailor")
  ) {
    return "writing";
  }
  if (
    head === "search" ||
    head === "listing_screen" ||
    head === "page_read" ||
    head === "listing_read" ||
    head === "extract" ||
    head === "extractjobsfrompage" ||
    head.startsWith("search_") ||
    head.startsWith("listing_") ||
    head.startsWith("site_") ||
    head.includes("extractjobs") ||
    head.includes("directory") ||
    head.includes("pagination")
  ) {
    return "discovery";
  }
  if (
    head === "assistant" ||
    head === "assistant_chat" ||
    head === "chat" ||
    head.includes("assistant") ||
    head.includes("copilot")
  ) {
    return "assistant";
  }
  return "other";
}

interface ModelTokenRatesPerMillion {
  uncachedInput: number;
  cachedInput: number;
  cacheWriteInput?: number;
  output: number;
}

function isOpenCodeZenProvider(provider: string): boolean {
  if (!provider) return false;
  if (provider === "opencode_zen" || provider.includes("opencode_zen")) {
    return true;
  }
  if (!provider.includes("opencode.ai")) {
    return false;
  }
  const hasGoSegment =
    provider.includes("/go/") || provider.endsWith("/go");
  return (
    !hasGoSegment &&
    (provider.includes("/zen") || provider.includes("/inference"))
  );
}

function resolveModelRates(input: {
  provider?: string | null | undefined;
  model: string;
}): ModelTokenRatesPerMillion | null {
  const fullModel = input.model.trim().toLowerCase();
  const provider = (input.provider ?? "").trim().toLowerCase();
  if (!fullModel) return null;
  if (fullModel.endsWith("-free") || fullModel.endsWith(":free")) {
    return { uncachedInput: 0, cachedInput: 0, output: 0 };
  }
  const slashIndex = fullModel.indexOf("/");
  const model = slashIndex >= 0 ? fullModel.slice(slashIndex + 1) : fullModel;
  if (model === "muse-ember-1.1" || model.startsWith("muse-ember-1.1-")) {
    return { uncachedInput: 0.07, cachedInput: 0.002, output: 0.35 };
  }
  if (model === "muse-ember-1.0" || model === "muse-ember") {
    return { uncachedInput: 0.1, cachedInput: 0.004, output: 0.5 };
  }
  if (model.startsWith("muse-ember")) {
    return { uncachedInput: 0.07, cachedInput: 0.002, output: 0.35 };
  }
  if (model.startsWith("deepseek-v4") || model.includes("deepseek-v4")) {
    if (model.includes("ultra-fast")) {
      return { uncachedInput: 1.2, cachedInput: 0.024, output: 4.8 };
    }
    if (model.includes("-fast")) {
      return { uncachedInput: 0.6, cachedInput: 0.012, output: 2.4 };
    }
    if (model.includes("-pro")) {
      return { uncachedInput: 1.74, cachedInput: 0.145, output: 3.48 };
    }
    if (isOpenCodeZenProvider(provider)) {
      return { uncachedInput: 0.12, cachedInput: 0.0024, output: 0.48 };
    }
    return { uncachedInput: 0.15, cachedInput: 0.003, output: 0.6 };
  }
  if (model.startsWith("deepseek")) {
    if (isOpenCodeZenProvider(provider)) {
      return { uncachedInput: 0.12, cachedInput: 0.0024, output: 0.48 };
    }
    if (provider.includes("opencode.ai") || provider.includes("opencode_go")) {
      return { uncachedInput: 0.15, cachedInput: 0.003, output: 0.6 };
    }
    return { uncachedInput: 0.28, cachedInput: 0.028, output: 0.42 };
  }
  if (model.startsWith("muse-spark")) {
    if (model.includes("-contributor")) {
      return { uncachedInput: 0.1, cachedInput: 0.002, output: 0.2 };
    }
    return { uncachedInput: 1.25, cachedInput: 0.15, output: 4.25 };
  }
  if (
    model.startsWith("gpt-6") ||
    model.startsWith("gpt-5.6") ||
    model.startsWith("gpt-5")
  ) {
    if (model.includes("mini")) {
      return { uncachedInput: 0.25, cachedInput: 0.025, output: 2.0 };
    }
    if (model.includes("nano")) {
      return { uncachedInput: 0.05, cachedInput: 0.005, output: 0.4 };
    }
    return { uncachedInput: 2.0, cachedInput: 0.1, output: 10.0 };
  }
  if (model.startsWith("gpt-4.1-mini")) {
    return { uncachedInput: 0.4, cachedInput: 0.1, output: 1.6 };
  }
  if (model.startsWith("gpt-4.1-nano")) {
    return { uncachedInput: 0.1, cachedInput: 0.025, output: 0.4 };
  }
  if (model.startsWith("gpt-4.1") || model.startsWith("gpt-4o")) {
    if (model.includes("mini")) {
      return { uncachedInput: 0.15, cachedInput: 0.075, output: 0.6 };
    }
    return { uncachedInput: 2.0, cachedInput: 0.5, output: 8.0 };
  }
  if (model.startsWith("claude-opus")) {
    return {
      uncachedInput: 4.0,
      cachedInput: 0.2,
      cacheWriteInput: 5.0,
      output: 20.0,
    };
  }
  if (model.startsWith("claude-sonnet")) {
    return {
      uncachedInput: 3.0,
      cachedInput: 0.3,
      cacheWriteInput: 3.75,
      output: 15.0,
    };
  }
  if (model.startsWith("claude-haiku")) {
    return {
      uncachedInput: 0.8,
      cachedInput: 0.08,
      cacheWriteInput: 1.0,
      output: 4.0,
    };
  }
  return null;
}

/**
 * Estimates USD list cost from provider-reported token counts (or uses the
 * provider's own reported list cost when present). Unknown models return 0
 * rather than inventing an estimate for custom/local gateways.
 */
export function estimateAiUsageCostUsd(input: {
  provider?: string | null | undefined;
  model: string;
  inputTokens: number;
  cachedInputTokens?: number | undefined;
  cacheWriteInputTokens?: number | undefined;
  outputTokens: number;
  providerReportedCostUsd?: number | null | undefined;
}): number {
  if (
    typeof input.providerReportedCostUsd === "number" &&
    Number.isFinite(input.providerReportedCostUsd) &&
    input.providerReportedCostUsd >= 0
  ) {
    return input.providerReportedCostUsd;
  }
  const rates = resolveModelRates(input);
  if (!rates) return 0;
  const inputTokens = Math.max(0, input.inputTokens);
  const cachedInputTokens = Math.min(
    inputTokens,
    Math.max(0, input.cachedInputTokens ?? 0),
  );
  const cacheWriteInputTokens = Math.min(
    Math.max(0, inputTokens - cachedInputTokens),
    Math.max(0, input.cacheWriteInputTokens ?? 0),
  );
  const uncachedInputTokens = Math.max(
    0,
    inputTokens - cachedInputTokens - cacheWriteInputTokens,
  );
  const outputTokens = Math.max(0, input.outputTokens);
  const cost =
    (uncachedInputTokens / 1_000_000) * rates.uncachedInput +
    (cachedInputTokens / 1_000_000) * rates.cachedInput +
    (cacheWriteInputTokens / 1_000_000) *
      (rates.cacheWriteInput ?? rates.uncachedInput) +
    (outputTokens / 1_000_000) * rates.output;
  return Number.isFinite(cost) && cost >= 0 ? cost : 0;
}
