import type {
  JobStage,
  RescoreSavedJobsPreview,
  RescoreSavedScope,
} from "@nestor/contracts";
import type { Statements } from "../shared/statements";
import { READY_FOR_FIT, ACTIVE_OR_OPEN_APPLICATION } from "./fit-rules";
import type { RescorePreviewRouteInfo } from "../shared/store";

const RESCORE_BATCH_TOKENS = 50_000;

const RESCORE_BATCH_JOBS = 48;

const RESCORE_CHARS_PER_TOKEN = 3.5;

const RESCORE_BATCH_JOB_MARGIN_TOKENS = 500;

const RESCORE_WIRE_JOB_WRAPPER_TOKENS = 120;

const RESCORE_BASE_PREFIX_TOKENS = 2_400;

const RESCORE_MIN_BATCH_ROOM_TOKENS = 5_000;

const RESCORE_OUTPUT_TOKENS_PER_JOB = 1_000;

const RESCORE_RATE_INPUT_UNCACHED_PER_1M = 0.15;

const RESCORE_RATE_INPUT_CACHED_PER_1M = 0.003;

const RESCORE_RATE_OUTPUT_PER_1M = 0.6;

const RESCORE_EMBER_RATE_INPUT_UNCACHED_PER_1M = 0.07;

const RESCORE_EMBER_RATE_INPUT_CACHED_PER_1M = 0.002;

const RESCORE_EMBER_RATE_OUTPUT_PER_1M = 0.35;

const RESCORE_OPENCODE_GO_ALLOWANCE_MULTIPLIER = 0.6;

const RESCORE_MODEL_LABEL = "deepseek-v4.1-flash";

