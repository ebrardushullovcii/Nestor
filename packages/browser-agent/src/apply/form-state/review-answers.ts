import {
  wasObservedInPrivateMailbox,
  redactVerificationText,
} from "@nestor/core/run-trace";
import {
  isApplicantIdentityFieldLabel,
  isCanonicalProfileIdentityValue,
} from "../send-outcome-state";
import type { ApplyAgentResult } from "../types";
import type { ApplyRun } from "../run/apply-run";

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
