import {
  ApplicationReviewCardSchema,
  ApplyExecutionResultSchema,
  type ApplicationReviewCard,
} from "@nestor/contracts";
import { isExecutionSubmitted } from "../history/resume-artifact-reads";
import { mergeMonotonicUsage } from "../submissions/submission-usage";
import { safeHttpUrl } from "../preparation/upload-invalidation";
import type {
  ConfirmedProgress,
  ExistingApplicationDetails,
} from "./confirmed-detail-types";
export function buildConfirmedExecution(input: {
  existing: ExistingApplicationDetails | undefined;
  replacingNonSubmittedAttempt: boolean;
  cumulativeUsage: ConfirmedProgress["totals"];
  usageAttemptCount: number;
  targetAttempt: number;
  jobId: number;
  submittedAt: string;
  fallbackUrl: string | null;
  summary: string;
  reviewJson: string | null;
  builtReviewCard: ApplicationReviewCard | null;
}) {
  const {
    existing,
    replacingNonSubmittedAttempt,
    cumulativeUsage,
    usageAttemptCount,
    targetAttempt,
    jobId,
    submittedAt,
    fallbackUrl,
    summary,
    reviewJson,
    builtReviewCard,
  } = input;
  let executionJson = replacingNonSubmittedAttempt
    ? null
    : (existing?.execution_json ?? null);
  let upgradedExistingExecution = false;
  if (executionJson !== null && !isExecutionSubmitted(executionJson)) {
    try {
      const parsedExec = ApplyExecutionResultSchema.parse(
        JSON.parse(executionJson),
      );
      const updatedExec = ApplyExecutionResultSchema.parse({
        ...parsedExec,
        state: "submitted",
        outcome: "submitted",
        submittedAt: parsedExec.submittedAt ?? submittedAt,
        nextActionLabel: null,
        ...(cumulativeUsage &&
        cumulativeUsage.calls > (parsedExec.applyUsageTotals?.calls ?? 0)
          ? {
              applyUsageTotals: mergeMonotonicUsage(
                parsedExec.applyUsageTotals,
                cumulativeUsage,
                Math.max(usageAttemptCount, targetAttempt),
              ),
            }
          : {}),
      });
      executionJson = JSON.stringify(updatedExec);
      upgradedExistingExecution = true;
    } catch {
      executionJson = null;
    }
  }
  if (executionJson === null) {
    const parsedExistingReviewUrl = (() => {
      if (builtReviewCard?.pageUrl) return builtReviewCard.pageUrl;
      if (!reviewJson) return null;
      try {
        return safeHttpUrl(
          ApplicationReviewCardSchema.parse(JSON.parse(reviewJson)).pageUrl,
        );
      } catch {
        return null;
      }
    })();
    const replayLastUrl = parsedExistingReviewUrl ?? fallbackUrl;
    const execution = ApplyExecutionResultSchema.parse({
      state: "submitted",
      summary,
      detail: summary,
      submittedAt,
      outcome: "submitted",
      checkpoints: [
        {
          id: `checkpoint_${jobId}_confirmed`,
          at: submittedAt,
          label: "Application submitted",
          detail: summary,
          state: "submitted",
          visualEvidence: [],
        },
      ],
      questions: [],
      blocker: null,
      listingSignalEvidence: null,
      consentDecisions: [],
      replay: {
        sourceInstructionArtifactId: null,
        sourceDebugEvidenceRefIds: [],
        lastUrl: replayLastUrl,
        checkpointUrls: replayLastUrl ? [replayLastUrl] : [],
      },
      visualEvidence: [],
      visualObservationSets: [],
      visualCheckpoints: [],
      nextActionLabel: null,
      ...(cumulativeUsage && cumulativeUsage.calls > 0
        ? {
            applyUsageTotals: {
              ...cumulativeUsage,
              preparationAttempts: Math.max(1, usageAttemptCount),
            },
          }
        : {}),
    });
    executionJson = JSON.stringify(execution);
  }
  return { executionJson, upgradedExistingExecution };
}
