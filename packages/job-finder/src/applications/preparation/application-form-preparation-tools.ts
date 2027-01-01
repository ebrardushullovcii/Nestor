import { createApplicationPreparationPress } from "./application-preparation-press";
import { createApplicationPreparedReviewHandler } from "./application-prepared-review";
import { createApplicationPreparationSendReport } from "../send-records/application-preparation-send-report";

import type { ExecuteApplicationFormInput } from "../run/application-form-execution-input";

export function buildPreparationPressTool(
  state: Pick<
    ExecuteApplicationFormInput,
    | "signal"
    | "reviewForPress"
    | "resumeForPress"
    | "row"
    | "artifact"
    | "matchesCurrentApprovedAggressive"
    | "browser"
    | "deps"
    | "mode"
    | "identity"
    | "openPresses"
    | "recordPrePressSnapshot"
    | "submitOnObservedForm"
    | "recordSendPress"
    | "offline"
    | "lostNetwork"
    | "applications"
    | "retainSend"
    | "persistConfirmedSubmissionDetails"
    | "envelope"
  >,
) {
  const {
    signal,
    reviewForPress,
    resumeForPress,
    row,
    artifact,
    matchesCurrentApprovedAggressive,
    browser,
    deps,
    mode,
    identity,
    openPresses,
    recordPrePressSnapshot,
    submitOnObservedForm,
    recordSendPress,
    offline,
    lostNetwork,
    applications,
    retainSend,
    persistConfirmedSubmissionDetails,
  } = state;
  return createApplicationPreparationPress({
    signal,
    reviewForPress,
    resumeForPress,
    row,
    artifact,
    matchesCurrentApprovedAggressive,
    browser,
    deps,
    get envelope() {
      return state.envelope;
    },
    mode,
    identity,
    openPresses,
    recordPrePressSnapshot,
    submitOnObservedForm,
    recordSendPress,
    offline,
    lostNetwork,
    applications,
    retainSend,
    persistConfirmedSubmissionDetails,
  });
}

export function buildPreparationReceiptTool(
  state: Pick<
    ExecuteApplicationFormInput,
    | "signal"
    | "captureMailboxProvenance"
    | "durableEvidenceOptions"
    | "applications"
    | "row"
    | "scheduledCheckSendIds"
    | "offline"
    | "identity"
    | "deps"
    | "readSendHistory"
    | "recordPrePressSnapshot"
    | "mode"
    | "resumeForPress"
    | "artifact"
    | "reviewForPress"
    | "target"
    | "job"
    | "retainSend"
    | "persistConfirmedSubmissionDetails"
    | "snapshotFor"
    | "sendSnapshots"
    | "envelope"
    | "formProgress"
  >,
) {
  const {
    signal,
    captureMailboxProvenance,
    durableEvidenceOptions,
    applications,
    row,
    scheduledCheckSendIds,
    offline,
    identity,
    deps,
    readSendHistory,
    recordPrePressSnapshot,
    mode,
    resumeForPress,
    artifact,
    reviewForPress,
    target,
    job,
    retainSend,
    persistConfirmedSubmissionDetails,
    snapshotFor,
    sendSnapshots,
  } = state;
  return createApplicationPreparationSendReport({
    signal,
    captureMailboxProvenance,
    durableEvidenceOptions,
    applications,
    row,
    scheduledCheckSendIds,
    offline,
    identity,
    deps,
    readSendHistory,
    recordPrePressSnapshot,
    get envelope() {
      return state.envelope;
    },
    mode,
    resumeForPress,
    artifact,
    reviewForPress,
    target,
    job,
    retainSend,
    persistConfirmedSubmissionDetails,
    formProgress: state.formProgress,
    snapshotFor,
    sendSnapshots,
  });
}

export function buildPreparedReviewHandler(
  state: Pick<
    ExecuteApplicationFormInput,
    | "captureMailboxProvenance"
    | "retainedReview"
    | "earlierReview"
    | "keptPage"
    | "sendSnapshots"
    | "persistReviewUploadReceipts"
    | "handoffReview"
    | "sendState"
    | "formProgress"
  >,
) {
  const {
    captureMailboxProvenance,
    retainedReview,
    earlierReview,
    keptPage,
    sendSnapshots,
    persistReviewUploadReceipts,
    handoffReview,
  } = state;
  return createApplicationPreparedReviewHandler({
    captureMailboxProvenance,
    formProgress: state.formProgress,
    retainedReview,
    earlierReview,
    keptPage,
    sendState: state.sendState,
    sendSnapshots,
    persistReviewUploadReceipts,
    handoffReview,
  });
}
