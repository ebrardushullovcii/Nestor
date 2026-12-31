import type { AiUsageWindowTotals } from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import type { JobStore } from "../shared/store";

type WindowTotalsRow = {
  calls: number;
  okCalls: number;
  errorCalls: number;
  cancelledCalls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  estimatedCostUsd: number;
};

export function normalizeCost(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return value;
}

function toWindowTotals(row: WindowTotalsRow | undefined): AiUsageWindowTotals {
  const calls = Number(row?.calls ?? 0);
  const inputTokens = Number(row?.inputTokens ?? 0);
  const cachedInputTokens = Math.min(
    inputTokens,
    Number(row?.cachedInputTokens ?? 0),
  );
  const outputTokens = Number(row?.outputTokens ?? 0);
  const reasoningTokens = Math.min(
    outputTokens,
    Number(row?.reasoningTokens ?? 0),
  );
  return {
    calls,
    okCalls: Number(row?.okCalls ?? 0),
    errorCalls: Number(row?.errorCalls ?? 0),
    cancelledCalls: Number(row?.cancelledCalls ?? 0),
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningTokens,
    cacheHitRate: inputTokens > 0 ? cachedInputTokens / inputTokens : 0,
    reasoningShare: outputTokens > 0 ? reasoningTokens / outputTokens : 0,
    estimatedCostUsd: normalizeCost(row?.estimatedCostUsd),
  };
}

type CombinedWindowTotalsRow = {
  todayCalls: number;
  todayOkCalls: number;
  todayErrorCalls: number;
  todayCancelledCalls: number;
  todayInputTokens: number;
  todayCachedInputTokens: number;
  todayOutputTokens: number;
  todayReasoningTokens: number;
  todayEstimatedCostUsd: number;
  d7Calls: number;
  d7OkCalls: number;
  d7ErrorCalls: number;
  d7CancelledCalls: number;
  d7InputTokens: number;
  d7CachedInputTokens: number;
  d7OutputTokens: number;
  d7ReasoningTokens: number;
  d7EstimatedCostUsd: number;
  d7EarliestAt: number | null;
  d30Calls: number;
  d30OkCalls: number;
  d30ErrorCalls: number;
  d30CancelledCalls: number;
  d30InputTokens: number;
  d30CachedInputTokens: number;
  d30OutputTokens: number;
  d30ReasoningTokens: number;
  d30EstimatedCostUsd: number;
  d30EarliestAt: number | null;
};

