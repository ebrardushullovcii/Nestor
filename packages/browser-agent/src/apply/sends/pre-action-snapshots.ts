import type { ApplicationAttachmentReceipt } from "@nestor/contracts";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import { buildAttachmentReceipt } from "../attachments/attachment-receipt";
import {
  buildLiveEmployerAuxiliaryPrePressSnapshot,
  type EmployerAuxiliaryPrePressResult,
  type EmployerAuxiliarySendSnapshot,
} from "./employer-auxiliary-send";
import { questionPrompt } from "../form-state/question-text";
import {
  isApplicantAnswerControl,
  isBackingChoiceControl,
} from "../form-state/step-receipts";
import type {
  ApplyAgentResult,
  ApplyFormControl,
  ApplyFormObservation,
  ApplyPrePressSnapshot,
} from "../types";
import type { TrackedAttemptedAttachment } from "../attachments/tracked-attachment";
import type { AuxiliaryTabFormState } from "../tabs/tab-form";
import { isSameAuxiliaryApplicationRoute } from "../tabs/tab-upload-state";

export interface PrimarySendSnapshot {
  finalUrl: string | null;
  reviewFilled: ApplyAgentResult["filled"];
  observedFieldKeys: string[];
  attachments: ApplyAgentResult["attachments"];
  attachmentReceipt?: ApplicationAttachmentReceipt;
}

export interface PrimaryOutOfBandPrePress {
  origin: string | null;
  prePressSnapshot: ApplyPrePressSnapshot;
  sendSnapshot: PrimarySendSnapshot;
}

export function buildPrimaryPrePressSnapshot(params: {
  observation: ApplyFormObservation | null;
  isAuxiliaryTab: (observation: ApplyFormObservation) => boolean;
  safeReviewFilled: () => ApplyAgentResult["filled"];
  reviewAttachments: ReadonlyMap<
    string,
    ApplyAgentResult["attachments"][number]
  >;
  attemptedAttachments: ReadonlyMap<string, TrackedAttemptedAttachment>;
  observedFields: ReadonlySet<string>;
  fileInputObserved?: boolean;
  uploadsAttempted?: number;
  redactText: (text: string) => string;
}): PrimaryOutOfBandPrePress | null {
  const {
    observation,
    isAuxiliaryTab,
    safeReviewFilled,
    reviewAttachments,
    attemptedAttachments,
    observedFields,
    fileInputObserved,
    uploadsAttempted,
    redactText,
  } = params;
  if (!observation || isAuxiliaryTab(observation)) return null;
  const url = URL.parse(observation.url ?? "");
  if (!url || !["http:", "https:"].includes(url.protocol)) return null;
  const finalUrl =
    sanitizeRecordedUrl(observation.url) ?? observation.url ?? null;
  const reviewFilledEntries = safeReviewFilled();
  const primaryAttachments = [...reviewAttachments.entries()]
    .filter(([key]) => !attemptedAttachments.get(key)?.auxiliaryTabId)
    .map(([, entry]) => entry);
  if (!reviewFilledEntries.length && !primaryAttachments.length) return null;
  const backingRefs = new Set(
    observation.controls
      .filter((control) =>
        isBackingChoiceControl(control, observation.controls),
      )
      .map((control) => control.ref),
  );
  const fields = observation.controls.filter(
    (control) =>
      control.visible &&
      !control.disabled &&
      !backingRefs.has(control.ref) &&
      isApplicantAnswerControl(control),
  );
  const fieldNames = (predicate: (control: ApplyFormControl) => boolean) => [
    ...new Set(
      fields
        .filter(predicate)
        .map((control) => redactText(questionPrompt(control))),
    ),
  ];
  const observedFieldKeys = [...observedFields];
  const attachmentReceipt = buildAttachmentReceipt({
    attachments: primaryAttachments,
    filled: reviewFilledEntries,
    observation,
    redactText,
    fileInputObserved:
      Boolean(fileInputObserved) ||
      observation.controls.some((control) => control.kind === "file"),
    uploadsAttempted: uploadsAttempted ?? 0,
  });
  return {
    origin: observation.origin || url.origin,
    prePressSnapshot: {
      observation: {
        pageUrl: url.origin + url.pathname,
        headings: observation.headings.map(({ text }) => redactText(text)),
        step: observation.step,
        answeredFields: fieldNames((control) => control.answered),
        missingRequiredFields: fieldNames(
          (control) => control.required && !control.answered,
        ),
        invalidFields: fieldNames((control) => control.invalid),
      },
      review: {
        reviewFilled: reviewFilledEntries,
        reviewAttachments: primaryAttachments,
        reviewObservedFieldKeys: observedFieldKeys,
        attachmentReceipt,
      },
    },
    sendSnapshot: {
      finalUrl,
      reviewFilled: [...reviewFilledEntries],
      observedFieldKeys,
      attachments: [...primaryAttachments],
      attachmentReceipt,
    },
  };
}

