import { compactAfterPressObservations } from "@nestor/browser-agent";
import type {
  ApplicationRow,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";

export function readReceiptCheckObservations(state: {
  applications: ApplicationStore;
  row: ApplicationRow;
  earlierSend: SubmissionOutcomeRecord[];
  addAllowedOrigin: (rawUrl: string | null | undefined) => void;
}) {
  const { applications, row, earlierSend, addAllowedOrigin } = state;

  const currentProgress = applications.getAttemptProgress(row.id, row.attempt);
  const allAttemptProgress = [
    ...applications.earlierAttemptProgress(row.id, row.attempt),
    ...(currentProgress ? [currentProgress] : []),
  ];
  const snapshotFor = (send: SubmissionOutcomeRecord) =>
    allAttemptProgress
      .findLast(({ sends }) =>
        sends?.some(({ sendCallId }) => sendCallId === send.idempotencyKey),
      )
      ?.sends?.find(({ sendCallId }) => sendCallId === send.idempotencyKey);
  const uncertainSendObservations = earlierSend.flatMap((send) => {
    const snapshot = snapshotFor(send);
    if (!snapshot) return [];
    addAllowedOrigin(snapshot.observation.pageUrl);
    const { review: snapshotReview, afterPress, ...rest } = snapshot;
    return [
      {
        ...rest,
        ...(afterPress
          ? { afterPress: compactAfterPressObservations(afterPress) }
          : {}),
        filledValues: snapshotReview.answers.map(({ question, answer }) => ({
          field: question,
          value: answer,
        })),
      },
    ];
  });
  return { uncertainSendObservations, snapshotFor };
}
