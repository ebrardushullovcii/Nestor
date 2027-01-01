import { redactVerificationText } from "@nestor/core/run-trace";
import {
  buildLiveEmployerAuxiliaryPrePressSnapshot,
  type EmployerAuxiliaryPrePressResult,
} from "./employer-auxiliary-send";
import {
  buildPrimaryPrePressSnapshot as buildPrimaryPrePressSnapshotImpl,
  resolveOutOfBandAuxiliarySnapshot,
  resolveOutOfBandPrimarySnapshot as resolveOutOfBandPrimarySnapshotImpl,
  type PrimaryOutOfBandPrePress,
} from "./pre-action-snapshots";
import type { ApplyRun } from "../run/apply-run";
import {
  isSafeReviewEntry,
  safeReviewFilled,
} from "../form-state/review-answers";
import {
  isPrivateAuxTab,
  isPromotableEmployerAuxTab,
  promoteEmployerAuxTab,
} from "../tabs/helper-tabs";
import type { ApplyFormObservation } from "../../page/page-types";
import { auxiliaryTab } from "../../page/page-view";

export function canBindAuxiliarySnapshotToSend(
  run: ApplyRun,
  sendCallId: string | undefined,
  activeAuxTabId: string,
): boolean {
  if (sendCallId) {
    const press = run.pressedSends.get(sendCallId);
    if (press) return press.tabId === activeAuxTabId;
    if (run.priorSendCallIds.has(sendCallId)) return false;
  }
  return true;
}

function buildPrimaryPrePressSnapshot(
  run: ApplyRun,
  observation: ApplyFormObservation | null,
): PrimaryOutOfBandPrePress | null {
  return buildPrimaryPrePressSnapshotImpl({
    observation,
    isAuxiliaryTab: (obs) => Boolean(auxiliaryTab(obs)),
    safeReviewFilled: (...args) => safeReviewFilled(run, ...args),
    reviewAttachments: run.reviewAttachments,
    attemptedAttachments: run.attemptedAttachments,
    observedFields: run.observedFields,
    fileInputObserved: observation
      ? run.primaryUploadTracker.hasFileInput(
          observation.origin,
          observation.url,
        )
      : false,
    uploadsAttempted: observation
      ? run.primaryUploadTracker.uploadsAttempted(observation.origin)
      : 0,
    redactText: redactVerificationText,
  });
}

export function capturePreActionSnapshot(
  run: ApplyRun,
  observation: ApplyFormObservation | null,
): void {
  if (!observation) return;
  const activeAux = auxiliaryTab(observation);
  if (!activeAux) {
    run.lastClosedAuxPreActionSnapshot = null;
    run.lastPrimaryPreActionSnapshot = buildPrimaryPrePressSnapshot(
      run,
      observation,
    );
    return;
  }
  if (!isPromotableEmployerAuxTab(run, observation, activeAux.id)) {
    run.lastAuxPreActionSnapshots.delete(activeAux.id);
    return;
  }
  const auxSnap = buildLiveEmployerAuxiliaryPrePressSnapshot({
    observation,
    activeAuxTabId: activeAux.id,
    auxiliaryTabForms: run.auxiliaryTabForms,
    reviewAttachments: run.reviewAttachments,
    attemptedAttachments: run.attemptedAttachments,
    isSafeValue: (entry) => isSafeReviewEntry(run, entry),
    redactText: redactVerificationText,
  });
  if (
    auxSnap &&
    (auxSnap.sendSnapshot.reviewFilled.length > 0 ||
      auxSnap.sendSnapshot.attachments.length > 0)
  ) {
    run.lastAuxPreActionSnapshots.set(activeAux.id, auxSnap);
  } else {
    run.lastAuxPreActionSnapshots.delete(activeAux.id);
  }
}

export function resolveOutOfBandAuxSnapshot(
  run: ApplyRun,
  observation: ApplyFormObservation | null,
  targetSendId: string | undefined,
): EmployerAuxiliaryPrePressResult | null {
  return resolveOutOfBandAuxiliarySnapshot({
    observation,
    targetSendId,
    activeAuxTabId: observation ? auxiliaryTab(observation)?.id : undefined,
    isPrivateAuxTab: (...args) => isPrivateAuxTab(run, ...args),
    employerAuxiliarySendSnapshots: run.employerAuxiliarySendSnapshots,
    canBindAuxiliarySnapshotToSend: (...args) =>
      canBindAuxiliarySnapshotToSend(run, ...args),
    promoteEmployerAuxTab: (...args) => promoteEmployerAuxTab(run, ...args),
    markEmployerAuxTabPromoted: (tabId) => {
      run.employerBoundAuxiliaryTabs.add(tabId);
    },
    auxiliaryTabForms: run.auxiliaryTabForms,
    reviewAttachments: run.reviewAttachments,
    attemptedAttachments: run.attemptedAttachments,
    lastAuxPreActionSnapshots: run.lastAuxPreActionSnapshots,
    lastClosedAuxPreActionSnapshot: run.lastClosedAuxPreActionSnapshot,
    lastPrimaryPreActionSnapshot: run.lastPrimaryPreActionSnapshot,
    primaryFilledCount: run.filled.length,
    isSafeValue: (entry) => isSafeReviewEntry(run, entry),
    redactText: redactVerificationText,
  });
}

export function resolveOutOfBandPrimarySnapshot(
  run: ApplyRun,
  observation: ApplyFormObservation | null,
  targetSendId: string | undefined,
): PrimaryOutOfBandPrePress | null {
  return resolveOutOfBandPrimarySnapshotImpl({
    receiptOnly: run.receiptOnly,
    observation,
    primaryObservation: run.primaryObservation,
    targetSendId,
    primarySendSnapshots: run.primarySendSnapshots,
    employerAuxiliarySendSnapshots: run.employerAuxiliarySendSnapshots,
    priorSendCallIds: run.priorSendCallIds,
    pressedSendTabId: targetSendId
      ? run.pressedSends.get(targetSendId)?.tabId
      : undefined,
    primaryFilledCount: run.filled.length,
    attemptedAttachments: run.attemptedAttachments,
    lastPrimaryPreActionSnapshot: run.lastPrimaryPreActionSnapshot,
    isAuxiliaryTab: (obs) => Boolean(auxiliaryTab(obs)),
    buildPrimarySnapshot: (...args) =>
      buildPrimaryPrePressSnapshot(run, ...args),
  });
}
