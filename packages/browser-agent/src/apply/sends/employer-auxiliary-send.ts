import type { ApplicationAttachmentReceipt } from "@nestor/contracts";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import {
  buildAttachmentReceipt,
  hasObservedFileInputForObservation,
} from "../attachments/attachment-receipt";
import { promoteAuxiliaryAttachmentForEmployer } from "../tabs/own-browser-handoff";
import { questionPrompt } from "../form-state/question-text";
import {
  isApplicantAnswerControl,
  isBackingChoiceControl,
} from "../form-state/step-receipts";
import type {
  ApplyAgentResult,
  ApplyFormControl,
  ApplyFormObservation,
} from "../types";
import type { TrackedAttemptedAttachment } from "../attachments/tracked-attachment";
import type { AuxiliaryTabFormState } from "../tabs/tab-form";
import { sanitizeUploadPageUrl } from "../tabs/tab-upload-state";

export interface EmployerAuxiliarySendSnapshot {
  tabId: string;
  finalUrl: string;
  observation: ApplyFormObservation;
  filled: ApplyAgentResult["filled"];
  reviewFilled: ApplyAgentResult["filled"];
  observedFieldKeys: string[];
  attachments: ApplyAgentResult["attachments"];
  attachmentReceipt?: ApplicationAttachmentReceipt;
}

export interface EmployerAuxiliaryPrePressResult {
  prePressSnapshot: {
    observation: {
      pageUrl: string;
      headings: string[];
      step: ApplyFormObservation["step"];
      answeredFields: string[];
      missingRequiredFields: string[];
      invalidFields: string[];
    };
    review: {
      reviewFilled: ApplyAgentResult["filled"];
      reviewAttachments: ApplyAgentResult["attachments"];
      reviewObservedFieldKeys: string[];
      attachmentReceipt?: ApplicationAttachmentReceipt;
    };
  };
  sendSnapshot: EmployerAuxiliarySendSnapshot;
}

function fieldKeyOrigin(fieldKey: string | undefined): string | null {
  if (!fieldKey) return null;
  const separatorIndex = fieldKey.indexOf("|");
  if (separatorIndex <= 0) return null;
  return URL.parse(fieldKey.slice(0, separatorIndex))?.origin ?? null;
}

/**
 * Extracts the serialized frame's origin from a tracked upload attempt so
 * cross-origin iframe controls (including aria-hidden inputs skipped by
 * review `fieldOwners`) never fall back to the host tab's origin.
 */
