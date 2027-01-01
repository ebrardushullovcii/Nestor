import { traceSafe, redactVerificationText } from "@nestor/core/run-trace";
import type { AgentLoopToolOutcome } from "@nestor/agent-runtime";
import {
  describeBrowserError,
  type ApplicationAfterPressObservation,
} from "@nestor/contracts";
import { type ApplyExecutionOutcome } from "../actions/execution";
import { questionPrompt } from "../form-state/question-text";
import { isApplicantAnswerControl } from "../form-state/step-receipts";
import type { ApplyProposal } from "../types";
import type { ApplyRun } from "../run/apply-run";
import { safeReviewFilled } from "../form-state/review-answers";
import { fieldKeyFor } from "../form-state/field-keys";
import {
  getOrCreateAuxTabForm,
  isPrivateAuxTab,
  promoteEmployerAuxTab,
  isTrackedFormPage,
} from "../tabs/helper-tabs";
import { verificationControl } from "./verification-form";
import { openSendForPress } from "./open-send";
import { saveAfterPress } from "./after-press";
import { settleSendWatch, watchSend } from "./late-requests";
import { describeView } from "../observing/describe-view";
import { settleFormBeforeSend, carryVerifiedAttachments } from "./settle-form";
import { describeSendForm } from "./describe-send-form";
import { keepOnlySentForm } from "./keep-sent-form";
import { buildSendSnapshots } from "./send-snapshots";
import {
  rememberPress,
  tracePress,
  recordSubmitAttempt,
} from "./remember-press";
import { note } from "../run/run-records";
import { readPage } from "../observing/observe";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";
import { pressControls, isSameForm } from "./send-evidence";
import { auxiliaryTab } from "../../page/page-view";

