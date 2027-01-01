import type { AgentApplicationPreparationInput } from "./apply-agent-preparation-input";
import type { ApplyAgentResult, ApplyAuthority } from "@nestor/browser-agent";
import type {
  ApplicationReviewCard,
  ApplicationAttemptQuestion,
  ApplicationAttemptBlocker,
  ApplyExecutionResult,
} from "@nestor/contracts";

export function resolvePreparationDisposition(
  input: AgentApplicationPreparationInput,
  result: ApplyAgentResult,
  reviewCard: ApplicationReviewCard,
  evidence: PreparationEvidence,
) {
  const { intermediateSaved, questions, blocker } = evidence;
  const hasFilledFormWork = hasPreparedFormWork(
    input,
    reviewCard,
    intermediateSaved,
  );
  // A deliberately declined blank application (no filled answers, no uploaded
  // attachments, no cover letter, no send decision, no Needs You questions or
  // blocker) must never be reported as "ready" to send.
  const confirmingEligibility = Boolean(result.eligibilityConflictConfirmation);
  const declinedBlank = isDeclinedBlank(
    result,
    evidence,
    confirmingEligibility,
    hasFilledFormWork,
  );
  const quotaStopped = isQuotaStopped(result, evidence, confirmingEligibility);
  const declined =
    !confirmingEligibility &&
    ((result.outcome === "declined" &&
      result.readyToSend === null &&
      questions.length === 0 &&
      blocker === null) ||
      declinedBlank ||
      quotaStopped);
  const attemptState = resolveAttemptState(
    result,
    evidence,
    confirmingEligibility,
    declined,
  );
  return { confirmingEligibility, quotaStopped, declined, attemptState };
}

type PreparationEvidence = {
  intermediateSaved: boolean;
  authorityMode: ApplyAuthority["mode"];
  questions: ApplicationAttemptQuestion[];
  blocker: ApplicationAttemptBlocker | null;
};
function hasPreparedFormWork(
  input: AgentApplicationPreparationInput,
  reviewCard: ApplicationReviewCard,
  intermediateSaved: boolean,
) {
  const freshCompanionPage =
    input.companion?.state === "active" && input.companion.previous;
  const hasFilledFormWork =
    reviewCard.answers.length > 0 ||
    reviewCard.attachments.length > 0 ||
    reviewCard.letter !== null ||
    intermediateSaved ||
    (input.earlierAttachments?.length ?? 0) > 0 ||
    (!freshCompanionPage &&
      ((input.replay?.answers.length ?? 0) > 0 ||
        (input.replay?.attachments.length ?? 0) > 0));
  return hasFilledFormWork;
}

function isDeclinedBlank(
  result: ApplyAgentResult,
  evidence: PreparationEvidence,
  confirmingEligibility: boolean,
  hasFilledFormWork: boolean,
) {
  const { authorityMode, questions, blocker } = evidence;
  const declinedBlank =
    !confirmingEligibility &&
    result.readyToSend === null &&
    !hasFilledFormWork &&
    questions.length === 0 &&
    blocker === null &&
    result.reason.trim().length > 0 &&
    !["submitted", "uncertain", "failed", "closed", "stuck"].includes(
      result.outcome,
    ) &&
    (result.outcome === "skipped" ||
      authorityMode === "autonomous_submit" ||
      Boolean(result.employerPageLocation) ||
      Boolean(result.siteQuotaReached));
  return declinedBlank;
}

function isQuotaStopped(
  result: ApplyAgentResult,
  evidence: PreparationEvidence,
  confirmingEligibility: boolean,
) {
  const { questions, blocker } = evidence;
  const quotaStopped =
    Boolean(result.siteQuotaReached) &&
    !confirmingEligibility &&
    result.readyToSend === null &&
    questions.length === 0 &&
    blocker === null &&
    !["submitted", "uncertain", "closed"].includes(result.outcome);
  return quotaStopped;
}

function resolveAttemptState(
  result: ApplyAgentResult,
  evidence: PreparationEvidence,
  confirmingEligibility: boolean,
  declined: boolean,
) {
  const { questions, blocker } = evidence;
  // A form worked to the end with nothing left for the person is ready for
  // them to read over and send. Recording it as "paused" put every finished
  // application in the Waiting-on-you count beside the ones that were stuck.
  const attemptState: ApplyExecutionResult["state"] = confirmingEligibility
    ? "paused"
    : result.outcome === "skipped" || declined
      ? "cancelled"
      : blocker?.code === "application_closed"
        ? "failed"
        : questions.length > 0
          ? "paused"
          : result.outcome === "stuck"
            ? "failed"
            : blocker === null && questions.length === 0
              ? "ready"
              : "paused";
  return attemptState;
}
