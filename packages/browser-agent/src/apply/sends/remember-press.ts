import { noteChallengeRejection } from "../attempts/note-challenge";
import {
  traceApplyLifecycle,
  sanitizeRecordedUrl,
} from "@nestor/core/run-trace";
import type { SubmissionActionRequest } from "@nestor/contracts";
import { collectOwnBrowserAuxiliaryAttachments } from "../tabs/own-browser-handoff";
import type { EmployerAuxiliaryPrePressResult } from "./employer-auxiliary-send";
import type { ApplyAttachedDocument, ApplyFilledControl } from "../types";
import type { PressControl } from "../run/run-records";
import type { ApplyRun } from "../run/apply-run";
import { isSafeReviewEntry } from "../form-state/review-answers";
import {
  getOrCreateAuxTabForm,
  isPrivateAuxTab,
  isTrackedEmployerAuxTab,
  tabScreenKey,
  isTrackedFormPage,
} from "../tabs/helper-tabs";
import { currentScreenResets } from "../attachments/run-attachments";
import { updateSendOutcome } from "./update-outcome";
import { noteStallSubmit } from "../attempts/note-stall-press";
import type { ApplyFormObservation } from "../../page/page-types";
import { auxiliaryTab } from "../../page/page-view";

/** Keep what was sent, on which page and with what result. */
export function rememberPress(
  run: ApplyRun,
  input: {
    receipt: {
      sendCallId?: string;
      requestsAfterClick?: SubmissionActionRequest[];
      outcome: "submitted" | "outcome_uncertain" | "not_submitted" | null;
      content: string;
    };
    activeAuxiliaryTab:
      | {
          id: string;
          url: string;
          title: string;
          active: boolean;
          primary: boolean;
        }
      | undefined;
    prePress: ApplyFormObservation;
    submitReviewFilled: ApplyFilledControl[];
    submitReviewAttachments: ApplyAttachedDocument[];
    sendCallId: string;
    employerAuxPrePress: EmployerAuxiliaryPrePressResult | null;
    primaryAttachmentReceipt:
      | {
          mode:
            | "file_uploaded"
            | "stored_profile"
            | "no_file_input"
            | "upload_unconfirmed";
          selectedResumeLabel?: string | undefined;
          fileInputObserved?: boolean | undefined;
          uploadsAttempted?: number | undefined;
        }
      | undefined;
    callId: string;
    sendPage: string | undefined;
    hasMatchingField: boolean;
    sendControl: PressControl | undefined;
    sendFrame: string;
    decision: {
      callId?: string | undefined;
      actionRef: string;
      actionLabel: string;
    };
  },
) {
  const {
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
  } = input;
  if (receipt.outcome) {
    // After a press, a form that resets is not undoing the model's writes.
    run.fieldWrites.clear();
    if (!activeAuxiliaryTab) {
      run.preSendReviewSnapshot = {
        url: prePress.url ?? null,
        filled: submitReviewFilled,
        attachments: submitReviewAttachments,
      };
      run.postSendClearedFieldKeys.clear();
      run.postSendClearedLabels.clear();
    } else if (isTrackedEmployerAuxTab(run, prePress, activeAuxiliaryTab.id)) {
      const tabState = getOrCreateAuxTabForm(run, activeAuxiliaryTab.id);
      tabState.preSendReviewSnapshot = {
        filled: [...tabState.reviewFilled.values()].filter((entry) =>
          isSafeReviewEntry(run, entry),
        ),
        attachments: collectOwnBrowserAuxiliaryAttachments({
          tabState,
          reviewAttachments: run.reviewAttachments,
          attemptedAttachments: run.attemptedAttachments,
        }),
      };
      tabState.postSendClearedFieldKeys.clear();
      tabState.postSendClearedLabels.clear();
      tabState.postSendSupersededAttachmentKeys.clear();
      tabState.postSendSupersededControlLabels.clear();
      tabState.postSendSupersededDocumentIds.clear();
    }
    if (receipt.outcome !== "not_submitted") {
      run.sendAttachmentSnapshots.set(
        sendCallId,
        employerAuxPrePress
          ? [...employerAuxPrePress.sendSnapshot.attachments]
          : [...submitReviewAttachments],
      );
      if (employerAuxPrePress) {
        run.employerAuxiliarySendSnapshots.set(
          sendCallId,
          employerAuxPrePress.sendSnapshot,
        );
      } else if (!activeAuxiliaryTab) {
        run.primarySendSnapshots.set(sendCallId, {
          finalUrl: sanitizeRecordedUrl(prePress.url) ?? prePress.url ?? null,
          reviewFilled: [...submitReviewFilled],
          observedFieldKeys: [...run.observedFields],
          attachments: [...submitReviewAttachments],
          ...(primaryAttachmentReceipt
            ? { attachmentReceipt: primaryAttachmentReceipt }
            : {}),
        });
      }
    }
    run.sendToolCalls.set(callId, sendCallId);
    updateSendOutcome(
      run,
      sendCallId,
      receipt.outcome === "submitted"
        ? "confirmed"
        : receipt.outcome === "not_submitted"
          ? "failed"
          : "uncertain",
    );
    const tabId = activeAuxiliaryTab?.id;
    if (!tabId && receipt.outcome !== "not_submitted")
      run.sendingForm = {
        sendCallId,
        url: sendPage,
        formIndex: hasMatchingField ? sendControl?.formIndex : undefined,
        scopeKey: hasMatchingField ? sendControl?.scopeKey : undefined,
        frame: sendFrame,
      };
    else if (tabId && receipt.outcome !== "not_submitted")
      run.sendingAuxiliaryTab = { sendCallId, tabId };
    run.pressedSends.set(sendCallId, {
      at: run.now().toISOString(),
      url: prePress.url ?? null,
      ...(tabId ? { tabId } : {}),
      ...(tabId && isPrivateAuxTab(run, prePress, tabId)
        ? { privateTab: true as const }
        : {}),
      control: sendControl ?? {
        ref: decision.actionRef,
        label: decision.actionLabel,
        visible: true,
      },
    });
    if (receipt.outcome !== "outcome_uncertain")
      run.recordedSends.add(sendCallId);
  }
}

