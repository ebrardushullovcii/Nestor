import { filterInvalidatedReviewAttachments } from "../../applying/documents/verified-upload-receipts";
import type {
  ApplicationAttemptProgress,
  ApplicationReviewCard,
} from "@nestor/contracts";
import type { createApplyFormPreparer } from "../../applying/preparation/agent-application-preparation";
import {
  mergeApplyReviewCards,
  scopeReviewCardToSameOrigin,
} from "../../applying/preparation/agent-application-preparation";
import { filterClearedReviewAnswers } from "./cleared-review-answers";
import { accessKind } from "../run/application-access-kind";
import type {
  createSendState,
  createFormProgress,
} from "../attempts/application-attempt-state";

type CreateApplicationPreparedReviewHandlerInput = {
  captureMailboxProvenance: () => void;
  formProgress: ReturnType<typeof createFormProgress>;
  retainedReview: ApplicationReviewCard | null;
  earlierReview: ApplicationReviewCard | null;
  keptPage: boolean;
  sendState: ReturnType<typeof createSendState>;
  sendSnapshots: Map<
    string,
    NonNullable<ApplicationAttemptProgress["sends"]>[number]
  >;
  persistReviewUploadReceipts: (card: ApplicationReviewCard | null) => void;
  handoffReview: (
    card: ApplicationReviewCard | null,
  ) => ApplicationReviewCard | null;
};

export function createApplicationPreparedReviewHandler(
  state: CreateApplicationPreparedReviewHandlerInput,
): NonNullable<Parameters<typeof createApplyFormPreparer>[0]["onPrepared"]> {
  const {
    captureMailboxProvenance,
    retainedReview,
    earlierReview,
    keptPage,
    sendSnapshots,
    persistReviewUploadReceipts,
    handoffReview,
  } = state;

  return (outcome) => {
    captureMailboxProvenance();
    state.formProgress.agent = outcome.result;
    state.formProgress.currentReview = outcome.reviewCard;
    const earlierBase = retainedReview ?? earlierReview;
    const filteredEarlierBase = earlierBase
      ? filterClearedReviewAnswers(
          earlierBase,
          outcome.result.postSendClearedFieldKeys,
          outcome.result.postSendClearedLabels,
        )
      : earlierBase;
    const filteredRetainedReview = retainedReview
      ? filterClearedReviewAnswers(
          retainedReview,
          outcome.result.postSendClearedFieldKeys,
          outcome.result.postSendClearedLabels,
        )
      : null;
    const ownBrowserPause = outcome.result.pauses.some(
      (pause) => pause.blocker?.code === "browser_blocked",
    );
    const scopedEarlierBase = ownBrowserPause
      ? scopeReviewCardToSameOrigin(filteredEarlierBase, outcome.reviewCard)
      : filteredEarlierBase;
    const mergedPreparedReview =
      outcome.result.readyToSend ||
      ["submitted", "uncertain"].includes(outcome.result.outcome)
        ? filteredRetainedReview && outcome.reviewCard
          ? mergeApplyReviewCards(
              scopeReviewCardToSameOrigin(
                filteredRetainedReview,
                outcome.reviewCard,
              ),
              outcome.reviewCard,
            )
          : outcome.reviewCard
        : mergeApplyReviewCards(scopedEarlierBase, outcome.reviewCard, {
            freshPreparation:
              !keptPage ||
              ["submitted", "failed", "uncertain", "ready_to_send"].includes(
                outcome.result.outcome,
              ),
          });
    const preparedFromConfirmedSend =
      outcome.result.outcome === "submitted" &&
      Boolean(
        state.sendState.sentDuringPreparation &&
        sendSnapshots.has(state.sendState.sentDuringPreparation.idempotencyKey),
      );
    state.formProgress.review = preparedFromConfirmedSend
      ? mergedPreparedReview
      : filterInvalidatedReviewAttachments(
          mergedPreparedReview,
          state.formProgress.attemptProgress?.invalidatedUploadReceipts,
          state.formProgress.attemptProgress?.pageUrl,
        );
    const card = state.formProgress.review ?? outcome.reviewCard;
    persistReviewUploadReceipts(
      outcome.result.pauses.some((pause) => accessKind(pause.blocker))
        ? handoffReview(card)
        : card,
    );
  };
}
