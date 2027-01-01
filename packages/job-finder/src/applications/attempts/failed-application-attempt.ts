import type { SubmissionOutcomeRecord } from "@nestor/contracts";
import { getAiProviderAccessFailure } from "@nestor/ai-providers";
import { applicationIdentity } from "../application-identity";
import { isWaitingSendOutcome } from "../receipts/uncertain-send-settlement";
import type { ApplicationRow } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";
import { recordedSend } from "../send-records/application-send-recovery";
import type {
  createApplicationWorkers,
  createLifecycleState,
} from "../queue/application-workers";

type CreateFailedApplicationAttemptInput = {
  deps: ApplicationServiceDeps;
  onError: (error: unknown) => void;
  applications: ApplicationStore;
  closePage: (id: number, attempt: number) => Promise<void>;
  waiting: Map<number, number>;
  activeRunState: ReturnType<typeof createApplicationWorkers>["activeRunState"];
  planLateReceiptCheck: (row: ApplicationRow) => void;
  parkRejectedRequest: (row: ApplicationRow) => void;
  requeueAfterNetworkLoss: (
    row: ApplicationRow,
    signal: AbortSignal,
  ) => Promise<boolean>;
  lifecycleState: ReturnType<typeof createLifecycleState>;
};

export function createFailedApplicationAttempt({
  deps,
  onError,
  applications,
  closePage,
  waiting,
  activeRunState,
  planLateReceiptCheck,
  parkRejectedRequest,
  requeueAfterNetworkLoss,
  lifecycleState,
}: CreateFailedApplicationAttemptInput) {
  /** Settles an attempt whose run failed: the send ledger first, then failed. */
  async function settleFailedRun(
    row: ApplicationRow,
    error: unknown,
    requestRejected: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    // The run failed after the ledger recorded its send: the row says
    // what the ledger says, never Failed with Apply again on offer.
    const sent = await recordedSend(deps.authorityRepository, row).catch(
      (ledgerError: unknown) => (onError(ledgerError), null),
    );
    if (sent) {
      const followed = applications.followSendLedger(row.id, row.attempt, sent);
      const currentState = applications.getApplication(row.id)?.state;
      if (
        followed ||
        currentState === "submitted" ||
        currentState === "uncertain"
      ) {
        if (sent.outcome === "submitted")
          await closePage(row.id, row.attempt).catch(onError);
        else {
          waiting.delete(row.id);
          const nonWaitingUncertain =
            sent.outcome === "outcome_uncertain" && !isWaitingSendOutcome(sent);
          function scheduleInterruptedSendCheck(sent: SubmissionOutcomeRecord) {
            // An exception interrupted this attempt after Send. Recover as for
            // a crash, even if the machine stayed online. A completed model
            // decision, an old ledger row alone or a Stop cannot trigger it.
            if (
              !lifecycleState.stopped &&
              !signal.aborted &&
              activeRunState.get(row.id)?.hasUnconfirmedSend() &&
              nonWaitingUncertain &&
              sent.resultId ===
                applicationIdentity(row.id, row.attempt).resultId
            ) {
              applications.scheduleReceiptCheck(row.id, row.attempt);
            }
            if (
              !lifecycleState.stopped &&
              !signal.aborted &&
              nonWaitingUncertain &&
              sent.resultId ===
                applicationIdentity(row.id, row.attempt).resultId
            )
              planLateReceiptCheck(row);
          }
          scheduleInterruptedSendCheck(sent);
          if (nonWaitingUncertain)
            await closePage(row.id, row.attempt).catch(onError);
        }
        return;
      }
    }
    if (applications.getApplication(row.id)?.state === "submitting") {
      applications.submissionUnknown(row.id, row.attempt);
      waiting.delete(row.id);
      if (!lifecycleState.stopped && !signal.aborted) {
        applications.scheduleReceiptCheck(row.id, row.attempt);
      }
      return;
    } else if (requestRejected) {
      parkRejectedRequest(row);
      return;
    } else
      applications.finishPreparation({
        id: row.id,
        attempt: row.attempt,
        state: "failed",
        error:
          getAiProviderAccessFailure(error)?.message ??
          (error instanceof Error
            ? error.message
            : "The application could not finish."),
      });
    await closePage(row.id, row.attempt).catch(onError);
    await requeueAfterNetworkLoss(row, signal);
  }

  /** The last settle when the ledger path itself threw: nothing stays working. */
  function settleWithoutLedger(row: ApplicationRow, error: unknown): void {
    try {
      const latest = applications.getApplication(row.id);
      if (latest?.attempt !== row.attempt) return;
      if (latest.state === "submitting")
        applications.submissionUnknown(row.id, row.attempt);
      else if (latest.state === "running")
        applications.finishPreparation({
          id: row.id,
          attempt: row.attempt,
          state: "failed",
          error:
            error instanceof Error
              ? error.message
              : "The application could not finish.",
        });
    } catch (fallbackError) {
      onError(fallbackError);
    }
  }
  return { settleFailedRun, settleWithoutLedger };
}
