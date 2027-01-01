import { applicationStop } from "./application-stop";
import {
  ApplicationPreparationUpdateSchema,
  type ApplicationPreparationUpdate,
  type JobStage,
  SubmissionOutcomeRecordSchema,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { invalidateEmployerFits } from "../../fit/employer-fits";
import type { ApplicationContext } from "../preparation/application-context";
import { isOwnApplicationAttemptLineage } from "../../sends/records/application-send-review";
export function applicationWorkOutcomes(
  context: Pick<
    ApplicationContext,
    "store" | "sql" | "changed" | "getApplication"
  >,
) {
  const { store, sql, changed, getApplication } = context;
  return {
    /** Preparation only. This API cannot mark an application sent or arm a send. */
    finishPreparation(input: ApplicationPreparationUpdate): boolean {
      input = ApplicationPreparationUpdateSchema.parse(input);
      const nextState = input.state === "closed" ? "stopped" : input.state;
      const nextError =
        nextState === "failed"
          ? input.error?.trim() || FAILED_APPLICATION_FALLBACK_ERROR
          : (input.error ?? null);
      return store.transaction(() => {
        // An open file item keeps the form in Needs you, never Ready.
        const row = sql(
          `UPDATE applications SET state = CASE WHEN ? = 'ready' AND EXISTS (
            SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id = n.task_id
            WHERE n.application_id = applications.id AND t.kind = 'question'
              AND t.input = 'file' AND t.resolved_at IS NULL) THEN 'needs_you' ELSE ? END,
           error = ?, updated_at = ?, posting_closed = ?
           WHERE id = ? AND attempt = ? AND (state = 'running' OR (? IN ('failed', 'closed') AND state = 'needs_you')) RETURNING job_id, state`,
        ).get(
          nextState,
          nextState,
          nextError,
          Date.now(),
          input.state === "closed" ? 1 : 0,
          input.id,
          input.attempt,
          input.state,
        ) as { job_id: number; state: string } | undefined;
        // A Ready form waits on nothing: an earlier attempt's open questions
        // that this attempt never asked again (a press handed over on a page
        // the refill got past) close. The delete trigger resolves each task
        // once no application waits on it.
        if (row?.state === "ready") {
          const stale = sql(`DELETE FROM application_needs_you
            WHERE application_id = ? AND attempt < ? AND task_id IN (
              SELECT id FROM needs_you WHERE kind = 'question' AND resolved_at IS NULL)
            RETURNING task_id`).all(input.id, input.attempt) as {
            task_id: number;
          }[];
          for (const { task_id } of stale)
            sql(`DELETE FROM needs_you_drafts WHERE task_id = ? AND EXISTS (
              SELECT 1 FROM needs_you WHERE id = ? AND resolved_at IS NOT NULL)`).run(
              task_id,
              task_id,
            );
        }
        if (row && input.state === "closed") {
          const existingJob = sql("SELECT stage FROM jobs WHERE id = ?").get(
            row.job_id,
          ) as { stage: JobStage } | undefined;
          const retired = sql(
            `UPDATE jobs
             SET closed_from_stage = CASE
                   WHEN stage IN ('found', 'shortlisted', 'resume') THEN stage
                   ELSE 'found'
                 END,
                 stage = 'hidden',
                 hide_owner = 'closed_listing',
                 stage_at = ?,
                 stage_note = 'Closed: this vacancy is no longer accepting applications.'
             WHERE id = ?
               AND (stage IN ('found', 'shortlisted', 'resume')
                 OR (stage = 'hidden' AND hide_owner IN ('age_retention', 'ineligible_listing')))`,
          ).run(Date.now(), row.job_id);
          if (retired.changes && existingJob) {
            store.notify({
              cause: "stage",
              stages:
                existingJob.stage === "hidden"
                  ? ["hidden"]
                  : [existingJob.stage, "hidden"],
              ids: [row.job_id],
              searchId: null,
            });
          }
        }
        if (row) {
          if (
            input.state === "closed" ||
            input.state === "failed" ||
            (input.state === "stopped" && nextError?.trim()) ||
            (row.state === "needs_you" && nextError?.trim())
          )
            invalidateEmployerFits(
              store,
              getApplication(input.id)!.company,
              input.id,
            );
          changed([row.job_id]);
        }
        return !!row;
      });
    },
    ...applicationStop(context),
  };
}

export const FAILED_APPLICATION_FALLBACK_ERROR =
  "Application stopped with an unrecorded error before completion.";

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