export function resolveOutOfBandAuxiliarySnapshot(params: {
  observation: ApplyFormObservation | null;
  targetSendId: string | undefined;
  activeAuxTabId: string | undefined;
  isPrivateAuxTab: (
    observation: ApplyFormObservation,
    tabId: string,
  ) => boolean;
  employerAuxiliarySendSnapshots: ReadonlyMap<
    string,
    EmployerAuxiliarySendSnapshot
  >;
  canBindAuxiliarySnapshotToSend: (
    sendCallId: string | undefined,
    tabId: string,
  ) => boolean;
  promoteEmployerAuxTab: (
    observation: ApplyFormObservation,
    tabId: string,
  ) => boolean;
  markEmployerAuxTabPromoted: (tabId: string) => void;
  auxiliaryTabForms: ReadonlyMap<string, AuxiliaryTabFormState>;
  reviewAttachments: ReadonlyMap<
    string,
    ApplyAgentResult["attachments"][number]
  >;
  attemptedAttachments: ReadonlyMap<string, TrackedAttemptedAttachment>;
  lastAuxPreActionSnapshots: ReadonlyMap<
    string,
    EmployerAuxiliaryPrePressResult
  >;
  lastClosedAuxPreActionSnapshot: EmployerAuxiliaryPrePressResult | null;
  lastPrimaryPreActionSnapshot: PrimaryOutOfBandPrePress | null;
  primaryFilledCount: number;
  isSafeValue: (entry: ApplyAgentResult["filled"][number]) => boolean;
  redactText: (text: string) => string;
}): EmployerAuxiliaryPrePressResult | null {
  const {
    observation,
    targetSendId,
    activeAuxTabId,
    isPrivateAuxTab,
    employerAuxiliarySendSnapshots,
    canBindAuxiliarySnapshotToSend,
    promoteEmployerAuxTab,
    markEmployerAuxTabPromoted,
    auxiliaryTabForms,
    reviewAttachments,
    attemptedAttachments,
    lastAuxPreActionSnapshots,
    lastClosedAuxPreActionSnapshot,
    lastPrimaryPreActionSnapshot,
    primaryFilledCount,
    isSafeValue,
    redactText,
  } = params;
  if (targetSendId && employerAuxiliarySendSnapshots.has(targetSendId)) {
    return null;
  }
  if (
    observation &&
    activeAuxTabId &&
    !isPrivateAuxTab(observation, activeAuxTabId) &&
    canBindAuxiliarySnapshotToSend(targetSendId, activeAuxTabId)
  ) {
    // Check a cached pre-action snapshot captured BEFORE a post-click redirect
    // (e.g. `/jobs/4092/apply` -> `/thank-you`) even if the confirmation route
    // reset the live form bucket.
    const preAction = lastAuxPreActionSnapshots.get(activeAuxTabId) ?? null;
    const promoted =
      promoteEmployerAuxTab(observation, activeAuxTabId) || Boolean(preAction);
    if (promoted) {
      if (preAction) markEmployerAuxTabPromoted(activeAuxTabId);
      const live = buildLiveEmployerAuxiliaryPrePressSnapshot({
        observation,
        activeAuxTabId,
        auxiliaryTabForms,
        reviewAttachments,
        attemptedAttachments,
        isSafeValue,
        redactText,
      });
      if (
        live &&
        (live.sendSnapshot.reviewFilled.length > 0 ||
          live.sendSnapshot.attachments.length > 0)
      ) {
        return preAction &&
          live.sendSnapshot.attachments.length === 0 &&
          preAction.sendSnapshot.attachments.length > 0
          ? {
              prePressSnapshot: {
                ...live.prePressSnapshot,
                review: {
                  ...live.prePressSnapshot.review,
                  reviewAttachments: [...preAction.sendSnapshot.attachments],
                  ...(preAction.sendSnapshot.attachmentReceipt
                    ? {
                        attachmentReceipt:
                          preAction.sendSnapshot.attachmentReceipt,
                      }
                    : {}),
                },
              },
              sendSnapshot: {
                ...live.sendSnapshot,
                attachments: [...preAction.sendSnapshot.attachments],
                ...(preAction.sendSnapshot.attachmentReceipt
                  ? {
                      attachmentReceipt:
                        preAction.sendSnapshot.attachmentReceipt,
                    }
                  : {}),
              },
            }
          : live;
      }
      if (preAction) return preAction;
      return live;
    }
  }
  if (
    !activeAuxTabId &&
    lastClosedAuxPreActionSnapshot &&
    lastPrimaryPreActionSnapshot === null &&
    canBindAuxiliarySnapshotToSend(
      targetSendId,
      lastClosedAuxPreActionSnapshot.sendSnapshot.tabId,
    ) &&
    primaryFilledCount === 0 &&
    ![...reviewAttachments.keys()].some(
      (key) => !attemptedAttachments.get(key)?.auxiliaryTabId,
    )
  ) {
    return lastClosedAuxPreActionSnapshot;
  }
  return null;
}