/** One line in the run's trace about the press and the site's answer. */
export function tracePress(
  run: ApplyRun,
  input: {
    receipt: {
      sendCallId?: string;
      requestsAfterClick?: SubmissionActionRequest[];
      outcome: "submitted" | "outcome_uncertain" | "not_submitted" | null;
      content: string;
    };
    prePress: ApplyFormObservation;
    pressFacts:
      | {
          tool: "click" | "observe" | "submit_application";
          requests: {
            status: number | null;
            path: string;
            method: string;
            host: string;
            failure: string | null;
            finalSubmit: boolean;
            responseText?: string | undefined;
            sourceAction?:
              | "type"
              | "select"
              | "set_checkbox"
              | "upload"
              | undefined;
          }[];
          headings: string[] | null;
          sendControlPresent: boolean | null;
          observedAt?: string | undefined;
          pageUrl?: string | undefined;
          title?: string | undefined;
          pageText?: string | undefined;
          validationErrors?: string[] | undefined;
          otherTab?: boolean | undefined;
        }
      | undefined;
    sendCallId: string;
  },
) {
  const { receipt, prePress, pressFacts, sendCallId } = input;
  if (receipt.outcome && !auxiliaryTab(prePress)) {
    const observedRequests = pressFacts?.requests ?? [];
    const submitRequests = observedRequests.filter(
      (request) => request.finalSubmit && !request.sourceAction,
    );
    const fallbackRequests = observedRequests.filter(
      (request) => !request.sourceAction && request.status !== null,
    );
    const httpStatus =
      submitRequests.at(-1)?.status ?? fallbackRequests.at(-1)?.status ?? null;
    traceApplyLifecycle({
      event: "apply_send_press",
      url: prePress.url ?? null,
      sendCallId,
      outcome: receipt.outcome,
      httpStatus,
      requestCount: observedRequests.length,
      httpErrorCount: observedRequests.filter(
        (request) =>
          !request.sourceAction &&
          request.failure === null &&
          request.status !== null &&
          request.status >= 400,
      ).length,
      transportFailureCount: observedRequests.filter(
        (request) => !request.sourceAction && request.failure !== null,
      ).length,
      sendControlPresent: pressFacts?.sendControlPresent ?? null,
      uploadResetCount: currentScreenResets(run).length,
    });
  }
}

/** The press counts towards the facts about attempts on the same screen. */
export function recordSubmitAttempt(
  run: ApplyRun,
  input: {
    prePress: ApplyFormObservation;
    afterPress: ApplyFormObservation;
    decision: {
      callId?: string | undefined;
      actionRef: string;
      actionLabel: string;
    };
    formOrigin: string | undefined;
    receipt: {
      sendCallId?: string;
      requestsAfterClick?: SubmissionActionRequest[];
      outcome: "submitted" | "outcome_uncertain" | "not_submitted" | null;
      content: string;
    };
    pressFacts:
      | {
          tool: "click" | "observe" | "submit_application";
          requests: {
            method: string;
            host: string;
            path: string;
            status: number | null;
            failure: string | null;
            finalSubmit: boolean;
            responseText?: string | undefined;
            sourceAction?:
              | "type"
              | "select"
              | "set_checkbox"
              | "upload"
              | undefined;
          }[];
          headings: string[] | null;
          sendControlPresent: boolean | null;
          observedAt?: string | undefined;
          pageUrl?: string | undefined;
          title?: string | undefined;
          pageText?: string | undefined;
          validationErrors?: string[] | undefined;
          otherTab?: boolean | undefined;
        }
      | undefined;
  },
) {
  const { prePress, afterPress, decision, formOrigin, receipt, pressFacts } =
    input;
  noteStallSubmit(run.interactionLoops, {
    beforeScreen: tabScreenKey(prePress),
    afterScreen: afterPress ? tabScreenKey(afterPress) : tabScreenKey(prePress),
    before: prePress,
    after: isTrackedFormPage(run, afterPress) ? afterPress : null,
    ref: decision.actionRef,
    label: decision.actionLabel,
    formOrigin,
    outcome: receipt.outcome,
    content: receipt.content,
    requestsAfterClick: receipt.requestsAfterClick ?? [],
    sendControlPresent: pressFacts?.sendControlPresent ?? undefined,
    browserPressIssued: true,
  });
  noteChallengeRejection(run.challengeAttempts, {
    screen: tabScreenKey(prePress),
    before: prePress,
    after: isTrackedFormPage(run, afterPress) ? afterPress : null,
    label: decision.actionLabel,
    outcome: receipt.outcome,
    detail: receipt.content,
    requests: receipt.requestsAfterClick ?? [],
  });
}
