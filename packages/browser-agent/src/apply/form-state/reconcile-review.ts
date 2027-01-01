import { safePageUrl } from "../send-page-evidence";
import { reconcileReviewFormBucket } from "../auxiliary-tab-handoff";
import type { ApplyFormObservation } from "../types";
import type { ApplyRun } from "../run/apply-run";
import { isPrivateReviewValue } from "./review-answers";
import { reviewLabel, missingChoiceQuestion, fieldKeyFor } from "./field-keys";
import { reconcileAttachments } from "../attachments/run-attachments";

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
