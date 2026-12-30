import { applicationIdentity } from "./application-identity";
import {
  isWaitingSendOutcome,
  partitionEffectiveApplicationSends,
} from "./uncertain-send-settlement";
import type {
  ApplicationRow,
  CheckUncertainSendResult,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { currentSendOutcomes } from "../applying/current-send-outcomes";
import type { ApplicationServiceDeps } from "./application-service-deps";
import { waitFor } from "./application-step-runner";

export function* readReceiptCheckHistory(state: {
  applications: ApplicationStore;
  id: number;
  deps: ApplicationServiceDeps;
}): Generator<
  unknown,
  | { completed: CheckUncertainSendResult }
  | {
      completed?: never;
      row: ApplicationRow;
      identity: ReturnType<typeof applicationIdentity>;
      previousReceipt: SubmissionOutcomeRecord | null;
      readSendHistory: () => ReturnType<typeof currentSendOutcomes>;
      before: ReturnType<typeof partitionEffectiveApplicationSends>;
      earlierSend: SubmissionOutcomeRecord[];
    },
  unknown
> {
  const { applications, id, deps } = state;

  const row = applications.getApplication(id);
  if (!row || row.state === "submitted" || row.submittedAt !== null) {
    return {
      completed: {
        checked: false,
        state: row?.state ?? null,
        outcome: row
          ? (applications.getSubmissionReceipt(id)?.outcome ?? null)
          : null,
        summary: null,
      },
    };
  }
  const identity = applicationIdentity(row.id, row.attempt);
  const previousReceipt = applications.getSubmissionReceipt(row.id);
  const readSendHistory = async () =>
    currentSendOutcomes(
      deps.authorityRepository,
      await deps.authorityRepository.listSubmissionOutcomeRecords({
        jobId: String(row.jobId),
      }),
    );
  const before = partitionEffectiveApplicationSends(
    yield* waitFor(readSendHistory()),
    identity.applicationRecordId,
  );
  const earlierSend = [...before.unsettledNonWaiting];
  if (
    previousReceipt?.outcome === "outcome_uncertain" &&
    !isWaitingSendOutcome(previousReceipt) &&
    !before.all.some(
      (send) => send.idempotencyKey === previousReceipt.idempotencyKey,
    )
  ) {
    earlierSend.unshift(previousReceipt);
  }
  if (
    earlierSend.length === 0 &&
    (row.state !== "uncertain" || previousReceipt || before.all.length)
  ) {
    return {
      completed: {
        checked: false,
        state: row.state,
        outcome: previousReceipt?.outcome ?? null,
        summary: null,
      },
    };
  }
  return {
    row,
    identity,
    previousReceipt,
    readSendHistory,
    before,
    earlierSend,
  };
}
