import { normalizeFormQuestionPrompt } from "@nestor/contracts";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import type { ApplyAgentResult, ApplyFormObservation } from "../types";
import type { TrackedAttemptedAttachment } from "../attachments/tracked-attachment";
import { isSessionSubStepUrl } from "./employer-tabs";
import { type ReviewFormBucket, createReviewFormBucket } from "./review-form";
import { isSameAuxiliaryApplicationRoute } from "./tab-upload-state";

export interface AuxiliaryTabFormState extends ReviewFormBucket {
  tabId: string;
  filled: ApplyAgentResult["filled"];
  lastObservation: ApplyFormObservation | null;
  lastOrigin: string | null;
  lastRouteUrl: string | null;
  entryUrl: string | null;
  postSendSupersededAttachmentKeys: Set<string>;
  postSendSupersededControlLabels: Set<string>;
  postSendSupersededDocumentIds: Set<string>;
  fileInputObserved: boolean;
  fileInputRoutes?: Set<string | null>;
  uploadsAttempted: number;
  hasFormWork: boolean;
  lastWorkOrder: number;
}

export function createAuxiliaryTabFormState(
  tabId: string,
): AuxiliaryTabFormState {
  return {
    tabId,
    ...createReviewFormBucket(),
    filled: [],
    lastObservation: null,
    lastOrigin: null,
    lastRouteUrl: null,
    entryUrl: null,
    postSendSupersededAttachmentKeys: new Set(),
    postSendSupersededControlLabels: new Set(),
    postSendSupersededDocumentIds: new Set(),
    fileInputObserved: false,
    fileInputRoutes: new Set(),
    uploadsAttempted: 0,
    hasFormWork: false,
    lastWorkOrder: 0,
  };
}

export function resetAuxiliaryTabFormForRouteChange(
  tabState: AuxiliaryTabFormState,
  next: ApplyFormObservation,
  lockedForSend: boolean,
): void {
  const nextOrigin = next.origin || URL.parse(next.url ?? "")?.origin || null;
  const sanitizedNextUrl = sanitizeRecordedUrl(next.url);
  const originChanged = Boolean(
    tabState.lastOrigin && nextOrigin && tabState.lastOrigin !== nextOrigin,
  );
  const postingRouteChanged = Boolean(
    !originChanged &&
    tabState.lastRouteUrl &&
    sanitizedNextUrl &&
    !isSameAuxiliaryApplicationRoute(tabState.lastRouteUrl, sanitizedNextUrl),
  );
  if (!lockedForSend && (originChanged || postingRouteChanged)) {
    tabState.reviewFilled.clear();
    tabState.reviewLabels.clear();
    tabState.observedFields.clear();
    tabState.siteRejectedFilled.clear();
    tabState.postSendClearedFieldKeys.clear();
    tabState.postSendClearedLabels.clear();
    tabState.fieldOwners.clear();
    tabState.filled.length = 0;
    tabState.preSendReviewSnapshot = null;
    tabState.postSendSupersededAttachmentKeys.clear();
    tabState.postSendSupersededControlLabels.clear();
    tabState.postSendSupersededDocumentIds.clear();
    tabState.fileInputObserved = false;
    tabState.fileInputRoutes?.clear();
    tabState.uploadsAttempted = 0;
    tabState.entryUrl = null;
    tabState.hasFormWork = false;
  }
  tabState.lastObservation = next;
  if (nextOrigin) {
    tabState.lastOrigin = nextOrigin;
  }
  if (sanitizedNextUrl) {
    tabState.lastRouteUrl = sanitizedNextUrl;
    if (!tabState.entryUrl && !isSessionSubStepUrl(sanitizedNextUrl)) {
      tabState.entryUrl = sanitizedNextUrl;
    }
  }
}

export function recordAuxiliaryPostSendAttachmentInvalidation(
  tabState: AuxiliaryTabFormState,
  input: {
    fieldKey?: string | undefined;
    controlLabel?: string | undefined;
    documentId?: string | undefined;
  },
): void {
  if (!tabState.preSendReviewSnapshot) return;
  if (input.fieldKey) {
    tabState.postSendSupersededAttachmentKeys.add(input.fieldKey);
  }
  const normalizedLabel = input.controlLabel
    ? normalizeFormQuestionPrompt(input.controlLabel)
    : "";
  if (normalizedLabel) {
    tabState.postSendSupersededControlLabels.add(normalizedLabel);
  }
  if (input.documentId) {
    tabState.postSendSupersededDocumentIds.add(input.documentId);
  }
}

export function supersedeAuxiliarySlotOnUpload(input: {
  tabState: AuxiliaryTabFormState;
  tabId: string;
  fieldKey: string;
  controlLabel: string;
  controlKey?: string | undefined;
  controlRef?: string | undefined;
  frame: string;
  previousDocumentId?: string | undefined;
  attemptedAttachments: Map<string, TrackedAttemptedAttachment>;
  reviewAttachments: Map<string, ApplyAgentResult["attachments"][number]>;
  retainedAttachmentsSeen: Map<string, unknown>;
}): void {
  const {
    tabState,
    tabId,
    fieldKey,
    controlLabel,
    controlKey,
    controlRef,
    frame,
    previousDocumentId,
    attemptedAttachments,
    reviewAttachments,
    retainedAttachmentsSeen,
  } = input;
  recordAuxiliaryPostSendAttachmentInvalidation(tabState, {
    fieldKey,
    controlLabel,
    documentId: previousDocumentId,
  });
  const uploadedLabel = normalizeFormQuestionPrompt(controlLabel);
  for (const [otherKey, other] of [...attemptedAttachments]) {
    if (otherKey === fieldKey || other.auxiliaryTabId !== tabId) continue;
    const sameControlSlot = Boolean(
      (controlKey && other.controlKey === controlKey) ||
      (controlRef && other.ref === controlRef && other.frame === frame) ||
      (uploadedLabel &&
        normalizeFormQuestionPrompt(
          other.nativeControlLabel ?? other.entry.controlLabel,
        ) === uploadedLabel),
    );
    if (!sameControlSlot) continue;
    recordAuxiliaryPostSendAttachmentInvalidation(tabState, {
      fieldKey: otherKey,
      controlLabel: other.nativeControlLabel ?? other.entry.controlLabel,
      documentId: other.entry.documentId,
    });
    attemptedAttachments.delete(otherKey);
    reviewAttachments.delete(otherKey);
    retainedAttachmentsSeen.delete(otherKey);
  }
}