export function queryCombinedWindowTotals(
  sql: JobStore["sql"],
  todayStartMs: number,
  sevenDaysCutoffMs: number,
  thirtyDaysCutoffMs: number,
): {
  today: AiUsageWindowTotals;
  last7d: AiUsageWindowTotals;
  last30d: AiUsageWindowTotals;
  d7EarliestAt: number | null;
  d30EarliestAt: number | null;
} {
  const minCutoff = Math.min(
    todayStartMs,
    sevenDaysCutoffMs,
    thirtyDaysCutoffMs,
  );
  const row = sql(
    `SELECT
        COALESCE(SUM(CASE WHEN created_at >= ?2 THEN 1 ELSE 0 END), 0) AS todayCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?2 AND status = 'ok' THEN 1 ELSE 0 END), 0) AS todayOkCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?2 AND status = 'error' THEN 1 ELSE 0 END), 0) AS todayErrorCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?2 AND status = 'cancelled' THEN 1 ELSE 0 END), 0) AS todayCancelledCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?2 THEN input_tokens ELSE 0 END), 0) AS todayInputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?2 THEN cached_input_tokens ELSE 0 END), 0) AS todayCachedInputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?2 THEN output_tokens ELSE 0 END), 0) AS todayOutputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?2 THEN reasoning_tokens ELSE 0 END), 0) AS todayReasoningTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?2 THEN estimated_cost_usd ELSE 0 END), 0) AS todayEstimatedCostUsd,
        COALESCE(SUM(CASE WHEN created_at >= ?3 THEN 1 ELSE 0 END), 0) AS d7Calls,
        COALESCE(SUM(CASE WHEN created_at >= ?3 AND status = 'ok' THEN 1 ELSE 0 END), 0) AS d7OkCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?3 AND status = 'error' THEN 1 ELSE 0 END), 0) AS d7ErrorCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?3 AND status = 'cancelled' THEN 1 ELSE 0 END), 0) AS d7CancelledCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?3 THEN input_tokens ELSE 0 END), 0) AS d7InputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?3 THEN cached_input_tokens ELSE 0 END), 0) AS d7CachedInputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?3 THEN output_tokens ELSE 0 END), 0) AS d7OutputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?3 THEN reasoning_tokens ELSE 0 END), 0) AS d7ReasoningTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?3 THEN estimated_cost_usd ELSE 0 END), 0) AS d7EstimatedCostUsd,
        MIN(CASE WHEN created_at >= ?3 THEN created_at END) AS d7EarliestAt,
        COALESCE(SUM(CASE WHEN created_at >= ?4 THEN 1 ELSE 0 END), 0) AS d30Calls,
        COALESCE(SUM(CASE WHEN created_at >= ?4 AND status = 'ok' THEN 1 ELSE 0 END), 0) AS d30OkCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?4 AND status = 'error' THEN 1 ELSE 0 END), 0) AS d30ErrorCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?4 AND status = 'cancelled' THEN 1 ELSE 0 END), 0) AS d30CancelledCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?4 THEN input_tokens ELSE 0 END), 0) AS d30InputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?4 THEN cached_input_tokens ELSE 0 END), 0) AS d30CachedInputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?4 THEN output_tokens ELSE 0 END), 0) AS d30OutputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?4 THEN reasoning_tokens ELSE 0 END), 0) AS d30ReasoningTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?4 THEN estimated_cost_usd ELSE 0 END), 0) AS d30EstimatedCostUsd,
        MIN(CASE WHEN created_at >= ?4 THEN created_at END) AS d30EarliestAt
      FROM ai_usage
      WHERE created_at >= ?1`,
  ).get(minCutoff, todayStartMs, sevenDaysCutoffMs, thirtyDaysCutoffMs) as
    | CombinedWindowTotalsRow
    | undefined;
  return {
    today: toWindowTotals(
      row
        ? {
            calls: row.todayCalls,
            okCalls: row.todayOkCalls,
            errorCalls: row.todayErrorCalls,
            cancelledCalls: row.todayCancelledCalls,
            inputTokens: row.todayInputTokens,
            cachedInputTokens: row.todayCachedInputTokens,
            outputTokens: row.todayOutputTokens,
            reasoningTokens: row.todayReasoningTokens,
            estimatedCostUsd: row.todayEstimatedCostUsd,
          }
        : undefined,
    ),
    last7d: toWindowTotals(
      row
        ? {
            calls: row.d7Calls,
            okCalls: row.d7OkCalls,
            errorCalls: row.d7ErrorCalls,
            cancelledCalls: row.d7CancelledCalls,
            inputTokens: row.d7InputTokens,
            cachedInputTokens: row.d7CachedInputTokens,
            outputTokens: row.d7OutputTokens,
            reasoningTokens: row.d7ReasoningTokens,
            estimatedCostUsd: row.d7EstimatedCostUsd,
          }
        : undefined,
    ),
    last30d: toWindowTotals(
      row
        ? {
            calls: row.d30Calls,
            okCalls: row.d30OkCalls,
            errorCalls: row.d30ErrorCalls,
            cancelledCalls: row.d30CancelledCalls,
            inputTokens: row.d30InputTokens,
            cachedInputTokens: row.d30CachedInputTokens,
            outputTokens: row.d30OutputTokens,
            reasoningTokens: row.d30ReasoningTokens,
            estimatedCostUsd: row.d30EstimatedCostUsd,
          }
        : undefined,
    ),
    d7EarliestAt:
      row?.d7EarliestAt === null || row?.d7EarliestAt === undefined
        ? null
        : Number(row.d7EarliestAt),
    d30EarliestAt:
      row?.d30EarliestAt === null || row?.d30EarliestAt === undefined
        ? null
        : Number(row.d30EarliestAt),
  };
}

export function queryWindowTotals(
  sql: JobStore["sql"],
  whereSql: string,
  ...params: SQLInputValue[]
): AiUsageWindowTotals {
  const row = sql(
    `SELECT
        COUNT(*) AS calls,
        COALESCE(SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END), 0) AS okCalls,
        COALESCE(SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END), 0) AS errorCalls,
        COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0) AS cancelledCalls,
        COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(cached_input_tokens), 0) AS cachedInputTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        COALESCE(SUM(reasoning_tokens), 0) AS reasoningTokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS estimatedCostUsd
      FROM ai_usage
      WHERE ${whereSql}`,
  ).get(...params) as WindowTotalsRow | undefined;
  return toWindowTotals(row);
}

export const DAY_MS = 86_400_000;
