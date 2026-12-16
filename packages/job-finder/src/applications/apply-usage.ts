import type {
  ApplicationApplyUsageTotals,
  ApplyAgentTiming,
  ApplyExecutionResult,
  ModelUsageTotals,
} from "@nestor/contracts";

const empty = (): ModelUsageTotals => ({
  calls: 0,
  unreportedCalls: 0,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  reasoningTokens: 0,
});
function fromTiming(timing: ApplyAgentTiming | undefined): ModelUsageTotals {
  if (!timing) return { ...empty(), calls: 1, unreportedCalls: 1 };
  const calls = Math.max(
    timing.modelTurns + timing.auxiliaryModelCalls,
    timing.transportCalls ?? 0,
  );
  return {
    ...empty(),
    ...timing.tokenUsage,
    calls,
    unreportedCalls: timing.tokenUsage?.unreportedCalls ?? calls,
  };
}
type UsageLike = Omit<ModelUsageTotals, "estimated"> & {
  estimated?:
    | {
        calls?: number | undefined;
        inputTokens?: number | undefined;
        outputTokens?: number | undefined;
        method: "utf8_bytes_div_4_visible_only";
      }
    | undefined;
};

function addUsageTotals(
  left: UsageLike,
  right: UsageLike,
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

/**
 * Marks this run's timing with its preparation attempt, so its per-request
 * calls read as one attempt of several rather than one attempt's spike.
 */
export function stampApplyTimingAttempt(
  timing: ApplyAgentTiming,
  preparationAttempts: number,
): ApplyAgentTiming {
  const attemptIndex = Math.max(1, Math.floor(preparationAttempts));
  return {
    ...timing,
    preparationAttempts: attemptIndex,
    requests: timing.requests.map((request) => ({
      ...request,
      attemptIndex: request.attemptIndex ?? attemptIndex,
    })),
  };
}

/** Retain earlier preparations and interrupted attempts; this scope counts actual provider requests, including letters and retries. */
export function accumulateApplyUsage(
  previous:
    | Pick<ApplyExecutionResult, "agentTiming" | "applyUsageTotals">
    | undefined,
  observed: ModelUsageTotals,
  interruptedAttempts: readonly ModelUsageTotals[] = [],
): ApplicationApplyUsageTotals {
  let totals: UsageLike =
    previous?.applyUsageTotals ??
    (previous ? fromTiming(previous.agentTiming) : empty());
  let preparationAttempts =
    previous?.applyUsageTotals?.preparationAttempts ?? (previous ? 1 : 0);
  for (const interrupted of interruptedAttempts) {
    if (
      interrupted.calls <= 0 &&
      interrupted.inputTokens <= 0 &&
      interrupted.outputTokens <= 0
    )
      continue;
    totals = addUsageTotals(totals, interrupted);
    preparationAttempts += 1;
  }
  return {
    ...addUsageTotals(totals, observed),
    preparationAttempts: preparationAttempts + 1,
  };
}