export function resolveOutOfBandPrimarySnapshot(params: {
  receiptOnly: boolean;
  observation: ApplyFormObservation | null;
  primaryObservation: ApplyFormObservation | null;
  targetSendId: string | undefined;
  primarySendSnapshots: ReadonlyMap<string, PrimarySendSnapshot>;
  employerAuxiliarySendSnapshots: ReadonlyMap<
    string,
    EmployerAuxiliarySendSnapshot
  >;
  priorSendCallIds: ReadonlySet<string>;
  pressedSendTabId: string | undefined;
  primaryFilledCount: number;
  attemptedAttachments: ReadonlyMap<string, TrackedAttemptedAttachment>;
  lastPrimaryPreActionSnapshot: PrimaryOutOfBandPrePress | null;
  isAuxiliaryTab: (observation: ApplyFormObservation) => boolean;
  buildPrimarySnapshot: (
    observation: ApplyFormObservation | null,
  ) => PrimaryOutOfBandPrePress | null;
}): PrimaryOutOfBandPrePress | null {
  const {
    receiptOnly,
    observation,
    primaryObservation,
    targetSendId,
    primarySendSnapshots,
    employerAuxiliarySendSnapshots,
    priorSendCallIds,
    pressedSendTabId,
    primaryFilledCount,
    attemptedAttachments,
    lastPrimaryPreActionSnapshot,
    isAuxiliaryTab,
    buildPrimarySnapshot,
  } = params;
  if (receiptOnly) return null;
  if (
    targetSendId &&
    (primarySendSnapshots.has(targetSendId) ||
      employerAuxiliarySendSnapshots.has(targetSendId) ||
      priorSendCallIds.has(targetSendId) ||
      pressedSendTabId)
  ) {
    return null;
  }
  const hasPrimaryRunWork =
    primaryFilledCount > 0 ||
    [...attemptedAttachments.values()].some((a) => !a.auxiliaryTabId) ||
    lastPrimaryPreActionSnapshot !== null;
  if (!hasPrimaryRunWork) {
    return null;
  }
  const primaryObs =
    observation && !isAuxiliaryTab(observation)
      ? observation
      : primaryObservation;
  const live = buildPrimarySnapshot(primaryObs);
  const currentOrigin =
    primaryObs?.origin ||
    (primaryObs?.url ? (URL.parse(primaryObs.url)?.origin ?? null) : null);
  const preAction =
    lastPrimaryPreActionSnapshot &&
    (!currentOrigin ||
      !lastPrimaryPreActionSnapshot.origin ||
      lastPrimaryPreActionSnapshot.origin === currentOrigin) &&
    (!primaryObs?.url ||
      isSameAuxiliaryApplicationRoute(
        lastPrimaryPreActionSnapshot.prePressSnapshot.observation.pageUrl,
        primaryObs.url,
      ) ||
      lastPrimaryPreActionSnapshot.origin === currentOrigin)
      ? lastPrimaryPreActionSnapshot
      : null;
  if (!live) return preAction;
  if (
    preAction &&
    live.sendSnapshot.attachments.length === 0 &&
    preAction.sendSnapshot.attachments.length > 0
  ) {
    return {
      origin: live.origin,
      prePressSnapshot: {
        ...live.prePressSnapshot,
        review: {
          ...live.prePressSnapshot.review,
          reviewAttachments: [...preAction.sendSnapshot.attachments],
          ...(preAction.sendSnapshot.attachmentReceipt
            ? {
                attachmentReceipt: preAction.sendSnapshot.attachmentReceipt,
              }
            : {}),
        },
      },
      sendSnapshot: {
        ...live.sendSnapshot,
        attachments: [...preAction.sendSnapshot.attachments],
        ...(preAction.sendSnapshot.attachmentReceipt
          ? {
              attachmentReceipt: preAction.sendSnapshot.attachmentReceipt,
            }
          : {}),
      },
    };
  }
  return live;
}
