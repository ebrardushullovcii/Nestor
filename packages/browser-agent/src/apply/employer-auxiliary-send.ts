import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import { sanitizeUploadPageUrl } from "./auxiliary-tab-attachments";
import type { TrackedAttemptedAttachment } from "./attachment-retention";
import {
  promoteAuxiliaryAttachmentForEmployer,
  type AuxiliaryTabFormState,
} from "./auxiliary-tab-handoff";
import { questionPrompt } from "./policy-executor";
import {
  isApplicantAnswerControl,
  isBackingChoiceControl,
} from "./step-receipts";
import type {
  ApplyAgentResult,
  ApplyFormControl,
  ApplyFormObservation,
} from "./types";

export interface EmployerAuxiliarySendSnapshot {
  tabId: string;
  finalUrl: string;
  observation: ApplyFormObservation;
  filled: ApplyAgentResult["filled"];
  reviewFilled: ApplyAgentResult["filled"];
  observedFieldKeys: string[];
  attachments: ApplyAgentResult["attachments"];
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
 * Builds the pre-press snapshot and durable send snapshot for a non-private,
 * employer-bound auxiliary tab (e.g. an external ATS opened from a job board),
 * filtering answers and attachments strictly to that tab's origin and slot IDs.
 */
export function buildEmployerAuxiliaryPrePressSnapshot(input: {
  tabState: AuxiliaryTabFormState;
  prePress: ApplyFormObservation;
  submitReviewAttachments: ApplyAgentResult["attachments"];
  attemptedAttachments: ReadonlyMap<string, TrackedAttemptedAttachment>;
  isSafeValue: (entry: ApplyAgentResult["filled"][number]) => boolean;
  redactText: (text: string) => string;
  backingRefs: ReadonlySet<string>;
}): EmployerAuxiliaryPrePressResult | null {
  const {
    tabState,
    prePress,
    submitReviewAttachments,
    attemptedAttachments,
    isSafeValue,
    redactText,
    backingRefs,
  } = input;
  const finalUrl = sanitizeRecordedUrl(prePress.url);
  const parsed = URL.parse(finalUrl ?? prePress.url ?? "");
  if (!finalUrl || !parsed || !["http:", "https:"].includes(parsed.protocol)) {
    return null;
  }
  const pageUrl = parsed.origin + parsed.pathname;
  const fallbackTabPageUrl = sanitizeUploadPageUrl(prePress.url);
  const tabOrigin = prePress.origin || parsed.origin;
  const reviewFilled = [...tabState.reviewFilled.values()].filter((entry) => {
    if (!isSafeValue(entry)) return false;
    const origin = fieldKeyOrigin(entry.fieldKey);
    return !origin || origin === tabOrigin;
  });
  const reviewObservedFieldKeys = [...tabState.observedFields].filter((key) => {
    const origin = fieldKeyOrigin(key);
    return !origin || origin === tabOrigin;
  });
  const attachments = submitReviewAttachments
    .filter((entry) => {
      const tracked = entry.fieldKey
        ? attemptedAttachments.get(entry.fieldKey)
        : undefined;
      return tracked?.auxiliaryTabId === tabState.tabId;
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
      isApplicantAnswerControl(control),
  );
  const fieldNames = (predicate: (control: ApplyFormControl) => boolean) => [
    ...new Set(
      applicantFields
        .filter(predicate)
        .map((control) => redactText(questionPrompt(control))),
    ),
  ];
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
      },
    },
    sendSnapshot: {
      tabId: tabState.tabId,
      finalUrl,
      observation: prePress,
      filled: [...tabState.filled],
      reviewFilled,
      observedFieldKeys: reviewObservedFieldKeys,
      attachments,
    },
  };
}

/**
 * Captures a live send snapshot for an out-of-band confirmed submission on a
 * tracked, non-private employer auxiliary tab (used by `record_send_outcome`
 * and `finish.sendOutcome` when `submit_application` was not called first).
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
  if (!tabState?.hasFormWork) return null;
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
      return (
        tracked?.auxiliaryTabId === activeAuxTabId &&
        tracked.origin === observation.origin
      );
    })
    .map(([, entry]) => entry);
  return (
    buildEmployerAuxiliaryPrePressSnapshot({
      tabState,
      prePress: observation,
      submitReviewAttachments: liveAttachments,
      attemptedAttachments,
      isSafeValue,
      redactText,
      backingRefs,
    })?.sendSnapshot ?? null
  );
}
