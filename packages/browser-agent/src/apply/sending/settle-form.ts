import { safePageUrl } from "../send-page-evidence";
import { flushDeferredPostSendInvalidations } from "../attachment-retention";
import { carryForwardPostVerificationAttachments } from "../post-verification-attachments";
import {
  reconcileReviewFormBucket,
  type AuxiliaryTabFormState,
} from "../auxiliary-tab-handoff";
import type {
  ApplyFormControl,
  ApplyFormObservation,
  ApplyAttachedDocument,
} from "../types";
import type { ApplyRun } from "../run/apply-run";
import { isPrivateReviewValue } from "../form-state/review-answers";
import { reconcileReview } from "../form-state/reconcile-review";
import {
  reviewLabel,
  missingChoiceQuestion,
  fieldKeyFor,
} from "../form-state/field-keys";
import { reconcileAttachments } from "../attachments/run-attachments";
import { saveProgress } from "../page/save-progress";

/** Bring what is remembered about the form up to date before a new press. */
export function settleFormBeforeSend(
  run: ApplyRun,
  input: {
    activeAuxiliaryTab:
      | {
          id: string;
          url: string;
          title: string;
          active: boolean;
          primary: boolean;
        }
      | undefined;
    isPostVerificationSubmit: boolean;
    prePress: ApplyFormObservation;
    trackedAuxTabState: AuxiliaryTabFormState | null;
  },
) {
  const {
    activeAuxiliaryTab,
    isPostVerificationSubmit,
    prePress,
    trackedAuxTabState,
  } = input;
  if (run.sendingForm && !activeAuxiliaryTab) {
    run.sendingForm = null;
    if (!isPostVerificationSubmit) {
      flushDeferredPostSendInvalidations({
        attemptedAttachments: run.attemptedAttachments,
        reviewAttachments: run.reviewAttachments,
        retainedAttachmentsSeen: run.retainedAttachmentsSeen,
        uploadResets: run.uploadResets,
        invalidatedUploads: run.invalidatedUploads,
      });
      reconcileReview(run, prePress, { forNewSend: true });
    }
  }
  if (activeAuxiliaryTab) {
    if (run.sendingAuxiliaryTab?.tabId === activeAuxiliaryTab.id)
      run.sendingAuxiliaryTab = null;
    reconcileAttachments(run, prePress);
    if (trackedAuxTabState) {
      reconcileReviewFormBucket({
        bucket: trackedAuxTabState,
        next: prePress,
        fieldKeyFor: (...args) => fieldKeyFor(run, ...args),
        reviewLabel: (...args) => reviewLabel(run, ...args),
        missingChoiceQuestion: (...args) => missingChoiceQuestion(run, ...args),
        isPrivateReviewValue: (...args) => isPrivateReviewValue(run, ...args),
        safePageUrl,
        nowIso: () => run.now().toISOString(),
      });
    }
    saveProgress(run, prePress);
  }
}

/** A send after a mailed code carries the files of the press before the code. */
export function carryVerifiedAttachments(
  run: ApplyRun,
  input: {
    activeAuxiliaryTab:
      | {
          id: string;
          url: string;
          title: string;
          active: boolean;
          primary: boolean;
        }
      | undefined;
    trackedAuxTabState: AuxiliaryTabFormState | null;
    isPostVerificationSubmit: boolean;
    prePressVerifyCode: ApplyFormControl | undefined;
    submitReviewAttachments: ApplyAttachedDocument[];
    prePress: ApplyFormObservation;
    sendOrigin: string | undefined;
  },
) {
  const {
    activeAuxiliaryTab,
    trackedAuxTabState,
    isPostVerificationSubmit,
    prePressVerifyCode,
    prePress,
    sendOrigin,
  } = input;
  let { submitReviewAttachments } = input;
  if (
    (!activeAuxiliaryTab || Boolean(trackedAuxTabState)) &&
    isPostVerificationSubmit &&
    prePressVerifyCode &&
    submitReviewAttachments.length === 0
  ) {
    const auxPreAction = activeAuxiliaryTab
      ? run.lastAuxPreActionSnapshots.get(activeAuxiliaryTab.id)
      : undefined;
    const safeCarried = carryForwardPostVerificationAttachments({
      prePressUrl: prePress.url,
      sendOrigin,
      ...(activeAuxiliaryTab ? { activeTabId: activeAuxiliaryTab.id } : {}),
      verifyCode: prePressVerifyCode,
      pressedSends: run.pressedSends,
      sendDecisions: run.sendDecisions,
      sendAttachmentSnapshots: run.sendAttachmentSnapshots,
      preSendReviewSnapshot: trackedAuxTabState
        ? trackedAuxTabState.preSendReviewSnapshot
          ? {
              url: trackedAuxTabState.lastRouteUrl,
              attachments: trackedAuxTabState.preSendReviewSnapshot.attachments,
            }
          : null
        : run.preSendReviewSnapshot,
      lastPrimaryPreActionSnapshot: activeAuxiliaryTab
        ? auxPreAction
          ? {
              origin: auxPreAction.sendSnapshot.observation.origin ?? null,
              sendSnapshot: auxPreAction.sendSnapshot,
            }
          : null
        : run.lastPrimaryPreActionSnapshot,
      attemptedAttachments: run.attemptedAttachments,
      invalidatedUploads: run.invalidatedUploads,
      safePageUrl,
    });
    if (safeCarried.length) {
      submitReviewAttachments = [...safeCarried];
      for (const entry of safeCarried) {
        if (entry.fieldKey) run.reviewAttachments.set(entry.fieldKey, entry);
      }
    }
  }
  return submitReviewAttachments;
}