export function trackedFrameOrigin(frame: string | undefined): string | null {
  if (!frame) return null;
  try {
    const parsed = JSON.parse(frame) as { origin?: unknown } | null;
    return typeof parsed?.origin === "string" && parsed.origin
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
}

/**
 * Builds the pre-press snapshot and durable send snapshot for a non-private,
 * employer-bound auxiliary tab (e.g. an external ATS opened from a job board),
 * applying send-control form/frame/origin scoping so sibling forms or other
 * iframes on the same page cannot leak into the snapshot while earlier steps
 * of the same application are preserved.
 */
export function buildEmployerAuxiliaryPrePressSnapshot(input: {
  savedResume?: string | undefined;
  tabState: AuxiliaryTabFormState;
  prePress: ApplyFormObservation;
  submitReviewAttachments: ApplyAgentResult["attachments"];
  attemptedAttachments: ReadonlyMap<string, TrackedAttemptedAttachment>;
  isSafeValue: (entry: ApplyAgentResult["filled"][number]) => boolean;
  redactText: (text: string) => string;
  backingRefs: ReadonlySet<string>;
  effectiveOrigin?: string | null | undefined;
  includeFieldKey?: ((key: string) => boolean) | undefined;
  includeAttachment?:
    | ((
        entry: ApplyAgentResult["attachments"][number],
        tracked: TrackedAttemptedAttachment,
      ) => boolean)
    | undefined;
  includeControl?: ((control: ApplyFormControl) => boolean) | undefined;
}): EmployerAuxiliaryPrePressResult | null {
  const {
    tabState,
    prePress,
    submitReviewAttachments,
    attemptedAttachments,
    isSafeValue,
    redactText,
    backingRefs,
    effectiveOrigin,
    includeFieldKey,
    includeAttachment,
    includeControl,
  } = input;
  const finalUrl = sanitizeRecordedUrl(prePress.url);
  const parsed = URL.parse(finalUrl ?? prePress.url ?? "");
  if (!finalUrl || !parsed || !["http:", "https:"].includes(parsed.protocol)) {
    return null;
  }
  const pageUrl = parsed.origin + parsed.pathname;
  const fallbackTabPageUrl = sanitizeUploadPageUrl(prePress.url);
  const targetOrigin = effectiveOrigin || prePress.origin || parsed.origin;
  const keyMatchesOrigin = (key: string | undefined): boolean => {
    if (!key) return true;
    const ownerOrigin = tabState.fieldOwners.get(key)?.frameOrigin ?? null;
    const origin = ownerOrigin ?? fieldKeyOrigin(key);
    return !origin || origin === targetOrigin;
  };
  const reviewFilled = [...tabState.reviewFilled.entries()]
    .filter(([key, entry]) => {
      if (!isSafeValue(entry)) return false;
      if (includeFieldKey && !includeFieldKey(key)) return false;
      return keyMatchesOrigin(key);
    })
    .map(([, entry]) => entry);
  const reviewObservedFieldKeys = [...tabState.observedFields].filter((key) => {
    if (includeFieldKey && !includeFieldKey(key)) return false;
    return keyMatchesOrigin(key);
  });
  const attachments = submitReviewAttachments
    .filter((entry) => {
      const tracked = entry.fieldKey
        ? attemptedAttachments.get(entry.fieldKey)
        : undefined;
      if (tracked?.auxiliaryTabId !== tabState.tabId) return false;
      if (includeAttachment) return includeAttachment(entry, tracked);
      const scopedKey = tracked.nativeFieldKey ?? entry.fieldKey;
      if (includeFieldKey && scopedKey && !includeFieldKey(scopedKey))
        return false;
      const attachmentOrigin =
        (scopedKey ? tabState.fieldOwners.get(scopedKey)?.frameOrigin : null) ??
        trackedFrameOrigin(tracked.frame) ??
        tracked.origin;
      if (targetOrigin && attachmentOrigin && attachmentOrigin !== targetOrigin)
        return false;
      return true;
    })
    .map((entry) =>
      promoteAuxiliaryAttachmentForEmployer(
        entry,
        entry.fieldKey ? attemptedAttachments.get(entry.fieldKey) : undefined,
        fallbackTabPageUrl,
      ),
    );
  const applicantFields = prePress.controls.filter(
    (control) =>
      control.visible &&
      !control.disabled &&
      !backingRefs.has(control.ref) &&
      isApplicantAnswerControl(control) &&
      (!includeControl || includeControl(control)),
  );
  const fieldNames = (predicate: (control: ApplyFormControl) => boolean) => [
    ...new Set(
      applicantFields
        .filter(predicate)
        .map((control) => redactText(questionPrompt(control))),
    ),
  ];
  const attachmentReceipt = buildAttachmentReceipt({
    savedResume: input.savedResume,
    attachments,
    filled: reviewFilled,
    observation: prePress,
    includeControl,
    redactText,
    fileInputObserved: hasObservedFileInputForObservation({
      observation: prePress,
      seenRoutes: tabState.fileInputRoutes,
      uploadsAttempted: tabState.uploadsAttempted,
      includeControl,
      fallbackObserved: tabState.fileInputObserved,
    }),
    uploadsAttempted: tabState.uploadsAttempted,
  });
  return {
    prePressSnapshot: {
      observation: {
        pageUrl,
        headings: prePress.headings.map(({ text }) => redactText(text)),
        step: prePress.step,
        answeredFields: fieldNames((control) => control.answered),
        missingRequiredFields: fieldNames(
          (control) => control.required && !control.answered,
        ),
        invalidFields: fieldNames((control) => control.invalid),
      },
      review: {
        reviewFilled,
        reviewAttachments: attachments,
        reviewObservedFieldKeys,
        attachmentReceipt,
      },
    },
    sendSnapshot: {
      tabId: tabState.tabId,
      finalUrl,
      observation: prePress,
      filled: reviewFilled,
      reviewFilled,
      observedFieldKeys: reviewObservedFieldKeys,
      attachments,
      attachmentReceipt,
    },
  };
}

/**
 * Builds both the pre-press snapshot (for durable send-ledger persistence) and
 * the in-memory send snapshot for an out-of-band confirmed submission on a
 * tracked, non-private employer auxiliary tab.
 */
export function buildLiveEmployerAuxiliaryPrePressSnapshot(input: {
  observation: ApplyFormObservation;
  activeAuxTabId: string;
  auxiliaryTabForms: ReadonlyMap<string, AuxiliaryTabFormState>;
  reviewAttachments: ReadonlyMap<
    string,
    ApplyAgentResult["attachments"][number]
  >;
  attemptedAttachments: ReadonlyMap<string, TrackedAttemptedAttachment>;
  isSafeValue: (entry: ApplyAgentResult["filled"][number]) => boolean;
  redactText: (text: string) => string;
}): EmployerAuxiliaryPrePressResult | null {
  const {
    observation,
    activeAuxTabId,
    auxiliaryTabForms,
    reviewAttachments,
    attemptedAttachments,
    isSafeValue,
    redactText,
  } = input;
  const tabState = auxiliaryTabForms.get(activeAuxTabId);
  if (
    !tabState ||
    (!tabState.hasFormWork && tabState.reviewFilled.size === 0)
  ) {
    return null;
  }
  const backingRefs = new Set(
    observation.controls
      .filter((control) =>
        isBackingChoiceControl(control, observation.controls),
      )
      .map((control) => control.ref),
  );
  const liveAttachments = [...reviewAttachments.entries()]
    .filter(([key]) => {
      const tracked = attemptedAttachments.get(key);
      if (tracked?.auxiliaryTabId !== activeAuxTabId) return false;
      const nativeKey = tracked.nativeFieldKey ?? key;
      const attachmentOrigin =
        tabState.fieldOwners.get(nativeKey)?.frameOrigin ??
        trackedFrameOrigin(tracked.frame) ??
        tracked.origin;
      return (
        Boolean(observation.origin) && attachmentOrigin === observation.origin
      );
    })
    .map(([, entry]) => entry);
  return buildEmployerAuxiliaryPrePressSnapshot({
    tabState,
    prePress: observation,
    submitReviewAttachments: liveAttachments,
    attemptedAttachments,
    isSafeValue,
    redactText,
    backingRefs,
  });
}

/**
 * Captures a live send snapshot for an out-of-band confirmed submission on a
 * tracked, non-private employer auxiliary tab.
 */
export function captureLiveEmployerAuxiliarySendSnapshot(input: {
  observation: ApplyFormObservation;
  activeAuxTabId: string;
  auxiliaryTabForms: ReadonlyMap<string, AuxiliaryTabFormState>;
  reviewAttachments: ReadonlyMap<
    string,
    ApplyAgentResult["attachments"][number]
  >;
  attemptedAttachments: ReadonlyMap<string, TrackedAttemptedAttachment>;
  isSafeValue: (entry: ApplyAgentResult["filled"][number]) => boolean;
  redactText: (text: string) => string;
}): EmployerAuxiliarySendSnapshot | null {
  return (
    buildLiveEmployerAuxiliaryPrePressSnapshot(input)?.sendSnapshot ?? null
  );
}
