import { applicationIdentity } from "./application-identity";
import { selectReviewWithSendSnapshot } from "../applying/verified-upload-receipts";
import {
  normalizeFormQuestionPrompt,
  type ApplicationAttemptProgress,
  type ApplicationReviewCard,
  type ApplicationRow,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { scopeReviewCardToSameOrigin } from "../applying/agent-application-preparation";
import { filterClearedReviewAnswers } from "./cleared-review-answers";
import type { ApplicationStepResult } from "./application-step-runner";
import type { verifyApplicationPreparedResume } from "./prepared-resume-verification";
import type {
  createSendState,
  createFormProgress,
  createConfirmedProgress,
} from "./application-attempt-state";

type ResolveApplicationSendReviewInput = {
  sendState: ReturnType<typeof createSendState>;
  earlierSend: SubmissionOutcomeRecord[];
  identity: ReturnType<typeof applicationIdentity>;
  sendSnapshots: Map<
    string,
    NonNullable<ApplicationAttemptProgress["sends"]>[number]
  >;
  snapshotFor: (
    send: SubmissionOutcomeRecord,
  ) => NonNullable<ApplicationAttemptProgress["sends"]>[number] | undefined;
  formProgress: ReturnType<typeof createFormProgress>;
  previous: NonNullable<
    ApplicationStepResult<ReturnType<typeof verifyApplicationPreparedResume>>
  >["previous"];
  row: ApplicationRow;
  confirmedProgress: ReturnType<typeof createConfirmedProgress>;
};

export function resolveApplicationSendReview(
  state: ResolveApplicationSendReviewInput,
) {
  const { earlierSend, identity, sendSnapshots, snapshotFor, previous, row } =
    state;

  const recordedSend = state.sendState.sentDuringPreparation;
  const reviewSend = recordedSend ?? earlierSend[0];
  function findRecordedSendSnapshot() {
    return reviewSend
      ? reviewSend.resultId === identity.resultId
        ? (sendSnapshots.get(reviewSend.idempotencyKey) ??
          snapshotFor(reviewSend))
        : snapshotFor(reviewSend)
      : undefined;
  }
  const snapshot = findRecordedSendSnapshot();
  const prepared = state.formProgress.agent;
  const isOwnBrowserHandoff = Boolean(
    prepared?.pauses.some((pause) => pause.blocker?.code === "browser_blocked"),
  );
  const filterClearedSnapshotAnswers = (
    card: ApplicationReviewCard,
  ): ApplicationReviewCard =>
    filterClearedReviewAnswers(
      card,
      prepared?.postSendClearedFieldKeys,
      prepared?.postSendClearedLabels,
    );
  let reviewResolvedFromSendSnapshot = false;
  function applyRecordedSendReview() {
    if (reviewSend) {
      if (reviewSend.outcome === "submitted") {
        if (snapshot) {
          state.formProgress.review = selectReviewWithSendSnapshot(
            snapshot.review,
            state.formProgress.review,
          );
          reviewResolvedFromSendSnapshot = true;
        } else if (
          earlierSend.some(
            (send) => send.idempotencyKey === reviewSend.idempotencyKey,
          )
        )
          state.formProgress.review =
            previous &&
            applicationIdentity(row.id, previous.attempt).resultId ===
              reviewSend.resultId
              ? previous.reviewCard
              : null;
        if (
          !state.formProgress.review &&
          state.confirmedProgress.confirmedReviewCard
        ) {
          state.formProgress.review =
            state.confirmedProgress.confirmedReviewCard;
        }
      } else if (isOwnBrowserHandoff) {
        if (snapshot) {
          const scopedSnapshotReview =
            scopeReviewCardToSameOrigin(
              snapshot.review,
              state.formProgress.review,
            ) ?? snapshot.review;
          state.formProgress.review = supplementReviewFromSnapshot(
            scopedSnapshotReview,
            state.formProgress.review,
            filterClearedSnapshotAnswers,
          );
        } else if (
          !state.formProgress.review &&
          earlierSend.some(
            (send) => send.idempotencyKey === reviewSend.idempotencyKey,
          )
        ) {
          function readPriorOwnBrowserReview(
            reviewSend: SubmissionOutcomeRecord,
          ) {
            return previous &&
              applicationIdentity(row.id, previous.attempt).resultId ===
                reviewSend.resultId &&
              previous.reviewCard
              ? filterClearedSnapshotAnswers(previous.reviewCard)
              : null;
          }
          state.formProgress.review = readPriorOwnBrowserReview(reviewSend);
        }
      } else if (reviewSend.outcome === "outcome_uncertain") {
        if (snapshot) {
          state.formProgress.review = selectReviewWithSendSnapshot(
            snapshot.review,
            state.formProgress.review,
          );
          reviewResolvedFromSendSnapshot = true;
        } else if (
          earlierSend.some(
            (send) => send.idempotencyKey === reviewSend.idempotencyKey,
          ) ||
          reviewSend.resultId !== identity.resultId
        )
          state.formProgress.review =
            previous &&
            applicationIdentity(row.id, previous.attempt).resultId ===
              reviewSend.resultId
              ? previous.reviewCard
              : null;
      }
    }
  }
  applyRecordedSendReview();
  return {
    recordedSend,
    reviewSend,
    snapshot,
    prepared,
    isOwnBrowserHandoff,
    reviewResolvedFromSendSnapshot,
  };
}

function supplementReviewFromSnapshot(
  base: ApplicationReviewCard,
  current: ApplicationReviewCard | null,
  filterClearedSnapshotAnswers: (
    card: ApplicationReviewCard,
  ) => ApplicationReviewCard,
): ApplicationReviewCard {
  const filteredBase = filterClearedSnapshotAnswers(base);
  if (!current) return filteredBase;
  const currentFieldKeys = new Set(
    current.answers
      .map((entry) => entry.fieldKey)
      .filter((key): key is string => Boolean(key)),
  );
  const currentKeylessQuestions = new Set(
    current.answers
      .filter((entry) => !entry.fieldKey)
      .map((entry) => normalizeFormQuestionPrompt(entry.question)),
  );
  const currentAllQuestions = new Set(
    current.answers.map((entry) => normalizeFormQuestionPrompt(entry.question)),
  );
  const missingAnswers = filteredBase.answers.filter((entry) => {
    const normalizedQuestion = normalizeFormQuestionPrompt(entry.question);
    if (entry.fieldKey) {
      if (currentFieldKeys.has(entry.fieldKey)) return false;
      return !currentKeylessQuestions.has(normalizedQuestion);
    }
    return !currentAllQuestions.has(normalizedQuestion);
  });
  const currentAttachmentKeys = new Set(
    current.attachments.map(
      (entry) => entry.fieldKey ?? normalizeFormQuestionPrompt(entry.field),
    ),
  );
  const missingAttachments = filteredBase.attachments.filter((entry) => {
    const key = entry.fieldKey ?? normalizeFormQuestionPrompt(entry.field);
    return !currentAttachmentKeys.has(key);
  });
  if (!missingAnswers.length && !missingAttachments.length) return current;
  return {
    ...current,
    answers: [...missingAnswers, ...current.answers],
    attachments: [...missingAttachments, ...current.attachments],
  };
}
