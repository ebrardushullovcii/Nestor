import type { AgentApplicationPreparationInput } from "../preparation/apply-agent-preparation-input";
import type { ApplyAgentResult } from "@nestor/browser-agent";
import type {
  ApplicationAttemptQuestion,
  ApplicationAttemptBlocker,
  ApplyExecutionResult,
} from "@nestor/contracts";
import type { resolvePreparationDisposition } from "../preparation/apply-preparation-disposition";
import { buildPreparationResult } from "@nestor/browser-runtime";
import {
  summaryFor,
  toCheckpoints,
  nextActionFor,
  toExternalWrites,
  toModelUse,
} from "../preparation/apply-agent-results";

export function recordPreparedExecution(
  input: AgentApplicationPreparationInput,
  result: ApplyAgentResult,
  details: {
    targetUrl: string;
    now: () => Date;
    questions: ApplicationAttemptQuestion[];
    blocker: ApplicationAttemptBlocker | null;
    disposition: ReturnType<typeof resolvePreparationDisposition>;
  },
): ApplyExecutionResult {
  const { executionInput, startedAt } = input;
  const { targetUrl, now, questions, blocker, disposition } = details;
  const { confirmingEligibility, quotaStopped, declined, attemptState } =
    disposition;
  const prepared = buildPreparationResult({
    executionInput,
    state: attemptState,
    summary: result.alreadyApplied
      ? "Already applied"
      : confirmingEligibility
        ? // The run's own account of what it filled and what still waits
          // stays the summary; the checkpoint and next action name the choice.
          result.reason.trim() ||
          "Confirm applying despite eligibility requirement"
        : quotaStopped
          ? "Paused by application quota"
          : declined && result.outcome !== "skipped"
            ? "Application not sent"
            : summaryFor(result),
    detail: result.alreadyApplied?.evidence ?? result.reason,
    questions,
    blocker,
    checkpoints: toCheckpoints(result, executionInput.job.id, startedAt),
    checkpointLabel: confirmingEligibility
      ? "Confirm applying despite eligibility requirement"
      : quotaStopped
        ? "Paused by application quota"
        : declined && result.outcome !== "skipped"
          ? "Application not sent"
          : summaryFor(result),
    checkpointDetail: result.reason,
    checkpointUrls: [targetUrl, ...(result.finalUrl ? [result.finalUrl] : [])],
    lastUrl: result.finalUrl,
    now: now().toISOString(),
    nextActionLabel: confirmingEligibility
      ? "Confirm in Needs you"
      : declined
        ? "Not sent"
        : nextActionFor(result),
    externalWrites: toExternalWrites(result),
    modelUse: toModelUse(result, input, startedAt),
  });
  return attachAgentEvidence(prepared, result);
}

function attachAgentEvidence(
  prepared: ApplyExecutionResult,
  result: ApplyAgentResult,
): ApplyExecutionResult {
  return {
    ...prepared,
    agentTiming: result.timing,
    questionContexts: result.questionContexts,
    pickerAttempts: result.pickerAttempts,
    ...(result.formPath?.length ? { formPath: result.formPath } : {}),
    // Send evidence for this attempt only (council D1).
    ...(result.stepReceipts?.length
      ? { stepReceipts: result.stepReceipts }
      : {}),
    // The model's own decision not to send a posting already sent: recorded
    // as not sent, with no Send to offer.
    ...(result.alreadyApplied
      ? {
          alreadyApplied: result.alreadyApplied,
          skipReason: result.alreadyApplied.evidence,
        }
      : result.duplicateOfApplication
        ? {
            skipReason: `Not sent: this posting was already sent as application ${result.duplicateOfApplication}. ${result.reason}`,
          }
        : {}),
    ...(result.siteQuotaReached
      ? { siteQuotaReached: result.siteQuotaReached }
      : {}),
    ...(result.eligibilityConflictConfirmation
      ? {
          eligibilityConflictConfirmation:
            result.eligibilityConflictConfirmation,
        }
      : {}),
  };
}
