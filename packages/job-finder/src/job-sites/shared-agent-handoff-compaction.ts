import { reportSelfLimitHit } from "@nestor/core";
import {
  SharedAgentCompactionPolicySchema,
  SharedAgentCompactionSnapshotSchema,
  SharedAgentHandoffCompactionSchema,
  type SharedAgentCompactionPolicy,
  type SharedAgentHandoffCompaction,
} from "@nestor/contracts";

import { uniqueStrings } from "../shared/shared";
import type { SourceInstructionFinalReviewPhaseContext } from "./source-instruction-types";

const NORMALIZED_CONTEXT_EXHAUSTED_REASON =
  "Context budget exhausted after compaction.";

function estimateTokens(value: string): number {
  return Math.ceil(value.length / 4);
}

function estimatePhaseContextTokens(
  context: SourceInstructionFinalReviewPhaseContext,
): number {
  return estimateTokens(JSON.stringify(context));
}

function getEffectiveBudgets(input: {
  policy: SharedAgentCompactionPolicy;
  modelContextWindowTokens: number | null;
}) {
  const effectiveTarget = input.modelContextWindowTokens
    ? Math.min(
        input.policy.targetTokenBudget,
        Math.max(
          1,
          input.modelContextWindowTokens -
            input.policy.minimumResponseHeadroomTokens,
        ),
      )
    : input.policy.targetTokenBudget;

  return {
    warning: Math.min(input.policy.warningTokenBudget, effectiveTarget),
    target: effectiveTarget,
  };
}

function summarizePhaseContext(
  context: SourceInstructionFinalReviewPhaseContext,
): SourceInstructionFinalReviewPhaseContext {
  const parsedCompactionState = context.compactionState
    ? SharedAgentCompactionSnapshotSchema.safeParse(context.compactionState)
    : null;

  return {
    ...context,
    reviewTranscript: [],
    compactionState: parsedCompactionState?.success
      ? parsedCompactionState.data
      : null,
    confirmedFacts: uniqueStrings(context.confirmedFacts),
    attemptedActions: uniqueStrings(context.attemptedActions),
  };
}

export function compactSourceInstructionReviewPhaseContexts(input: {
  phaseContexts: readonly SourceInstructionFinalReviewPhaseContext[];
  heuristicInstructionText: string;
  instructionUnderReviewText: string;
  verificationText: string;
  compactionPolicy: Partial<SharedAgentCompactionPolicy>;
  modelContextWindowTokens: number | null;
}): {
  phaseContexts: SourceInstructionFinalReviewPhaseContext[];
  handoffCompaction: SharedAgentHandoffCompaction;
} {
  const policy = SharedAgentCompactionPolicySchema.parse(
    input.compactionPolicy,
  );

  if (!policy.enabled) {
    return {
      phaseContexts: input.phaseContexts.map((context) => ({
        ...context,
        reviewTranscript: [...context.reviewTranscript],
      })),
      handoffCompaction: SharedAgentHandoffCompactionSchema.parse({
        mode: "full_context",
        keptTranscriptLineCount: input.phaseContexts.reduce(
          (sum, context) => sum + context.reviewTranscript.length,
          0,
        ),
        droppedTranscriptLineCount: 0,
        compactedPhaseContextCount: 0,
        compaction: null,
        normalizedFailureReason: null,
      }),
    };
  }

  const budgets = getEffectiveBudgets({
    policy,
    modelContextWindowTokens: input.modelContextWindowTokens,
  });
  const basePromptTokens = estimateTokens(
    [
      input.heuristicInstructionText,
      input.instructionUnderReviewText,
      input.verificationText,
    ]
      .filter(Boolean)
      .join("\n"),
  );
  const totalBefore =
    basePromptTokens +
    input.phaseContexts.reduce(
      (sum, context) => sum + estimatePhaseContextTokens(context),
      0,
    );

  if (totalBefore < budgets.warning) {
    return {
      phaseContexts: input.phaseContexts.map((context) => ({
        ...context,
        reviewTranscript: [...context.reviewTranscript],
      })),
      handoffCompaction: SharedAgentHandoffCompactionSchema.parse({
        mode: "full_context",
        keptTranscriptLineCount: input.phaseContexts.reduce(
          (sum, context) => sum + context.reviewTranscript.length,
          0,
        ),
        droppedTranscriptLineCount: 0,
        compactedPhaseContextCount: 0,
        compaction: null,
        normalizedFailureReason: null,
      }),
    };
  }

  const summarizedPhaseContexts = input.phaseContexts.map(
    summarizePhaseContext,
  );
  reportSelfLimitHit({
    limit: "source_review_context",
    kind: "context",
    value: budgets.warning,
    where: "job-finder/compactSourceInstructionReviewPhaseContexts",
  });
  const totalAfter =
    basePromptTokens +
    summarizedPhaseContexts.reduce(
      (sum, context) => sum + estimatePhaseContextTokens(context),
      0,
    );

  const totalDroppedTranscriptLines = input.phaseContexts.reduce(
    (sum, context) => sum + context.reviewTranscript.length,
    0,
  );

  return {
    phaseContexts: summarizedPhaseContexts,
    handoffCompaction: SharedAgentHandoffCompactionSchema.parse({
      mode: "summary_first",
      keptTranscriptLineCount: 0,
      droppedTranscriptLineCount: totalDroppedTranscriptLines,
      compactedPhaseContextCount: summarizedPhaseContexts.length,
      compaction: SharedAgentCompactionSnapshotSchema.parse({
        compactedAt: new Date().toISOString(),
        compactionCount: 1,
        triggerKind: "token_budget",
        estimatedTokensBefore: totalBefore,
        estimatedTokensAfter: totalAfter,
        summary:
          "Source-debug final review handoff switched to summary-first phase context to stay within budget.",
        confirmedFacts: uniqueStrings(
          summarizedPhaseContexts.flatMap((context) => context.confirmedFacts),
        ),
        blockerNotes: uniqueStrings(
          summarizedPhaseContexts.flatMap((context) =>
            context.blockerSummary ? [context.blockerSummary] : [],
          ),
        ),
        avoidStrategyFingerprints: uniqueStrings(
          summarizedPhaseContexts.flatMap(
            (context) =>
              context.compactionState?.avoidStrategyFingerprints ?? [],
          ),
        ),
        preservedContext: uniqueStrings(
          summarizedPhaseContexts.flatMap((context) => [
            `Phase ${context.phase}: ${context.resultSummary}`,
          ]),
        ),
        stickyWorkflowState: uniqueStrings(
          summarizedPhaseContexts.flatMap((context) => [
            `Phase goal: ${context.phaseGoal}`,
            ...context.successCriteria.map(
              (criterion) => `Success criterion: ${criterion}`,
            ),
          ]),
        ),
      }),
      normalizedFailureReason:
        totalAfter > budgets.target
          ? NORMALIZED_CONTEXT_EXHAUSTED_REASON
          : null,
    }),
  };
}

export function createSharedAgentContextBudgetFailureReason(): string {
  return NORMALIZED_CONTEXT_EXHAUSTED_REASON;
}
