import type { ApplyPrePressSnapshot } from "@nestor/browser-agent";
import type {
  ApplicationAttemptProgress,
  ApplicationReviewCard,
} from "@nestor/contracts";
import { sendPressFacts } from "../send-evidence/send-attempt-facts";
import type { readApplicationAdmission } from "../admission/application-admission";
import type { createFormProgressWriter } from "./application-form-progress";
import type { createPrePressReview } from "../preparation/application-pre-press-review";
import type { createFormProgress } from "../attempts/application-attempt-state";

type CreatePressSnapshotWriterInput = {
  sendSnapshots: Map<
    string,
    NonNullable<ApplicationAttemptProgress["sends"]>[number]
  >;
  reviewForPress: NonNullable<
    ReturnType<typeof createPrePressReview>
  >["reviewForPress"];
  eligibilityConflictPolicy: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["eligibilityConflictPolicy"];
  conflictConfirmed: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["conflictConfirmed"];
  saveProgress: NonNullable<
    ReturnType<typeof createFormProgressWriter>
  >["saveProgress"];
  formProgress: ReturnType<typeof createFormProgress>;
  persistReviewUploadReceipts: NonNullable<
    ReturnType<typeof createFormProgressWriter>
  >["persistReviewUploadReceipts"];
};

export function createPressSnapshotWriter(
  state: CreatePressSnapshotWriterInput,
) {
  const {
    sendSnapshots,
    reviewForPress,
    eligibilityConflictPolicy,
    conflictConfirmed,
    saveProgress,
    persistReviewUploadReceipts,
  } = state;

  const recordPrePressSnapshot = (
    sendCallId: string,
    prePress: ApplyPrePressSnapshot | undefined,
    preparedAt: string,
    review?: ApplicationReviewCard,
  ) => {
    if (!prePress || sendSnapshots.has(sendCallId)) return;
    const filteredRecorded = review ?? reviewForPress(prePress, preparedAt);
    sendSnapshots.set(sendCallId, {
      sendCallId,
      ...(eligibilityConflictPolicy === "always_apply"
        ? {
            eligibilityInstruction: conflictConfirmed
              ? ("confirmed_for_job" as const)
              : ("always_apply" as const),
          }
        : {}),
      observation: prePress.observation,
      review: filteredRecorded,
    });
    const recordedUploads = filteredRecorded.attachments.map(
      ({ field, fileName, documentId }) => ({
        field,
        fileName,
        ...(documentId ? { documentId } : {}),
      }),
    );
    saveProgress(
      state.formProgress.attemptProgress
        ? state.formProgress.attemptProgress.uploadedFiles.length === 0 &&
          recordedUploads.length > 0
          ? {
              ...state.formProgress.attemptProgress,
              uploadedFiles: recordedUploads,
            }
          : state.formProgress.attemptProgress
        : {
            pageUrl: prePress.observation.pageUrl,
            step: prePress.observation.step,
            filledFields: prePress.observation.answeredFields,
            uploadedFiles: recordedUploads,
          },
    );
    persistReviewUploadReceipts(filteredRecorded);
  };
  // Each send call's snapshot says whether a press was issued and what the
  // ledger recorded, so a refusal before any press never reads as a send.
  const recordSendPress = (
    sendCallId: string,
    result: Parameters<typeof sendPressFacts>[0],
  ) => {
    const snapshot = sendSnapshots.get(sendCallId);
    const press = sendPressFacts(result);
    if (!snapshot || !press) return;
    sendSnapshots.set(sendCallId, { ...snapshot, press });
    if (state.formProgress.attemptProgress)
      saveProgress(state.formProgress.attemptProgress);
  };
  return { recordPrePressSnapshot, recordSendPress };
}
