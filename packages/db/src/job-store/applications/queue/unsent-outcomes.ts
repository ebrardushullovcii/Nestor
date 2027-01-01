import {
  SubmissionOutcomeRecordSchema,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { isOwnApplicationAttemptLineage } from "../../sends/records/application-send-review";
import type { ApplicationContext } from "../preparation/application-context";
export function unsentOutcomes(
  context: Pick<
    ApplicationContext,
    "store" | "sql" | "changed" | "getApplication"
  >,
) {
  const { store, sql, changed, getApplication } = context;
  return {
    /**
     * A send the ledger recorded as not sent, kept on the still-running row
     * before the model's own finish (a skip, a closed posting) settles it.
     * Nothing else about the row changes.
     */
    retainNotSubmittedSend(
      id: number,
      attempt: number,
      receipt: SubmissionOutcomeRecord,
    ): boolean {
      receipt = SubmissionOutcomeRecordSchema.parse(receipt);
      if (receipt.outcome !== "not_submitted") return false;
      return store.transaction(() => {
        const current = getApplication(id);
        if (
          !current ||
          current.attempt !== attempt ||
          current.state !== "running"
        )
          return false;
        if (!isOwnApplicationAttemptLineage(current, receipt))
          throw new Error(
            "The send receipt belongs to another application attempt.",
          );
        sql(
          "UPDATE applications SET submission_outcome_id = ?, submission_outcome_json = ?, updated_at = ? WHERE id = ? AND attempt = ?",
        ).run(receipt.id, JSON.stringify(receipt), Date.now(), id, attempt);
        changed([current.jobId]);
        return true;
      });
    },
  };
}
