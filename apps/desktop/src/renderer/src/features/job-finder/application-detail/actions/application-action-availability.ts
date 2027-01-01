import {
  type NeedsYouTask,
  isUploadRepairPrompt,
  applicationOffersSend,
  nestorIsSettlingSend,
  type ApplicationDetails,
  type ApplicationWorkState,
} from "@nestor/contracts";
import { aiAccessStep } from "../../shared/notices/ai-access-wait";

import {
  type useWaitingTask,
  isConfirmedSent,
  applicationActionLine,
} from "./application-action-status";

import type { ApplyActionsProps } from "./application-action-types";

/**
 * A blank application left in `ready` without any filled answers, uploaded
 * attachments, cover letter, or intermediate site saves (for example a
 * historical declined run) is not ready to send.
 */
export function isUnfilledDeclinedReady(details: ApplicationDetails): boolean {
  return details.application.status.reason === "declined";
}

function canStopApply(details: ApplicationDetails) {
  return (
    !isConfirmedSent(details) &&
    !isUnfilledDeclinedReady(details) &&
    (details.application.receiptCheckPending ||
      ["queued", "running", "needs_you", "ready"].includes(
        details.application.state,
      ) ||
      // Waiting for AI access: Stop is the way out of the automatic retry.
      aiAccessStep(details.application.status.reason) !== null)
  );
}

export function applicationPreparationActions({
  waitingOn,
  confirmedSent,
  props,
  unconfirmed,
  canCheck,
  application,
  state,
  receipt,
}: {
  waitingOn: ReturnType<typeof useWaitingTask>;
  confirmedSent: boolean;
  props: ApplyActionsProps;
  unconfirmed: boolean;
  canCheck: boolean;
  application: ApplicationDetails["application"];
  state: ApplicationWorkState;
  receipt: ApplicationDetails["receipt"];
}) {
  const waiting = waitingOn?.task ?? null;
  const line = confirmedSent
    ? null
    : applicationActionLine(props.details, waitingOn, unconfirmed, canCheck);
  const unfilledDeclined = isUnfilledDeclinedReady(props.details);
  const canOpen =
    !unfilledDeclined &&
    (unconfirmed || ["ready", "needs_you"].includes(application.state));
  const canWatchBrowser =
    !confirmedSent &&
    !unconfirmed &&
    !canOpen &&
    ["queued", "running", "submitting"].includes(application.state) &&
    typeof window.nestor.browser?.command === "function";
  const { canRefill } = applicationCanRefill({
    state,
    waiting,
    props,
    receipt,
    application,
  });
  const canStop = canStopApply(props.details);
  const paused = aiAccessStep(application.status.reason);
  const needsAggressiveResumeReview =
    !confirmedSent &&
    !unconfirmed &&
    (application.resumeApprovalRequired ||
      application.status.reason === "approval_required");

  return {
    paused,
    canOpen,
    canWatchBrowser,
    canStop,
    line,
    needsAggressiveResumeReview,
    waiting,
    canRefill,
  };
}

export function applicationOutcomeActions({
  paused,
  application,
  confirmedSent,
  receipt,
  props,
}: {
  paused: ReturnType<typeof aiAccessStep>;
  application: ApplicationDetails["application"];
  confirmedSent: boolean;
  receipt: ApplicationDetails["receipt"];
  props: ApplyActionsProps;
}) {
  // Any attempt whose send the site did not take can start a new run; its
  // old send stays in the ledger. An unsettled send is settled first.
  const canRetry =
    !paused &&
    ["ready", "needs_you", "failed", "stopped"].includes(application.state) &&
    !confirmedSent &&
    (receipt === null || receipt.outcome === "not_submitted");
  // Nothing to mark while Nestor settles the send itself.
  const canSettle =
    !confirmedSent &&
    !nestorIsSettlingSend(application.status) &&
    (application.state !== "skipped" || !!props.details.alreadyApplied);
  const canSend = applicationOffersSend(application.status);
  // Ended without sending and nothing in its way: a new attempt leads.
  const retryLeads =
    canRetry &&
    (["failed", "stopped"].includes(application.state) ||
      (application.status.lane === "not_sent" &&
        application.status.reason !== "closed"));
  // An unresolved attempt needs a check before suggesting a fresh application.
  // A stop is the person's way out of an automatic wait ("Stop Apply first if
  // you want to apply by hand"), so a stopped attempt offers it too.
  const byHand =
    (application.state === "failed" || application.state === "stopped") &&
    canRetry
      ? props.applyUrl
      : null;
  // After Apply stopped, failed, skipped the job or handed it over without
  // a send, the person may finish on the employer's site themselves. Their
  // report is recorded as theirs (an operator confirmation), never as
  // Apply's send, and nothing is sent. Whether it is sent already and
  // whether Nestor still has it come from the status rule; the stored states
  // are the ones the store takes such a report on (own-send-report.ts). A
  // send of ours that is not settled yet is settled first, under More
  // actions.
  const canReportOwnSend =
    ["failed", "stopped", "blocked", "skipped"].includes(application.state) &&
    !paused &&
    !confirmedSent &&
    !nestorIsSettlingSend(application.status) &&
    (receipt === null || receipt.outcome === "not_submitted");

  return { canRetry, canSettle, byHand, canReportOwnSend, canSend, retryLeads };
}

export function canReopenApplication({
  props,
  confirmedSent,
  receipt,
}: {
  props: ApplyActionsProps;
  confirmedSent: boolean;
  receipt: ApplicationDetails["receipt"];
}) {
  // A line only leads a handoff (needs you, or an unconfirmed send), and
  // both always offer an action below it.
  // A send recorded as confirmed can be reopened for checking when the
  // person doubts it (for example it only said delivery was scheduled). The
  // ledger keeps the confirmation; nothing is sent again. Once an employer
  // has already replied, interviewed, offered, or rejected, receipt is proven.
  const employerConfirmedReceipt =
    props.trackerStatus !== undefined &&
    ["replied", "assessment", "interview", "offer", "rejected"].includes(
      props.trackerStatus,
    );
  const canReopen =
    confirmedSent &&
    !employerConfirmedReceipt &&
    receipt?.outcome === "submitted" &&
    typeof window.nestor.jobFinder?.reopenConfirmedSend === "function";

  return { canReopen };
}

function applicationCanRefill({
  state,
  waiting,
  props,
  receipt,
  application,
}: {
  state: ApplicationWorkState;
  waiting: NeedsYouTask | null;
  props: ApplyActionsProps;
  receipt: ApplicationDetails["receipt"];
  application: ApplicationDetails["application"];
}) {
  const canRefill =
    ((state === "needs_you" &&
      waiting?.kind === "question" &&
      !isUploadRepairPrompt(waiting.prompt)) ||
      (state === "failed" && props.details.failedQuestionReview)) &&
    !receipt &&
    !application.receiptCheckPending &&
    !!props.details.reviewCard &&
    (props.details.reviewCard.answers.length > 0 ||
      props.details.reviewCard.attachments.length > 0);

  return { canRefill };
}
