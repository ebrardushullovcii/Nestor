import { isPrivateReviewValue } from "../sends/send-outcome-state";
import type { ApplyAgentResult } from "../types";
import type { ApplyRun } from "../run/apply-run";
import { safePageUrl } from "../sends/send-evidence";
import { reviewLabel, missingChoiceQuestion, fieldKeyFor } from "./field-keys";
import { reconcileAttachments } from "../attachments/run-attachments";
import { reconcileReviewFormBucket } from "../tabs/read-review-form";
import type { ApplyFormObservation } from "../../page/page-types";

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
    reviewLabel,
    missingChoiceQuestion,
    isPrivateReviewValue: (...args) => isPrivateReviewValue(run, ...args),
    safePageUrl,
    nowIso: () => run.now().toISOString(),
  });
}
