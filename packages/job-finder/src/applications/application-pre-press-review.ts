import { filterInvalidatedReviewAttachments } from "../applying/verified-upload-receipts";
import type { ApplyPrePressSnapshot } from "@nestor/browser-agent";
import { intendedAccountEmail, type JobDetail } from "@nestor/contracts";
import {
  buildApplyReviewCard,
  mergeApplyReviewCards,
  scopeReviewCardToSameOrigin,
} from "../applying/agent-application-preparation";
import type { ApplicationStepResult } from "./application-step-runner";
import type { readApplicationAdmission } from "./application-admission";
import type { readApplicationRunAttachments } from "./application-run-attachments";
import type { createFormProgress } from "./application-attempt-state";

export function createPrePressReview(state: {
  job: JobDetail;
  profile: NonNullable<ReturnType<typeof readApplicationAdmission>>["profile"];
  retainedReview: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunAttachments>>
  >["retainedReview"];
  formProgress: ReturnType<typeof createFormProgress>;
}) {
  const { job, profile, retainedReview } = state;

  const reviewForPress = (
    prePress: ApplyPrePressSnapshot,
    preparedAt: string,
  ) => {
    const recorded = buildApplyReviewCard({
      result: {
        ...prePress.review,
        filled: [],
        attachments: [],
        pauses: [],
        finalUrl: prePress.observation.pageUrl,
      },
      siteLabel: job.company,
      intendedEmail: intendedAccountEmail(profile),
      preparedAt,
    });
    const scopedRetained = retainedReview
      ? scopeReviewCardToSameOrigin(retainedReview, recorded)
      : null;
    const currentPageBase =
      prePress.observation.pageUrl.split(/[?#]/u)[0] ?? "";
    const currentStepLabel =
      prePress.observation.step.label ??
      (prePress.observation.step.index !== null &&
      prePress.observation.step.total !== null
        ? `Step ${prePress.observation.step.index} of ${prePress.observation.step.total}`
        : "");
    const currentScreenKeys = new Set<string>([
      `${currentPageBase}|${currentStepLabel}`,
    ]);
    for (const key of recorded.observedFieldKeys ?? []) {
      const parts = key.split("|");
      if (parts.length >= 4 && parts[0]) {
        currentScreenKeys.add(
          `${parts[0].split(/[?#]/u)[0] ?? ""}|${parts[1] ?? ""}`,
        );
      }
    }
    // On a keptPage continuation, the send snapshot's reviewAttachments are
    // already scoped to the sending form on the current screen. Keep retained
    // attachments only from earlier steps/routes so an explicit [] on the
    // current screen is never refilled from retainedReview.
    const retainedForSend = scopedRetained
      ? {
          ...scopedRetained,
          attachments: scopedRetained.attachments.filter((entry) => {
            const parts = entry.fieldKey?.split("|");
            if (parts && parts.length >= 4 && parts[0]) {
              const entryScreen = `${parts[0].split(/[?#]/u)[0] ?? ""}|${parts[1] ?? ""}`;
              return !currentScreenKeys.has(entryScreen);
            }
            const retainedPageBase =
              scopedRetained.pageUrl?.split(/[?#]/u)[0] ?? "";
            return retainedPageBase !== currentPageBase;
          }),
        }
      : null;
    // Filter earlier-attempt `retainedForSend` against prior invalidations
    // before merging, NEVER stripping `recorded.attachments` (which already
    // holds the exact attachments captured on the form BEFORE the press —
    // including pre-click attachments recovered after an out-of-band click
    // cleared the file input in place).
    const filteredRetainedForSend = retainedForSend
      ? (filterInvalidatedReviewAttachments(
          retainedForSend,
          state.formProgress.attemptProgress?.invalidatedUploadReceipts,
          prePress.observation.pageUrl,
        ) ?? retainedForSend)
      : null;
    return filteredRetainedForSend
      ? (mergeApplyReviewCards(filteredRetainedForSend, recorded) ?? recorded)
      : recorded;
  };
  return { reviewForPress };
}
