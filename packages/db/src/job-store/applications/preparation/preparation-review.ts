import type { ApplicationContext } from "./application-context";
export function preparationReview(
  context: Pick<ApplicationContext, "store" | "sql" | "changed">,
) {
  const { store, sql, changed } = context;
  return {
    /** Queues another preparation without asking the person. */
    continuePreparation(id: number, attempt: number, error?: string): boolean {
      return store.transaction(() => {
        const row =
          sql(`UPDATE applications SET state = 'queued', queued_at = ?, updated_at = ?, error = COALESCE(?, error)
          WHERE id = ? AND attempt = ? AND state = 'running' RETURNING job_id`).get(
            Date.now(),
            Date.now(),
            error ?? null,
            id,
            attempt,
          ) as { job_id: number } | undefined;
        if (row) changed([row.job_id]);
        return !!row;
      });
    },

    hasFailedQuestionReview(id: number, attempt: number): boolean {
      return !!sql(`SELECT 1 FROM applications
        WHERE id = ? AND attempt = ? AND ${FAILED_QUESTION_REVIEW}`).get(
        id,
        attempt,
      );
    },

    /** Persist review permission so a retry cannot send the refilled form. */
    reprepareForReview(
      id: number,
      attempt: number,
      reason = "Restoring the form for your review.",
    ): boolean {
      return store.transaction(() => {
        const row = sql(`UPDATE applications SET state='queued',
          review_refill=1, mode='confirm_before_submit',
          queued_at=?, updated_at=?, error=?
          WHERE id=? AND attempt=? AND (state='ready' OR (${FAILED_QUESTION_REVIEW}) OR (state='needs_you' AND EXISTS (
            SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
            WHERE n.application_id=applications.id AND n.attempt=applications.attempt
              AND t.resolved_at IS NULL
          ))) AND submitted_at IS NULL RETURNING job_id`).get(
          Date.now(),
          Date.now(),
          reason,
          id,
          attempt,
        ) as { job_id: number } | undefined;
        if (row) changed([row.job_id]);
        return !!row;
      });
    },

    /** True while this application's run is a refill Open asked for. */
    isReviewRefill(id: number): boolean {
      return !!sql(
        "SELECT 1 FROM applications WHERE id = ? AND review_refill = 1",
      ).get(id);
    },
  };
}

// A failed browser start increments applications.attempt but leaves the
// last successful review and the person's unanswered question together.
const FAILED_QUESTION_REVIEW = `state = 'failed' AND submitted_at IS NULL
  AND person_send = 0 AND EXISTS (
    SELECT 1 FROM application_details d
    JOIN application_needs_you n ON n.application_id = d.application_id AND n.attempt = d.attempt
    JOIN needs_you t ON t.id = n.task_id
    WHERE d.application_id = applications.id AND d.attempt < applications.attempt
      AND d.review_json IS NOT NULL AND json_extract(d.execution_json, '$.state') = 'paused'
      AND t.kind = 'question' AND t.input <> 'file' AND t.resolved_at IS NULL
  )`;
