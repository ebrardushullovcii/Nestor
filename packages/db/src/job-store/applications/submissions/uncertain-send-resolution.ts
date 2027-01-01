import {
  APPLICATION_NOT_SENT_BY_PERSON,
  SubmissionOutcomeRecordSchema,
  type OwnSendReport,
  type SubmissionOutcomeRecord,
  type UndoOwnSendReportResult,
  type ApplicationRow,
} from "@nestor/contracts";
import type { applicationSendReviews } from "../../sends/records/application-send-review";
import { isOwnApplicationAttemptLineage } from "../../sends/records/application-send-review";
import {
  beginOwnSendReport,
  readOwnSendReport,
  undoOwnSendReport,
} from "./own-send-report";
import { invalidateEmployerFits } from "../../fit/employer-fits";

import type { ApplicationContext } from "../preparation/application-context";
export function uncertainSendResolution(
  context: Pick<
    ApplicationContext,
    | "store"
    | "sql"
    | "finalizeConfirmedSubmission"
    | "deliveryChanged"
    | "getApplication"
    | "needsYou"
    | "leaveArchive"
  >,
) {
  const {
    store,
    sql,
    finalizeConfirmedSubmission,
    deliveryChanged,
    getApplication,
    needsYou,
    leaveArchive,
  } = context;
  return {
    /**
     * Whether this outcome is the person's word on this row's uncertain
     * send: same job, application, run and attempt. Checked before anything
     * else records the resolution, so a mismatch changes nothing.
     */
    canResolveUncertainSend(
      this: {
        getSubmissionReceipt(id: number): SubmissionOutcomeRecord | null;
      },
      id: number,
      outcome: Pick<
        SubmissionOutcomeRecord,
        "jobId" | "applicationRecordId" | "runId" | "resultId"
      >,
    ): boolean {
      const current = getApplication(id);
      const receipt = this.getSubmissionReceipt(id);
      return (
        !!current &&
        settlesUncertainSend(current, receipt) &&
        isOwnSendLineage(
          current,
          outcome,
          receipt?.outcome === "outcome_uncertain"
            ? receipt.resultId
            : undefined,
        )
      );
    },

    /**
     * Fresh employer proof or the person's checked outcome settles this
     * attempt. The original guarded-send history and consumed key remain
     * intact; this projection never grants another send.
     */
    resolveUncertainSend(
      this: {
        getSendReview(
          id: number,
        ): ReturnType<ReturnType<typeof applicationSendReviews>["get"]>;
        recordStoppedCheck(
          id: number,
          attempt: number,
          outcome: SubmissionOutcomeRecord,
        ): boolean;
        getSubmissionReceipt(id: number): SubmissionOutcomeRecord | null;
        canResolveUncertainSend(
          id: number,
          outcome: SubmissionOutcomeRecord,
        ): boolean;
        reportSendByPerson(
          id: number,
          outcome: SubmissionOutcomeRecord,
        ): boolean;
      },
      id: number,
      outcome: SubmissionOutcomeRecord,
    ): boolean {
      outcome = SubmissionOutcomeRecordSchema.parse(outcome);
      const current = getApplication(id);
      if (!current) return false;
      // Resolving a ledger key changes the preferred receipt before this
      // callback. Do not mistake the next sibling for the one just checked.
      const review = this.getSendReview(id);
      const recorded =
        review &&
        [review.receipt, ...review.others].find((r) => r?.id === outcome.id);
      if (recorded && this.recordStoppedCheck(id, current.attempt, recorded))
        return true;
      if (!settlesUncertainSend(current, this.getSubmissionReceipt(id)))
        return false;
      if (!this.canResolveUncertainSend(id, outcome))
        throw new Error("The outcome belongs to another application attempt.");
      return this.reportSendByPerson(id, outcome);
    },

    /** Record the person's report in any unsent state, without executing a send. */
    reportSendByPerson(
      this: {
        canResolveUncertainSend(
          id: number,
          outcome: SubmissionOutcomeRecord,
        ): boolean;
      },
      id: number,
      outcome: SubmissionOutcomeRecord,
    ): boolean {
      outcome = SubmissionOutcomeRecordSchema.parse(outcome);
      return store.transaction(() => {
        const current = getApplication(id);
        if (!current) return false;
        const sent = outcome.outcome === "submitted";
        const submittedAtMs =
          sent && outcome.verifiedAt ? Date.parse(outcome.verifiedAt) : null;
        if (current.state === "submitted" || current.submittedAt !== null) {
          // `resolveSubmissionOutcome` in send-guards can project an uncertain
          // row directly to `submitted` before `reportSendByPerson` runs.
          // Confirm the projection matches this exact outcome and return true
          // so callers still abort controllers and close the retained page.
          const currentOutcomeId = (
            sql(
              "SELECT submission_outcome_id FROM applications WHERE id = ?",
            ).get(id) as { submission_outcome_id: string | null } | undefined
          )?.submission_outcome_id;
          if (sent && currentOutcomeId === outcome.id) {
            finalizeConfirmedSubmission(
              current.jobId,
              id,
              current.attempt,
              outcome,
              submittedAtMs ?? Date.now(),
            );
            leaveArchive(current.jobId);
            invalidateEmployerFits(store, current.company, id);
            deliveryChanged(current.jobId);
            return true;
          }
          return false;
        }
        if (
          !isOwnApplicationAttemptLineage(current, outcome) &&
          !this.canResolveUncertainSend(id, outcome)
        )
          throw new Error(
            "The outcome belongs to another application attempt.",
          );
        // Their own send on a row Apply had left unsent: keep what this
        // report replaces, so they can take it back.
        const keepForUndo = sent
          ? beginOwnSendReport(store, id, outcome)
          : null;
        // Preserve posting_closed when settling to not_submitted so closed jobs
        // never reopen to stopped/Apply.
        sql(`UPDATE applications SET state = ?, disposition = NULL,
          posting_closed = CASE WHEN ? = 1 THEN 0 ELSE posting_closed END,
          submitted_at = ?, updated_at = ?,
          submission_outcome_id = ?, submission_outcome_json = ?, error = ? WHERE id = ?`).run(
          sent ? "submitted" : "stopped",
          sent ? 1 : 0,
          submittedAtMs,
          Date.now(),
          outcome.id,
          JSON.stringify(outcome),
          sent ? null : APPLICATION_NOT_SENT_BY_PERSON,
          id,
        );
        if (sent) {
          finalizeConfirmedSubmission(
            current.jobId,
            id,
            current.attempt,
            outcome,
            submittedAtMs ?? Date.now(),
          );
          leaveArchive(current.jobId);
        }
        keepForUndo?.();
        invalidateEmployerFits(store, current.company, id);
        deliveryChanged(current.jobId);
        return true;
      });
    },

    /** Whether the person can still take back their own "sent" report. */
    ownSendReport(id: number): OwnSendReport {
      return readOwnSendReport(store, id);
    },

    /**
     * The person takes back their own "sent" report: the row goes back as it
     * was before it. Never a send, a retry or a change to the send ledger.
     */
    undoOwnSendReport(id: number): UndoOwnSendReportResult {
      return undoOwnSendReport(store, id, needsYou);
    },
  };
}

