import { submissionLedgerFollow } from "./submission-ledger-follow";
import {
  SubmissionOutcomeRecordSchema,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { invalidateEmployerFits } from "../../fit/employer-fits";
import type { ApplicationContext } from "../preparation/application-context";
import { FAILED_APPLICATION_FALLBACK_ERROR } from "../queue/application-work-outcomes";
export function submissionRecord(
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
    /** Only a validated employer receipt can move a job out of Approved. */
    recordSubmission(
      id: number,
      attempt: number,
      receipt: SubmissionOutcomeRecord,
      fallbackError?: string | null,
      options?: { stopOnNotSubmitted?: boolean },
    ): boolean {
      receipt = SubmissionOutcomeRecordSchema.parse(receipt);
      return store.transaction(() => {
        const current = getApplication(id);
        const rawRow = sql("SELECT state FROM applications WHERE id = ?").get(
          id,
        ) as { state: string } | undefined;
        const rawState = rawRow?.state ?? current?.state ?? "";
        if (
          !current ||
          current.attempt !== attempt ||
          !["ready", "needs_you", "submitting"].includes(rawState)
        )
          return false;
        if (
          receipt.jobId !== String(current.jobId) ||
          receipt.applicationRecordId !== `application_${id}` ||
          receipt.runId !== `application_run_${id}`
        )
          throw new Error(
            "The submission receipt belongs to another application attempt.",
          );
        const stopOnNotSubmitted =
          options?.stopOnNotSubmitted === true &&
          receipt.outcome === "not_submitted";
        const state =
          receipt.outcome === "submitted"
            ? "submitted"
            : receipt.outcome === "outcome_uncertain"
              ? "uncertain"
              : stopOnNotSubmitted
                ? "stopped"
                : receipt.browserAction?.reason === "model_observed_outcome" ||
                    receipt.browserAction?.reason ===
                      "model_reported_send_without_prior_intent"
                  ? "failed"
                  : "ready";
        const error =
          state === "stopped"
            ? fallbackError?.trim() ||
              receipt.evidence
                .map((entry) => entry.summary.trim())
                .find(Boolean) ||
              receipt.browserAction?.detail?.trim() ||
              null
            : state === "failed"
              ? (receipt.evidence
                  .map((entry) => entry.summary.trim())
                  .find(Boolean) ??
                (fallbackError?.trim() || null) ??
                (receipt.browserAction?.detail?.trim() || null) ??
                FAILED_APPLICATION_FALLBACK_ERROR)
              : null;
        const submittedAtMs =
          receipt.outcome === "submitted"
            ? Date.parse(receipt.verifiedAt!)
            : null;
        const clearDisposition =
          state === "submitted" ||
          state === "uncertain" ||
          state === "failed" ||
          state === "stopped";
        // Preserve posting_closed when settling a closed posting to not_submitted
        // so closed postings never re-offer Apply.
        const clearPostingClosed =
          state === "submitted" || state === "uncertain";
        sql(`UPDATE applications SET state = ?, disposition = CASE WHEN ? = 1 THEN NULL ELSE disposition END,
          posting_closed = CASE WHEN ? = 1 THEN 0 ELSE posting_closed END, submitted_at = ?, updated_at = ?,
          submission_outcome_id = ?, submission_outcome_json = ?, error = ? WHERE id = ?`).run(
          state,
          clearDisposition ? 1 : 0,
          clearPostingClosed ? 1 : 0,
          submittedAtMs,
          Date.now(),
          receipt.id,
          JSON.stringify(receipt),
          error,
          id,
        );
        if (state === "submitted") {
          finalizeConfirmedSubmission(
            current.jobId,
            id,
            attempt,
            receipt,
            submittedAtMs ?? Date.now(),
          );
        }
        if (
          state === "submitted" ||
          state === "uncertain" ||
          state === "failed"
        ) {
          invalidateEmployerFits(store, current.company, id);
        }
        deliveryChanged(current.jobId);
        return true;
      });
    },
    ...submissionLedgerFollow(context),
  };
}
