import { partitionEffectiveApplicationSends } from "./uncertain-send-settlement";
import type {
  CheckUncertainSendResult,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import type { currentSendOutcomes } from "../applying/current-send-outcomes";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { readReceiptCheckHistory } from "./receipt-check-history";
import type { bindReceiptCheckPage } from "./receipt-check-page";
import type { runReceiptCheckBrowserFlow } from "./receipt-check-browser-retry";

type FinishReceiptCheckInvestigationInput = {
  signal: AbortSignal;
  checkedSummary: null;
  result: NonNullable<
    ApplicationStepResult<ReturnType<typeof runReceiptCheckBrowserFlow>>
  >["result"];
  readSendHistory: () => ReturnType<typeof currentSendOutcomes>;
  identity: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckHistory>>,
    { completed: unknown }
  >["identity"];
  superseded: () => CheckUncertainSendResult | null;
  checkedReceipt: SubmissionOutcomeRecord | null;
  jobs: JobStore;
  applications: ApplicationStore;
  id: number;
  row: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckHistory>>,
    { completed: unknown }
  >["row"];
  usedRetainedPage: NonNullable<
    ApplicationStepResult<ReturnType<typeof bindReceiptCheckPage>>
  >["usedRetainedPage"];
  retainedAttempt: NonNullable<
    ApplicationStepResult<ReturnType<typeof bindReceiptCheckPage>>
  >["retainedAttempt"];
  closePage: (id: number, attempt: number) => Promise<void>;
  onError: (error: unknown) => void;
};

export function* finishReceiptCheckInvestigation(
  state: FinishReceiptCheckInvestigationInput,
) {
  const {
    signal,
    checkedSummary,
    result,
    readSendHistory,
    identity,
    superseded,
    checkedReceipt,
    jobs,
    applications,
    id,
    row,
    usedRetainedPage,
    retainedAttempt,
    closePage,
    onError,
  } = state;

  signal.throwIfAborted();
  const recordedSummary = checkedSummary as string | null;
  function readVerificationSummary() {
    return (
      recordedSummary?.trim() ||
      result.detail?.trim() ||
      result.summary?.trim() ||
      null
    );
  }
  const summary = readVerificationSummary();
  const effectiveAfterCheck = partitionEffectiveApplicationSends(
    yield* waitFor(readSendHistory()),
    identity.applicationRecordId,
  );
  signal.throwIfAborted();
  const newer = superseded();
  if (newer) return newer;
  const checked = checkedReceipt;
  function readVerificationReceipt() {
    return (
      effectiveAfterCheck.submitted[0] ??
      effectiveAfterCheck.unsettledNonWaiting[0] ??
      effectiveAfterCheck.all.find(
        (send) => send.idempotencyKey === checked?.idempotencyKey,
      ) ??
      checked
    );
  }
  const receiptToRecord = readVerificationReceipt();
  // A check with no recorded decision may still report the remaining
  // uncertainty, but leaves the existing handoff and receipt untouched.
  if (receiptToRecord && (checked || receiptToRecord.outcome === "submitted")) {
    jobs.transaction(() => {
      const latest = applications.getApplication(id);
      if (
        !latest ||
        latest.attempt !== row.attempt ||
        latest.state === "submitted" ||
        latest.submittedAt !== null
      )
        return;
      if (applications.recordStoppedCheck(id, latest.attempt, receiptToRecord))
        return;
      if (
        applications.beginSubmission(id, latest.attempt, {
          newSendDecision: true,
          settleUnsettled: true,
        })
      ) {
        applications.recordSubmission(
          id,
          latest.attempt,
          receiptToRecord,
          summary,
        );
      }
    });
  }
  const finalRow = applications.getApplication(id);
  const settled =
    receiptToRecord?.outcome === "submitted" ||
    receiptToRecord?.outcome === "not_submitted";
  if (settled && usedRetainedPage && retainedAttempt !== null) {
    yield* waitFor(closePage(id, retainedAttempt).catch(onError));
  }
  return {
    // A browser failure before the model recorded an outcome is an
    // interrupted investigation. It says nothing about delivery.
    checked: !!checked || settled || result.state !== "failed",
    state: finalRow?.state ?? null,
    outcome:
      receiptToRecord?.outcome ??
      (finalRow
        ? (applications.getSubmissionReceipt(id)?.outcome ?? null)
        : null),
    summary,
  };
}