/**
 * A send the app could not confirm waits for proof on its row: as Uncertain,
 * or as a step the model then handed to the person (Lever refused Nestor's
 * browser after an unconfirmed press, R13 AiFi). Either way the person's
 * check on the employer site settles it.
 */
export function settlesUncertainSend(
  row: ApplicationRow,
  receipt: SubmissionOutcomeRecord | null,
): boolean {
  return (
    row.submittedAt === null &&
    ((row.state === "uncertain" &&
      (!receipt || receipt.outcome === "outcome_uncertain")) ||
      // A hand-off, stopped, failed, or closed row still carrying an unconfirmed
      // send can still be settled by the person's check on the employer site.
      ((row.state === "needs_you" ||
        row.state === "blocked" ||
        row.state === "stopped" ||
        row.state === "failed" ||
        row.state === "skipped" ||
        row.state === "closed") &&
        receipt?.outcome === "outcome_uncertain"))
  );
}

export function isOwnSendLineage(
  row: Pick<ApplicationRow, "id" | "jobId" | "attempt">,
  outcome: Pick<
    SubmissionOutcomeRecord,
    "jobId" | "applicationRecordId" | "runId" | "resultId"
  >,
  resultId = `application_${row.id}_attempt_${row.attempt}`,
): boolean {
  return (
    outcome.jobId === String(row.jobId) &&
    outcome.applicationRecordId === `application_${row.id}` &&
    outcome.runId === `application_run_${row.id}` &&
    outcome.resultId === resultId
  );
}
