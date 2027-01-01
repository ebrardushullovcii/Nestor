import {
  SubmissionOutcomeRecordSchema,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { isOwnApplicationAttemptLineage } from "../../sends/records/application-send-review";
import { invalidateEmployerFits } from "../../fit/employer-fits";
import type { ApplicationContext } from "../preparation/application-context";
import { FAILED_APPLICATION_FALLBACK_ERROR } from "../queue/application-work-outcomes";
export function submissionStart(
  context: Pick<
    ApplicationContext,
    "store" | "sql" | "changed" | "deliveryChanged" | "getApplication"
  >,
) {
  const { store, sql, changed, deliveryChanged, getApplication } = context;
  return {
    /**
     * A consumed send that is not settled yet stays on its live row: one
     * waiting on its email step, or one the model followed with a step it
     * handed to the person on the open page. Never failed.
     */
    recordUnsettledSend(
      id: number,
      attempt: number,
      receipt: SubmissionOutcomeRecord,
    ): boolean {
      receipt = SubmissionOutcomeRecordSchema.parse(receipt);
      return store.transaction(() => {
        const current = getApplication(id);
        if (
          !current ||
          current.attempt !== attempt ||
          current.state !== "running"
        )
          return false;
        if (
          receipt.applicationRecordId !== `application_${id}` ||
          receipt.jobId !== String(current.jobId)
        )
          throw new Error("The send receipt belongs to another application.");
        sql(
          `UPDATE applications SET submission_outcome_id=?, submission_outcome_json=?, error=?, updated_at=? WHERE id=? AND attempt=?`,
        ).run(
          receipt.id,
          JSON.stringify(receipt),
          receipt.browserAction?.reason === "awaiting_email_verification"
            ? "Waiting for the emailed verification step on the open form."
            : current.error,
          Date.now(),
          id,
          attempt,
        );
        changed([current.jobId]);
        return true;
      });
    },

    /** Checking a past press must never transition a stopped job through submitting. */
    recordStoppedCheck(
      this: {
        followSendLedger(
          id: number,
          attempt: number,
          outcome: SubmissionOutcomeRecord,
        ): boolean;
      },
      id: number,
      attempt: number,
      receipt: SubmissionOutcomeRecord,
    ): boolean {
      const row = sql(
        "SELECT job_id FROM applications WHERE id=? AND attempt=? AND state='stopped'",
      ).get(id, attempt);
      if (!row) return false;
      receipt = SubmissionOutcomeRecordSchema.parse(receipt);
      if (
        !isOwnApplicationAttemptLineage(
          { id, jobId: Number(row.job_id), attempt },
          receipt,
        )
      )
        throw new Error("The receipt belongs to another application attempt.");
      if (receipt.outcome === "submitted")
        return this.followSendLedger(id, attempt, receipt);
      // The ledger already holds revisions of sibling keys. Update only the
      // matching row-only receipt and retain a separate settled pointer.
      sql(`UPDATE applications SET submission_outcome_id=?, submission_outcome_json=?
        WHERE id=? AND json_extract(submission_outcome_json,'$.idempotencyKey')=?`).run(
        receipt.id,
        JSON.stringify(receipt),
        id,
        receipt.idempotencyKey,
      );
      deliveryChanged(Number(row.job_id));
      return true;
    },

    /** The state is written before the existing guarded send can be armed. */
    beginSubmission(
      id: number,
      attempt: number,
      options?: { newSendDecision?: boolean; settleUnsettled?: boolean },
    ): boolean {
      return store.transaction(() => {
        const settleUnsettled = options?.settleUnsettled ? 1 : 0;
        const row = sql(`UPDATE applications SET state = 'submitting',
            disposition = CASE WHEN ? = 1 THEN NULL ELSE disposition END,
            updated_at = ?
          WHERE id = ? AND attempt = ? AND (
            state IN ('running', 'ready')
            OR (state = 'uncertain' AND ? = 1)
            OR (state IN ('uncertain', 'needs_you', 'blocked', 'stopped', 'failed') AND submitted_at IS NULL AND ? = 1)
          ) RETURNING job_id`).get(
          settleUnsettled,
          Date.now(),
          id,
          attempt,
          options?.newSendDecision ? 1 : 0,
          settleUnsettled,
        ) as { job_id: number } | undefined;
        if (row) changed([row.job_id]);
        return !!row;
      });
    },

    /** A failed check before any send retains the work and offers explicit retry. */
    failBeforeSubmission(id: number, attempt: number, reason: string): boolean {
      const normalizedReason =
        reason.trim() || FAILED_APPLICATION_FALLBACK_ERROR;
      return store.transaction(() => {
        const row =
          sql(`UPDATE applications SET state = 'failed', error = ?, updated_at = ?
          WHERE id = ? AND attempt = ? AND state IN ('running', 'ready')
          AND submitted_at IS NULL
          AND CASE
            WHEN submission_outcome_json IS NULL THEN 1
            WHEN NOT json_valid(submission_outcome_json) THEN 0
            ELSE COALESCE(json_extract(submission_outcome_json, '$.outcome'), 'outcome_uncertain') = 'not_submitted'
          END = 1
          RETURNING job_id`).get(normalizedReason, Date.now(), id, attempt) as
            | { job_id: number }
            | undefined;
        if (row) {
          invalidateEmployerFits(store, getApplication(id)!.company, id);
          changed([row.job_id]);
        }
        return !!row;
      });
    },

    /** A refusal before a send was issued can return the filled form for review. */
    submissionRefused(id: number, attempt: number, reason: string): void {
      store.transaction(() => {
        const row =
          sql(`UPDATE applications SET state = 'ready', error = ?, updated_at = ?
          WHERE id = ? AND attempt = ? AND state IN ('ready', 'submitting') RETURNING job_id`).get(
            reason,
            Date.now(),
            id,
            attempt,
          ) as { job_id: number } | undefined;
        if (row) changed([row.job_id]);
      });
    },

    submissionUnknown(id: number, attempt: number): void {
      store.transaction(() => {
        const row =
          sql(`UPDATE applications SET state = 'uncertain', error = ?, updated_at = ?
          WHERE id = ? AND attempt = ? AND state = 'submitting' RETURNING job_id`).get(
            "The app closed while this application was being sent. Check the site before taking another submission action.",
            Date.now(),
            id,
            attempt,
          ) as { job_id: number } | undefined;
        if (row) deliveryChanged(row.job_id);
      });
    },
  };
}