/** Press the send control the model chose, and record what the press did. */
export async function sendApplication(
  run: ApplyRun,
  input: {
    outcome: Extract<ApplyExecutionOutcome, { kind: "ready_to_send" }>;
    callId: string;
    proposal: Extract<
      ApplyProposal,
      {
        tool:
          | "observe"
          | "inspect_pickers"
          | "read_text"
          | "navigate"
          | "follow_link"
          | "click"
          | "type"
          | "select"
          | "set_checkbox"
          | "upload"
          | "scroll"
          | "wait"
          | "go_back"
          | "submit_application";
      }
    >;
  },
) {
  const { outcome, callId, proposal } = input;
  const prePress = outcome.observation;
  if (run.receiptOnly) {
    return {
      stop: {
        kind: "ok",
        status: "failed",
        content: `Verification-only check: do not submit, re-send, or press a verification continuation control. Inspect the employer site and signed-in mailbox, then call record_send_investigation and record_send_outcome.\n\n${describeView(run, prePress)}`,
      } satisfies AgentLoopToolOutcome,
    };
  }
  const usedSend = run.sendToolCalls.get(callId);
  if (usedSend)
    return {
      stop: {
        kind: "ok",
        content: `This tool call already belongs to sendCallId=${usedSend}. Inspect the page and record its outcome on that sendCallId.\n\n${describeView(run, prePress)}`,
      } satisfies AgentLoopToolOutcome,
    };
  const continuingSend = openSendForPress(
    run,
    prePress,
    outcome.finalActionRef,
    "continuation",
  );
  if (continuingSend) {
    return await continueOpenSend(run, { callId, continuingSend, outcome });
  }
  // A new press uses the fresh form, even if an earlier send still has
  // an unresolved outcome. Its ledger entry and snapshot stay intact.
  const activeAuxiliaryTab = auxiliaryTab(prePress);
  const isTrackedEmployerAux = Boolean(
    activeAuxiliaryTab &&
    promoteEmployerAuxTab(run, prePress, activeAuxiliaryTab.id),
  );
  const trackedAuxTabState =
    isTrackedEmployerAux && activeAuxiliaryTab
      ? getOrCreateAuxTabForm(run, activeAuxiliaryTab.id)
      : null;
  const prePressVerifyCode =
    !activeAuxiliaryTab || Boolean(trackedAuxTabState)
      ? verificationControl(prePress)
      : undefined;
  const prePressSendControl = pressControls(prePress).find(
    (entry) => entry.ref === outcome.finalActionRef,
  );
  const isPostVerificationSubmit = Boolean(
    prePressVerifyCode &&
    prePressSendControl &&
    isSameForm(prePressSendControl, prePressVerifyCode),
  );
  settleFormBeforeSend(run, {
    activeAuxiliaryTab,
    isPostVerificationSubmit,
    prePress,
    trackedAuxTabState,
  });
  const {
    activeFieldOwners,
    sendPage,
    sendOrigin,
    sendControl,
    sendEffectiveOrigin,
    prePressBackingRefs,
    sendFrame,
    hasMatchingField,
    inSendingForm,
    matchesExcludedSiblingControl,
    includeInSendForm,
  } = describeSendForm(run, {
    trackedAuxTabState,
    prePress,
    outcome,
    isPostVerificationSubmit,
  });
  const includeActiveAuxAttachment = keepOnlySentForm(run, {
    activeAuxiliaryTab,
    includeInSendForm,
    trackedAuxTabState,
    prePress,
    activeFieldOwners,
    sendEffectiveOrigin,
    isPostVerificationSubmit,
    matchesExcludedSiblingControl,
    inSendingForm,
  });
  const decision = {
    actionRef: outcome.finalActionRef,
    actionLabel: outcome.finalActionLabel,
    ...(callId ? { callId } : {}),
  };
  if (!run.config.submitApplication) {
    run.readyToSend = decision;
    return {
      stop: {
        kind: "stop",
        reason: "The model requested this send.",
        data: {},
      } satisfies AgentLoopToolOutcome,
    };
  }
  const url = URL.parse(prePress.url ?? "");
  const fields = prePress.controls.filter(
    (control) =>
      control.visible &&
      !control.disabled &&
      isApplicantAnswerControl(control) &&
      inSendingForm(fieldKeyFor(run, prePress, control)),
  );
  const fieldNames = (predicate: (control: ApplyFormControl) => boolean) => [
    ...new Set(
      fields
        .filter(predicate)
        .map((control) => redactVerificationText(questionPrompt(control))),
    ),
  ];
  const formOrigin = sendControl?.frame?.origin ?? url?.origin;
  if (formOrigin && !auxiliaryTab(prePress)) watchSend(run, callId, formOrigin);
  let browserActionStarted = false;
  const submitApplication = run.config.submitApplication;
  const submitReviewFilled = safeReviewFilled(run);
  let submitReviewAttachments = [...run.reviewAttachments.values()];
  submitReviewAttachments = carryVerifiedAttachments(run, {
    activeAuxiliaryTab,
    trackedAuxTabState,
    isPostVerificationSubmit,
    prePressVerifyCode,
    submitReviewAttachments,
    prePress,
    sendOrigin,
  });
  const { employerAuxPrePress, primaryAttachmentReceipt, prePressSnapshot } =
    buildSendSnapshots(run, {
      proposal,
      inSendingForm,
      prePress,
      sendControl,
      sendFrame,
      trackedAuxTabState,
      submitReviewAttachments,
      prePressBackingRefs,
      sendEffectiveOrigin,
      includeInSendForm,
      includeActiveAuxAttachment,
      activeAuxiliaryTab,
      submitReviewFilled,
      url,
      fieldNames,
    });
  let receipt: Awaited<ReturnType<typeof submitApplication>>;
  run.pageObservationFresh = false;
  try {
    receipt = await submitApplication(decision, prePressSnapshot, () => {
      browserActionStarted = true;
    });
  } catch (error) {
    run.config.signal?.throwIfAborted();
    await settleSendWatch(run, callId);
    if (browserActionStarted) throw error;
    const prepError = traceSafe(
      describeBrowserError(error, "Application send preparation failed."),
    );
    return {
      stop: {
        kind: "ok",
        status: "failed",
        content: JSON.stringify({
          layer: "application_send_preparation",
          browserPressIssued: false,
          error: prepError,
          next: "Recover or report this application error. The browser was never asked to press the control.",
        }),
      } satisfies AgentLoopToolOutcome,
    };
  }
  note(run, receipt.content);
  const sendCallId = receipt.sendCallId ?? callId;
  const watch = run.sendWatches.get(callId);
  if (!receipt.outcome) await settleSendWatch(run, callId);
  else if (watch && sendCallId !== callId) {
    await settleSendWatch(run, sendCallId);
    run.sendWatches.delete(callId);
    run.sendWatches.set(sendCallId, watch);
  }
  rememberPress(run, {
    receipt,
    activeAuxiliaryTab,
    prePress,
    submitReviewFilled,
    submitReviewAttachments,
    sendCallId,
    employerAuxPrePress,
    primaryAttachmentReceipt,
    callId,
    sendPage,
    hasMatchingField,
    sendControl,
    sendFrame,
    decision,
  });
  let afterPress: ApplyFormObservation | null = null;
  let pressFacts: ApplicationAfterPressObservation | undefined;
  try {
    afterPress = await readPage(run, receipt.outcome ? sendCallId : undefined);
  } finally {
    // An employer form in another tab keeps its result too; a
    // mailbox send never does.
    const pressTab = auxiliaryTab(prePress);
    if (!pressTab || !isPrivateAuxTab(run, prePress, pressTab.id))
      pressFacts = saveAfterPress(
        run,
        sendCallId,
        "submit_application",
        receipt.requestsAfterClick ?? [],
        afterPress,
      );
  }
  tracePress(run, { receipt, prePress, pressFacts, sendCallId });
  if (isTrackedFormPage(run, prePress)) {
    recordSubmitAttempt(run, {
      prePress,
      afterPress,
      decision,
      formOrigin,
      receipt,
      pressFacts,
    });
  }
  return { stop: null, content: receipt.content };
}

/** Press again for a send that is still open, such as a second confirmation. */
async function continueOpenSend(
  run: ApplyRun,
  input: {
    callId: string;
    continuingSend: string;
    outcome: Extract<ApplyExecutionOutcome, { kind: "ready_to_send" }>;
  },
) {
  const { callId, continuingSend, outcome } = input;
  run.sendToolCalls.set(callId, continuingSend);
  run.pageObservationFresh = false;
  const result = await run.config.hands.clickElement(outcome.finalActionRef, {
    applicationSend: true,
  });
  let afterPress: ApplyFormObservation | null = null;
  let facts: ApplicationAfterPressObservation | undefined;
  try {
    afterPress = await readPage(run, continuingSend);
  } finally {
    facts = saveAfterPress(
      run,
      continuingSend,
      "submit_application",
      result.clickFacts?.requestsAfterClick ?? [],
      afterPress,
    );
  }
  return {
    stop: {
      kind: "ok",
      status: result.ok ? "done" : "failed",
      progress: result.ok,
      content: `Continued sendCallId=${continuingSend}. Press result: ${result.ok ? result.observedValue : result.error}. After-press facts: ${JSON.stringify(facts && { ...facts, pageText: undefined })}. Inspect the page and record the outcome on that sendCallId.\n\n${run.page ? describeView(run, run.page) : "Page unavailable."}`,
    } satisfies AgentLoopToolOutcome,
  };
}