function roundUsd(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function savedRescoreWhere(scope: RescoreSavedScope): string {
  const stageFilter =
    scope === "found_and_hidden"
      ? "(j.stage = 'found' OR (j.stage = 'hidden' AND (j.hide_owner = 'age_retention' OR j.fit_score >= 0)))"
      : "j.stage = 'found'";
  const staleFilter =
    scope === "missing_and_stale"
      ? ` AND (${READY_FOR_FIT} OR (j.fit_score >= 0 AND j.fit_stale = 4))`
      : "";
  return `${stageFilter}${staleFilter} AND NOT ${ACTIVE_OR_OPEN_APPLICATION} AND j.hide_owner IS NOT 'closed_listing' AND coalesce(j.stage_note, '') NOT LIKE 'Closed:%'`;
}

export const RESCORABLE_FIT = `(${READY_FOR_FIT} OR (j.fit_score >= 0 AND j.fit_stale IN (0, 4)))`;

function rescoreRows(scope: RescoreSavedScope, ids?: readonly number[]) {
  const base = savedRescoreWhere(scope);
  return ids === undefined
    ? { where: base, params: [] }
    : {
        where: `${base} AND j.id IN (SELECT value FROM json_each(?))`,
        params: [JSON.stringify(ids)],
      };
}

/** Resolve an empty confirmation without reading descriptions or starting AI. */
export function hasSavedJobsToRescore(
  sql: Statements,
  scope: RescoreSavedScope,
  ids?: readonly number[],
) {
  const { where, params } = rescoreRows(scope, ids);
  return Boolean(
    sql(`SELECT 1 FROM jobs j JOIN job_details d ON d.job_id=j.id
         WHERE ${where} AND ${RESCORABLE_FIT} LIMIT 1`).get(...params),
  );
}

function estimateFitPrefixTokens(sql: Statements): number {
  const row = sql(
    `SELECT
       coalesce((SELECT sum(length(value)) FROM profile_items), 0) +
       coalesce((SELECT length(body) FROM profile_resume_text WHERE id = 1), 0) +
       coalesce((SELECT sum(length(prompt) + length(answer)) FROM form_answers), 0)
       AS chars`,
  ).get() as { chars: number } | undefined;
  const chars = row?.chars ?? 0;
  return Math.min(
    RESCORE_BATCH_TOKENS - RESCORE_MIN_BATCH_ROOM_TOKENS,
    Math.ceil(chars / RESCORE_CHARS_PER_TOKEN) + RESCORE_BASE_PREFIX_TOKENS,
  );
}

function isOpenCodeGoProvider(provider: string): boolean {
  if (!provider) return false;
  try {
    const parsed = new URL(provider);
    const host = parsed.hostname.toLowerCase();
    const isOpenCodeHost =
      host === "opencode.ai" || host.endsWith(".opencode.ai");
    return isOpenCodeHost && /\/go(?:\/|$)/iu.test(parsed.pathname);
  } catch {
    return /^opencode[\s_-]+go$/iu.test(provider);
  }
}

function describeRescorePricing(route?: RescorePreviewRouteInfo): {
  modelLabel: string;
  pricingAssumption: string;
  usesBaselinePricing: boolean;
  rateInputUncachedPer1M: number;
  rateInputCachedPer1M: number;
  rateOutputPer1M: number;
  allowanceMultiplier: number;
} {
  const configuredModel = route?.model?.trim() || "";
  const configuredProvider = route?.provider?.trim() || "";
  const isOpenCodeGo = isOpenCodeGoProvider(configuredProvider);
  const isEmberFree =
    Boolean(configuredModel) &&
    /muse[-_.\s]?ember[-_.\s]?1\.1[-_.\s]?free/iu.test(configuredModel);
  if (isEmberFree && isOpenCodeGo) {
    return {
      modelLabel: configuredModel,
      pricingAssumption:
        "Estimated at $0 during the OpenCode Go Muse Ember 1.1 Free window; published paid rates ($0.07/1M uncached in, $0.002/1M cached in, $0.35/1M out) apply once billed.",
      usesBaselinePricing: false,
      rateInputUncachedPer1M: 0,
      rateInputCachedPer1M: 0,
      rateOutputPer1M: 0,
      allowanceMultiplier: 0,
    };
  }
  const isEmberPaid =
    Boolean(configuredModel) &&
    !isEmberFree &&
    /muse[-_.\s]?ember[-_.\s]?1\.1/iu.test(configuredModel);
  if (isEmberPaid) {
    return {
      modelLabel: configuredModel,
      pricingAssumption: isOpenCodeGo
        ? "Estimated from OpenCode Go Muse Ember 1.1 paid rates ($0.07/1M uncached in, $0.002/1M cached in, $0.35/1M out, 0.6× allowance); peak or plan multipliers may differ."
        : "Estimated from published Muse Ember 1.1 paid rates ($0.07/1M uncached in, $0.002/1M cached in, $0.35/1M out); provider or plan multipliers may differ.",
      usesBaselinePricing: false,
      rateInputUncachedPer1M: RESCORE_EMBER_RATE_INPUT_UNCACHED_PER_1M,
      rateInputCachedPer1M: RESCORE_EMBER_RATE_INPUT_CACHED_PER_1M,
      rateOutputPer1M: RESCORE_EMBER_RATE_OUTPUT_PER_1M,
      allowanceMultiplier: isOpenCodeGo
        ? RESCORE_OPENCODE_GO_ALLOWANCE_MULTIPLIER
        : 1,
    };
  }
  const isFlash =
    Boolean(configuredModel) &&
    /deepseek[-_.\s]?v4\.1[-_.\s]?flash/iu.test(configuredModel);
  if (isFlash && isOpenCodeGo) {
    return {
      modelLabel: configuredModel,
      pricingAssumption:
        "Estimated from off-peak OpenCode Go Flash rates ($0.15/1M uncached in, $0.003/1M cached in, $0.60/1M out, 0.6× allowance); peak or plan multipliers may differ.",
      usesBaselinePricing: false,
      rateInputUncachedPer1M: RESCORE_RATE_INPUT_UNCACHED_PER_1M,
      rateInputCachedPer1M: RESCORE_RATE_INPUT_CACHED_PER_1M,
      rateOutputPer1M: RESCORE_RATE_OUTPUT_PER_1M,
      allowanceMultiplier: RESCORE_OPENCODE_GO_ALLOWANCE_MULTIPLIER,
    };
  }
  const activeLabel = configuredModel || RESCORE_MODEL_LABEL;
  return {
    modelLabel: activeLabel,
    pricingAssumption: configuredModel
      ? `Estimated using OpenCode Go Flash baseline rates; your configured scorer (${activeLabel}) may bill at different rates.`
      : "Estimated using OpenCode Go Flash baseline rates ($0.15/1M uncached in, $0.003/1M cached in, $0.60/1M out, 0.6× allowance); active scorer pricing could not be verified and may differ.",
    usesBaselinePricing: true,
    rateInputUncachedPer1M: RESCORE_RATE_INPUT_UNCACHED_PER_1M,
    rateInputCachedPer1M: RESCORE_RATE_INPUT_CACHED_PER_1M,
    rateOutputPer1M: RESCORE_RATE_OUTPUT_PER_1M,
    allowanceMultiplier: RESCORE_OPENCODE_GO_ALLOWANCE_MULTIPLIER,
  };
}

export function previewSavedJobsRescore(
  sql: Statements,
  scope: RescoreSavedScope = "found",
  route?: RescorePreviewRouteInfo,
  ids?: readonly number[],
): RescoreSavedJobsPreview {
  const { where, params } = rescoreRows(scope, ids);
  const {
    rateInputUncachedPer1M,
    rateInputCachedPer1M,
    rateOutputPer1M,
    allowanceMultiplier,
    ...pricingMeta
  } = describeRescorePricing(route);
  const stats = sql(
    `SELECT
       count(*) AS rowCount,
       coalesce(sum(CASE WHEN j.stage = 'found' THEN 1 ELSE 0 END), 0) AS foundCount,
       coalesce(sum(CASE WHEN j.stage = 'hidden' THEN 1 ELSE 0 END), 0) AS hiddenCount,
       coalesce(sum(CASE WHEN j.fit_score >= 0 AND j.fit_stale = 0 THEN 1 ELSE 0 END), 0) AS cachedCount,
       coalesce(sum(CASE WHEN j.fit_score >= 0 AND j.fit_stale = 4 THEN 1 ELSE 0 END), 0) AS deferredCount,
       coalesce(sum(CASE WHEN j.fit_score < 0 THEN 1 ELSE 0 END), 0) AS unscoredCount,
       coalesce(sum(CASE WHEN ${READY_FOR_FIT} THEN 1 ELSE 0 END), 0) AS alreadyQueuedCount,
       coalesce(sum(length(d.description) + length(j.title) + length(j.location)), 0) AS totalListingChars
     FROM jobs j
     JOIN job_details d ON d.job_id = j.id
     WHERE ${where}
       AND ${RESCORABLE_FIT}`,
  ).get(...params) as {
    rowCount: number;
    foundCount: number;
    hiddenCount: number;
    cachedCount: number;
    deferredCount: number;
    unscoredCount: number;
    alreadyQueuedCount: number;
    totalListingChars: number;
  };
  const rowCount = stats.rowCount;
  if (rowCount === 0) {
    return {
      scope,
      rowCount: 0,
      foundCount: 0,
      hiddenCount: 0,
      cachedCount: 0,
      deferredCount: 0,
      alreadyQueuedCount: 0,
      unscoredCount: 0,
      estimatedBatches: 0,
      estimatedInputTokens: 0,
      estimatedCachedInputTokens: 0,
      estimatedOutputTokens: 0,
      estimatedListCostUsd: 0,
      estimatedAllowanceUsd: 0,
      ...pricingMeta,
    };
  }
  const prefixTokens = estimateFitPrefixTokens(sql);
  const roomPerBatch = Math.max(
    RESCORE_MIN_BATCH_ROOM_TOKENS,
    RESCORE_BATCH_TOKENS - prefixTokens,
  );
  const totalBatchJobTokens =
    Math.ceil(stats.totalListingChars / RESCORE_CHARS_PER_TOKEN) +
    rowCount * RESCORE_BATCH_JOB_MARGIN_TOKENS;
  const estimatedBatches = Math.min(
    rowCount,
    Math.max(
      1,
      Math.ceil(rowCount / RESCORE_BATCH_JOBS),
      Math.ceil(totalBatchJobTokens / roomPerBatch),
    ),
  );
  const uncachedInputTokens =
    prefixTokens +
    Math.ceil(stats.totalListingChars / RESCORE_CHARS_PER_TOKEN) +
    rowCount * RESCORE_WIRE_JOB_WRAPPER_TOKENS;
  const estimatedCachedInputTokens =
    estimatedBatches > 1 ? (estimatedBatches - 1) * prefixTokens : 0;
  const estimatedInputTokens = uncachedInputTokens + estimatedCachedInputTokens;
  const estimatedOutputTokens = rowCount * RESCORE_OUTPUT_TOKENS_PER_JOB;
  const rawListCostUsd =
    (uncachedInputTokens / 1_000_000) * rateInputUncachedPer1M +
    (estimatedCachedInputTokens / 1_000_000) * rateInputCachedPer1M +
    (estimatedOutputTokens / 1_000_000) * rateOutputPer1M;
  return {
    scope,
    rowCount,
    foundCount: stats.foundCount,
    hiddenCount: stats.hiddenCount,
    cachedCount: stats.cachedCount,
    deferredCount: stats.deferredCount,
    alreadyQueuedCount: stats.alreadyQueuedCount,
    unscoredCount: stats.unscoredCount,
    estimatedBatches,
    estimatedInputTokens,
    estimatedCachedInputTokens,
    estimatedOutputTokens,
    estimatedListCostUsd: roundUsd(rawListCostUsd),
    estimatedAllowanceUsd: roundUsd(rawListCostUsd * allowanceMultiplier),
    ...pricingMeta,
  };
}

export function queueSavedJobsRescore(
  sql: Statements,
  scope: RescoreSavedScope = "found",
  ids?: readonly number[],
): { queued: number; alreadyQueued: number; stages: JobStage[] } {
  const { where, params } = rescoreRows(scope, ids);
  const { alreadyQueued } = sql(
    `SELECT count(*) AS alreadyQueued FROM jobs j
     WHERE ${where} AND ${READY_FOR_FIT}`,
  ).get(...params) as { alreadyQueued: number };
  if (scope === "missing_and_stale") {
    // Promote only view-deferred stale Found rows (fit_stale = 4) into the
    // ready queue (fit_stale = 1). Already-current rows stay untouched and
    // reverted inputs can still reuse a matching fingerprint.
    const promoted = sql(
      `UPDATE jobs AS j SET fit_stale = 1
       WHERE ${where} AND j.fit_score >= 0 AND j.fit_stale = 4
       RETURNING stage`,
    ).all(...params) as { stage: JobStage }[];
    return {
      queued: promoted.length,
      alreadyQueued,
      stages: [...new Set(promoted.map((row) => row.stage))],
    };
  }
  // Mark newly queued (fit_stale IN (0, 4)) AND upgrade already-queued scored
  // rows (fit_stale IN (1, 2)) to fit_stale = 5 so explicit user re-scores
  // always request a fresh judgment instead of reusing the prior fingerprint,
  // while keeping cached fit_score/fit_summary visible until new scores arrive.
  const updated = sql(
    `UPDATE jobs AS j SET fit_stale = 5
     WHERE ${where} AND j.fit_score >= 0 AND j.fit_stale IN (0, 4)
     RETURNING stage`,
  ).all(...params) as { stage: JobStage }[];
  const upgraded = sql(
    `UPDATE jobs AS j SET fit_stale = 5
     WHERE ${where} AND j.fit_score >= 0 AND j.fit_stale IN (1, 2)
     RETURNING stage`,
  ).all(...params) as { stage: JobStage }[];
  const stages = [
    ...new Set([...updated, ...upgraded].map((row) => row.stage)),
  ];
  return { queued: updated.length, alreadyQueued, stages };
}
