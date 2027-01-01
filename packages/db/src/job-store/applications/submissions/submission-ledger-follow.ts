import {
  SubmissionOutcomeRecordSchema,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { isOwnApplicationAttemptLineage } from "../../sends/records/application-send-review";
import { invalidateEmployerFits } from "../../fit/employer-fits";
import type { ApplicationContext } from "../preparation/application-context";
export function submissionLedgerFollow(
  context: Pick<
    ApplicationContext,
    | "store"
    | "sql"
    | "finalizeConfirmedSubmission"
    | "deliveryChanged"
    | "getApplication"
  >,
) {
  const {
    store,
    sql,
    finalizeConfirmedSubmission,
    deliveryChanged,
    getApplication,
  } = context;
  return {
    /**
     * The send ledger recorded a send for this application (from this attempt
     * or an earlier attempt) as submitted or uncertain, but the run stopped
     * before its row said so (a crash/restart mid-send, a result it could not
     * save, or an error after the send). The row follows the ledger: Applied
     * or Uncertain, never re-queued or Failed with Apply again on offer.
     */
    followSendLedger(
      id: number,
      attempt: number,
      receipt: SubmissionOutcomeRecord,
    ): boolean {
      receipt = SubmissionOutcomeRecordSchema.parse(receipt);
      if (!["submitted", "outcome_uncertain"].includes(receipt.outcome))
        return false;
      return store.transaction(() => {
        const current = getApplication(id);
        if (
          !current ||
          current.attempt !== attempt ||
          current.submittedAt !== null ||
          ["submitted", "uncertain"].includes(current.state)
        )
          return false;
        if (!isOwnApplicationAttemptLineage(current, receipt))
          throw new Error(
            "The submission receipt belongs to another application attempt.",
          );
        const submitted = receipt.outcome === "submitted";
        const submittedAtMs = submitted
          ? Date.parse(receipt.verifiedAt ?? receipt.attemptedAt)
          : null;
        sql(`UPDATE applications SET state = ?, disposition = NULL, posting_closed = 0,
          submitted_at = ?, updated_at = ?,
          submission_outcome_id = ?, submission_outcome_json = ?, error = NULL WHERE id = ?`).run(
          submitted ? "submitted" : "uncertain",
          submittedAtMs,
          Date.now(),
          receipt.id,
          JSON.stringify(receipt),
          id,
        );
        if (submitted) {
          finalizeConfirmedSubmission(
            current.jobId,
            id,
            attempt,
            receipt,
            submittedAtMs ?? Date.now(),
          );
        }
        invalidateEmployerFits(store, current.company, id);
        deliveryChanged(current.jobId);
        return true;
      });
    },
  };
}
