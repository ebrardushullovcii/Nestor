import { UPLOAD_REPAIR_QUESTION_ID } from "@nestor/browser-agent";
import type { ApplicationReviewCard } from "@nestor/contracts";
import { readPreparedApplicationSnapshot } from "../../applying/preparation/prepared-application-snapshot";
import type {
  ApplicationRow,
  ApplyExecutionResult,
  JobDetail,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { readApplicationRunHistory } from "../send-records/application-run-history";
import type { trackApplicationPresses } from "../run/application-run-press-tracking";
import type {
  createSendState,
  createFormProgress,
} from "../attempts/application-attempt-state";

type BuildRetainedPagePolicyInput = {
  formProgress: ReturnType<typeof createFormProgress>;
  current: (row: ApplicationRow) => boolean;
  row: ApplicationRow;
  signal: AbortSignal;
  applications: ApplicationStore;
  sendState: ReturnType<typeof createSendState>;
  preparationSends: NonNullable<
    ReturnType<typeof trackApplicationPresses>
  >["preparationSends"];
  priorWaitingSend: NonNullable<
    Awaited<ReturnType<typeof readApplicationRunHistory>>
  >["priorWaitingSend"];
  earlierSend: NonNullable<
    Awaited<ReturnType<typeof readApplicationRunHistory>>
  >["earlierSend"];
  job: JobDetail;
};

export function buildRetainedPagePolicy(state: BuildRetainedPagePolicyInput) {
  const {
    current,
    row,
    signal,
    applications,
    preparationSends,
    priorWaitingSend,
    earlierSend,
    job,
  } = state;

  const shouldRetainFailedApplicationPage = (
    execution: ApplyExecutionResult,
  ): boolean => {
    const technical = state.formProgress.agent;
    if (execution.state === "failed" && execution.companionCommandTimeout)
      return (
        current(row) &&
        !signal.aborted &&
        execution.blocker?.code !== "application_closed" &&
        !execution.submittedAt &&
        execution.outcome === null &&
        !["submitted", "outcome_uncertain"].includes(
          applications.getSubmissionReceipt(row.id)?.outcome ?? "",
        )
      );
    return (
      current(row) &&
      !signal.aborted &&
      hasRetainableTechnicalFailure() &&
      technical!.pauses.every(
        (pause) => pause.code === "question_needs_you" && !pause.blocker,
      ) &&
      ["failed", "paused"].includes(execution.state) &&
      !execution.submittedAt &&
      execution.outcome === null &&
      !["submitted", "outcome_uncertain"].includes(
        applications.getSubmissionReceipt(row.id)?.outcome ?? "",
      )
    );
    function hasRetainableTechnicalFailure() {
      return (
        (technical?.outcome === "stuck" || technical?.outcome === "paused") &&
        (technical.technicalFailure?.code ===
          "question_classification_unavailable" ||
          technical.technicalFailure?.code ===
            "answer_grounding_unavailable") &&
        technical.technicalFailure.retryable &&
        technical.technicalFailure.pageDisposition === "retain" &&
        !!technical.finalUrl &&
        technical.readyToSend === null
      );
    }
  };
  const hasLiveSiteBlocker = (
    blocker: ApplyExecutionResult["blocker"],
  ): boolean => blocker !== null && blocker.code !== "missing_candidate_answer";
  const canReclaimWaitingPage = (
    executionResult: ApplyExecutionResult,
  ): boolean => {
    // Never reclaim a tab holding a post-send verification step, an
    // uncertain/submitted send, or a live site blocker / upload repair.
    // A question-only pause can be refilled on resume unless doing so
    // would lose a later step in a wizard.
    function hasUnresolvedSendOrAccessStep() {
      return (
        state.sendState.sentDuringPreparation !== null ||
        preparationSends.size > 0 ||
        priorWaitingSend !== undefined ||
        earlierSend.length > 0 ||
        executionResult.outcome !== null ||
        hasLiveSiteBlocker(executionResult.blocker)
      );
    }
    if (hasUnresolvedSendOrAccessStep()) {
      return false;
    }
    const liveRow = applications.getApplication(row.id);
    if (!liveRow || liveRow.attempt !== row.attempt) return false;
    if (liveRow.state !== "ready" && liveRow.state !== "needs_you") {
      return false;
    }
    const liveReceipt = applications.getSubmissionReceipt(row.id);
    function hasUnsettledOrSubmittedReceipt() {
      return (
        liveReceipt &&
        (liveReceipt.outcome === "outcome_uncertain" ||
          liveReceipt.outcome === "submitted" ||
          liveReceipt.browserAction?.reason === "awaiting_email_verification")
      );
    }
    if (hasUnsettledOrSubmittedReceipt()) {
      return false;
    }
    if (
      applications.needsYou.accessForApplication(row.id).length > 0 ||
      // A refused upload is repaired on this very page. A file the person
      // has yet to give is filled in like any other answer on resume.
      applications.waitsOnFile(row.id, UPLOAD_REPAIR_QUESTION_ID)
    ) {
      return false;
    }
    // Require committed durable work for this exact attempt before allowing
    // waiting-form memory to close the tab.
    const savedWork = applications.getWork(row.id);
    if (!savedWork || savedWork.attempt !== row.attempt) return false;
    if (hasLiveSiteBlocker(savedWork.execution.blocker)) return false;
    // Keep a local wizard open past its first step. The saved answers
    // can be refilled, but its in-memory position cannot be recreated.
    const progress = applications.getAttemptProgress(row.id, row.attempt);
    function readRestorableFormPosition(
      savedWork: NonNullable<ReturnType<ApplicationStore["getWork"]>>,
    ) {
      return (
        progress?.step.index ??
        savedWork.execution.stepReceipts?.findLast(
          (receipt) => receipt.kind === "final",
        )?.stepIndex
      );
    }
    const position = readRestorableFormPosition(savedWork);
    if (position && position > 1) return false;
    if (liveRow.state === "ready") {
      return Boolean(
        savedWork.reviewCard || readPreparedApplicationSnapshot(savedWork, job),
      );
    }
    const card = savedWork.reviewCard;
    if (!card) return false;
    function hasSavedFormContent(card: ApplicationReviewCard) {
      return (
        card.answers.length > 0 ||
        card.attachments.length > 0 ||
        card.letter !== null ||
        Boolean(card.pageUrl)
      );
    }
    return hasSavedFormContent(card);
  };
  return { shouldRetainFailedApplicationPage, canReclaimWaitingPage };
}
