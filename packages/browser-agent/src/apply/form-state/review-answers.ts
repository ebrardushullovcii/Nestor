import {
  wasObservedInPrivateMailbox,
  redactVerificationText,
} from "@nestor/core/run-trace";
import {
  isApplicantIdentityFieldLabel,
  isCanonicalProfileIdentityValue,
} from "../sends/send-outcome-state";
import type { ApplyAgentResult, ApplyFormObservation } from "../types";
import type { ApplyRun } from "../run/apply-run";
import { safePageUrl } from "../sends/send-evidence";
import { reviewLabel, missingChoiceQuestion, fieldKeyFor } from "./field-keys";
import { reconcileAttachments } from "../attachments/run-attachments";
import { reconcileReviewFormBucket } from "../tabs/read-review-form";

export function isPrivateReviewValue(
  run: ApplyRun,
  value: string,
  fieldLabel?: string,
  isCodeField = false,
): boolean {
  return (
    redactVerificationText(value) !== value ||
    (!(
      !isCodeField &&
      fieldLabel &&
      isApplicantIdentityFieldLabel(fieldLabel) &&
      isCanonicalProfileIdentityValue(value, run.profileIdentity)
    ) &&
      wasObservedInPrivateMailbox(value))
  );
}

export function isSafeReviewEntry(
  run: ApplyRun,
  entry: ApplyAgentResult["filled"][number],
): boolean {
  return !isPrivateReviewValue(run, entry.answer.value, entry.label);
}

export function safeReviewFilled(run: ApplyRun): ApplyAgentResult["filled"] {
  return [...run.reviewFilled.values()].filter((entry) =>
    isSafeReviewEntry(run, entry),
  );
}

export function reconcileReview(
  run: ApplyRun,
  next: ApplyFormObservation,
  options?: { forNewSend?: boolean },
) {
  reconcileAttachments(run, next, options);
  reconcileReviewFormBucket({
    bucket: run.primaryBucket,
    next,
    sendingForm: run.sendingForm,
    fieldKeyFor: (...args) => fieldKeyFor(run, ...args),
    reviewLabel: (...args) => reviewLabel(run, ...args),
    missingChoiceQuestion: (...args) => missingChoiceQuestion(run, ...args),
    isPrivateReviewValue: (...args) => isPrivateReviewValue(run, ...args),
    safePageUrl,
    nowIso: () => run.now().toISOString(),
  });
}
