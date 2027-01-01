import { APPLICATION_NOT_SENT_BY_PERSON } from "@nestor/contracts";
import type { SendGuardState } from "../../../application-authority-repository-types";
import { finalizeConfirmedSubmissionProjection } from "./confirmed-submission-details";
import { isOwnApplicationAttemptLineage } from "../../sends/records/application-send-review";
import type { JobStore } from "../../shared/store";
import { invalidateEmployerFits } from "../../fit/employer-fits";
import { confirmedSendTimestampMs } from "../../sends/ledger/send-outcome-selection";
import type { SubmissionOutcomeRecord } from "@nestor/contracts";
export function resolvedSubmissionProjection(store: JobStore) {
  const { sql } = store;
  return (
    state: SendGuardState,
    previous: SubmissionOutcomeRecord,
    outcome: SubmissionOutcomeRecord,
    updatedAt: string,
  ) => {
    // Verification may finish while the form is handed off, before the
    // agent returns. A confirmation settles that attempt even when a
    // sibling uncertain call is the one displayed on the application.
    // Use the job index, retaining exact text identity for legacy IDs.
    // A stop ends browser work, not a send already in flight. Only
    // settle a stopped row still pointing at the receipt being resolved.
    const candidate =
      sql(`SELECT id, job_id, attempt, state, submission_outcome_id,
            CASE WHEN json_valid(submission_outcome_json)
              THEN json_extract(submission_outcome_json, '$.id') END AS json_outcome_id
          FROM applications
          WHERE job_id = ? AND CAST(job_id AS TEXT) = ? AND 'application_' || id = ?
            AND (
              ((submission_outcome_id = ?
                OR (submission_outcome_id IS NULL AND json_valid(submission_outcome_json)
                  AND json_extract(submission_outcome_json, '$.id') = ?))
                AND (state IN ('submitted', 'uncertain', 'failed')
                  OR (state = 'stopped' AND submitted_at IS NULL AND ? = 'outcome_uncertain')))
              OR (state IN ('stopped', 'failed', 'uncertain') AND submitted_at IS NULL
                AND ? = 'submitted' AND ? = 'application_run_' || id)
              OR (state = 'needs_you' AND posting_closed = 0 AND submitted_at IS NULL
                AND ? = 'submitted' AND ? = 'application_run_' || id
                AND ? = 'application_' || id || '_attempt_' || attempt)
            )`).get(
        outcome.jobId,
        outcome.jobId,
        outcome.applicationRecordId,
        previous.id,
        previous.id,
        previous.outcome,
        outcome.outcome,
        outcome.runId,
        outcome.outcome,
        outcome.runId,
        outcome.resultId,
      ) as
        | {
            id: number;
            job_id: number;
            attempt: number;
            state: string;
            submission_outcome_id: string | null;
            json_outcome_id: string | null;
          }
        | undefined;
    const matchedByOutcomeId =
      candidate !== undefined &&
      (candidate.submission_outcome_id === previous.id ||
        (candidate.submission_outcome_id === null &&
          candidate.json_outcome_id === previous.id));
    const application =
      candidate &&
      (matchedByOutcomeId ||
        candidate.state === "needs_you" ||
        isOwnApplicationAttemptLineage(
          {
            id: candidate.id,
            jobId: candidate.job_id,
            attempt: candidate.attempt,
          },
          outcome,
        ))
        ? candidate
        : undefined;
    if (!application) {
      // An older key can be settled or undone while the application
      // retains a separate receipt. Refresh the projected list and badge.
      const historical = sql(`SELECT job_id FROM applications
            WHERE job_id=? AND 'application_' || id=? AND state IN ('stopped','failed','uncertain')`).get(
        outcome.jobId,
        outcome.applicationRecordId,
      );
      if (historical)
        store.notify({
          cause: "application",
          deliveryChanged: true,
          stages: ["shortlisted", "resume", "applied"],
          ids: [Number(historical.job_id)],
          searchId: null,
        });
      return;
    }
    const otherConfirmation = state.submissionIdempotencyRecords.find(
      (key) =>
        key.applicationRecordId === outcome.applicationRecordId &&
        key.jobId === outcome.jobId &&
        key.idempotencyKey !== outcome.idempotencyKey &&
        key.outcome === "submitted",
    );
    const receipt =
      outcome.outcome === "submitted" || !otherConfirmation
        ? outcome
        : (state.submissionOutcomeRecords.find(
            ({ id }) => id === otherConfirmation.outcomeId,
          ) ?? outcome);
    const operatorNotSent =
      receipt.outcome === "not_submitted" &&
      receipt.evidence.some((entry) => entry.kind === "operator_confirmation");
    const hasReceiptCheck = receipt.evidence.some(
      (entry) => entry.receiptCheck !== undefined,
    );
    const stateAfter =
      receipt.outcome === "submitted"
        ? "submitted"
        : application.state === "stopped" || operatorNotSent
          ? "stopped"
          : receipt.outcome === "outcome_uncertain"
            ? "uncertain"
            : "failed";
    const sameCallHistory =
      stateAfter === "submitted"
        ? state.submissionOutcomeRecords.filter(
            (record) =>
              record.jobId === receipt.jobId &&
              record.idempotencyKey === receipt.idempotencyKey,
          )
        : [];
    const confirmedMs =
      stateAfter === "submitted"
        ? confirmedSendTimestampMs(receipt, sameCallHistory)
        : Number.NaN;
    const submittedAtMs =
      stateAfter === "submitted"
        ? Number.isFinite(confirmedMs)
          ? confirmedMs
          : Date.parse(receipt.verifiedAt ?? receipt.attemptedAt)
        : null;
    const fallbackNotSentError =
      receipt.outcome === "not_submitted" &&
      (stateAfter === "failed" || stateAfter === "stopped")
        ? operatorNotSent
          ? APPLICATION_NOT_SENT_BY_PERSON
          : (receipt.evidence
              .map((entry) => entry.summary.trim())
              .find(Boolean) ??
            receipt.browserAction?.detail?.trim() ??
            null)
        : null;
    const replaceError =
      operatorNotSent ||
      (receipt.outcome === "not_submitted" && hasReceiptCheck);
    sql(`UPDATE applications SET state = ?, submitted_at = ?, updated_at = ?,
          disposition = CASE WHEN state = 'needs_you' OR ? THEN NULL ELSE disposition END,
          error = CASE
            WHEN state = 'needs_you' OR ? THEN NULL
            WHEN ? IS NOT NULL AND (? = 1 OR error IS NULL OR trim(error) = '') THEN ?
            ELSE error
          END,
          posting_closed = CASE WHEN ? THEN 0 ELSE posting_closed END,
          submission_outcome_id = ?, submission_outcome_json = ? WHERE id = ?`).run(
      stateAfter,
      submittedAtMs,
      Date.parse(updatedAt),
      Number(stateAfter === "submitted" || operatorNotSent),
      Number(stateAfter === "submitted"),
      fallbackNotSentError,
      Number(replaceError),
      fallbackNotSentError,
      Number(stateAfter === "submitted"),
      receipt.id,
      JSON.stringify(receipt),
      application.id,
    );
    if (hasReceiptCheck) {
      sql(
        "DELETE FROM application_receipt_checks WHERE application_id = ? AND attempt = ?",
      ).run(application.id, application.attempt);
    }
    if (stateAfter === "submitted") {
      finalizeConfirmedSubmissionProjection({
        store,
        jobId: application.job_id,
        applicationId: application.id,
        fallbackAttempt: application.attempt,
        receipt,
        submittedAtMs: submittedAtMs ?? Date.parse(updatedAt),
      });
    }
    const jobRow = sql("SELECT company FROM jobs WHERE id = ?").get(
      application.job_id,
    ) as { company: string } | undefined;
    if (jobRow?.company) {
      invalidateEmployerFits(store, jobRow.company, application.id);
    }
    store.notify({
      cause: "application",
      deliveryChanged: true,
      stages: ["shortlisted", "resume", "applied"],
      ids: [application.job_id],
      searchId: null,
    });
  };
}
