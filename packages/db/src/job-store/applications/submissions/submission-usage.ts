import {
  ApplicationAttemptProgressSchema,
  type ApplicationApplyUsageTotals,
  type ApplicationAttemptProgress,
  type ApplyExecutionResult,
  type ModelUsageTotals,
} from "@nestor/contracts";
import type { JobStore } from "../../shared/store";

function addUsage(
  left: ModelUsageTotals,
  right: ModelUsageTotals,
): ModelUsageTotals {
  return {
    calls: left.calls + right.calls,
    unreportedCalls: left.unreportedCalls + right.unreportedCalls,
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    cachedInputTokens: left.cachedInputTokens + right.cachedInputTokens,
    reasoningTokens: left.reasoningTokens + right.reasoningTokens,
    ...(left.estimated || right.estimated
      ? {
          estimated: {
            calls: (left.estimated?.calls ?? 0) + (right.estimated?.calls ?? 0),
            inputTokens:
              (left.estimated?.inputTokens ?? 0) +
              (right.estimated?.inputTokens ?? 0),
            outputTokens:
              (left.estimated?.outputTokens ?? 0) +
              (right.estimated?.outputTokens ?? 0),
            method: "utf8_bytes_div_4_visible_only" as const,
          },
        }
      : {}),
  };
}

export function mergeMonotonicUsage(
  existing: ApplyExecutionResult["applyUsageTotals"] | null | undefined,
  candidate: ModelUsageTotals,
  preparationAttempts: number,
): ApplicationApplyUsageTotals {
  if (!existing) {
    return {
      ...candidate,
      preparationAttempts: Math.max(1, preparationAttempts),
    };
  }
  const hasEstimated = Boolean(existing.estimated || candidate.estimated);
  return {
    calls: Math.max(existing.calls, candidate.calls),
    unreportedCalls: Math.max(
      existing.unreportedCalls,
      candidate.unreportedCalls,
    ),
    inputTokens: Math.max(existing.inputTokens, candidate.inputTokens),
    outputTokens: Math.max(existing.outputTokens, candidate.outputTokens),
    cachedInputTokens: Math.max(
      existing.cachedInputTokens,
      candidate.cachedInputTokens,
    ),
    reasoningTokens: Math.max(
      existing.reasoningTokens,
      candidate.reasoningTokens,
    ),
    ...(hasEstimated
      ? {
          estimated: {
            calls: Math.max(
              existing.estimated?.calls ?? 0,
              candidate.estimated?.calls ?? 0,
            ),
            inputTokens: Math.max(
              existing.estimated?.inputTokens ?? 0,
              candidate.estimated?.inputTokens ?? 0,
            ),
            outputTokens: Math.max(
              existing.estimated?.outputTokens ?? 0,
              candidate.estimated?.outputTokens ?? 0,
            ),
            method: "utf8_bytes_div_4_visible_only" as const,
          },
        }
      : {}),
    preparationAttempts: Math.max(
      existing.preparationAttempts,
      preparationAttempts,
    ),
  };
}

export function loadCumulativeProgressUsage(
  sql: JobStore["sql"],
  applicationId: number,
  throughAttempt: number,
): {
  totals: ModelUsageTotals | null;
  attemptCount: number;
  targetProgress: ApplicationAttemptProgress | null;
} {
  const rows = sql(
    `SELECT attempt, progress_json FROM application_attempt_progress
     WHERE application_id = ? AND attempt <= ? ORDER BY attempt ASC`,
  ).all(applicationId, throughAttempt) as {
    attempt: number;
    progress_json: string;
  }[];
  let totals: ModelUsageTotals | null = null;
  let attemptCount = 0;
  let targetProgress: ApplicationAttemptProgress | null = null;
  for (const row of rows) {
    let parsed: ApplicationAttemptProgress | null = null;
    try {
      const checked = ApplicationAttemptProgressSchema.safeParse(
        JSON.parse(row.progress_json),
      );
      if (checked.success) parsed = checked.data;
    } catch {
      parsed = null;
    }
    if (!parsed) continue;
    if (row.attempt === throughAttempt) targetProgress = parsed;
    if (parsed.usage && parsed.usage.calls > 0) {
      totals = totals ? addUsage(totals, parsed.usage) : parsed.usage;
      attemptCount += 1;
    }
  }
  return { totals, attemptCount, targetProgress };
}
