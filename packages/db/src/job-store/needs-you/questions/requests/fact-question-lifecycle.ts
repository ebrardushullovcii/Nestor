import type { JobStore } from "../../../shared/store";
import { NOT_ELIGIBILITY_CONFLICT_CONFIRM } from "../../answers/saved/answer-facts-snapshot";

export function createFactQuestionLifecycle(context: {
  store: JobStore;
  sql: JobStore["sql"];
  changed: () => void;
}) {
  const { store, sql, changed } = context;

  return {
    /** Removes stale prior-attempt eligibility confirmation cards superseded by a new attempt. */
    clearPriorEligibilityConflictConfirm(
      applicationId: number,
      attempt: number,
    ) {
      store.transaction(() => {
        const removed = sql(`DELETE FROM application_needs_you
          WHERE application_id=? AND attempt<? AND task_id IN (
            SELECT t.id FROM needs_you t
            WHERE t.kind='question' AND t.resolved_at IS NULL
              AND NOT (${NOT_ELIGIBILITY_CONFLICT_CONFIRM})
          )
          AND EXISTS (SELECT 1 FROM applications a WHERE a.id=application_needs_you.application_id
            AND a.attempt=? AND a.state='running')
          RETURNING task_id`).all(applicationId, attempt, attempt) as {
          task_id: number;
        }[];
        for (const { task_id } of removed)
          sql(`DELETE FROM needs_you_drafts WHERE task_id=? AND EXISTS (
            SELECT 1 FROM needs_you WHERE id=? AND resolved_at IS NOT NULL)`).run(
            task_id,
            task_id,
          );
        if (removed.length) changed();
      });
    },
    /** The model decided these earlier cards no longer need the person. */
    settleFactQuestions(applicationId: number, attempt: number, ids: number[]) {
      if (!ids.length) return;
      store.transaction(() => {
        const removed = sql(`DELETE FROM application_needs_you
          WHERE application_id=? AND attempt<? AND task_id IN (
            SELECT t.id FROM needs_you t JOIN json_each(?) chosen ON chosen.value=t.id
            WHERE t.kind='question' AND t.input<>'file' AND t.resolved_at IS NULL)
          AND EXISTS (SELECT 1 FROM applications a WHERE a.id=application_needs_you.application_id
            AND a.attempt=? AND a.state='running') RETURNING task_id`).all(
          applicationId,
          attempt,
          JSON.stringify(ids),
          attempt,
        ) as { task_id: number }[];
        for (const { task_id } of removed)
          sql(`DELETE FROM needs_you_drafts WHERE task_id=? AND EXISTS (
            SELECT 1 FROM needs_you WHERE id=? AND resolved_at IS NOT NULL)`).run(
            task_id,
            task_id,
          );
        if (removed.length) changed();
      });
    },
    /** A partial run can wait on cards from a step it has yet to revisit. */
    retainOpenFactQuestions(applicationId: number, attempt: number) {
      store.transaction(() => {
        const result = sql(`UPDATE application_needs_you SET attempt=?
          WHERE application_id=? AND attempt<? AND task_id IN (SELECT t.id FROM needs_you t
            WHERE t.kind='question' AND t.input<>'file' AND t.resolved_at IS NULL
              AND ${NOT_ELIGIBILITY_CONFLICT_CONFIRM})
          AND NOT EXISTS (SELECT 1 FROM application_needs_you current
            WHERE current.application_id=application_needs_you.application_id
            AND current.task_id=application_needs_you.task_id AND current.attempt=?)
          AND EXISTS (SELECT 1 FROM applications a WHERE a.id=application_needs_you.application_id
            AND a.attempt=? AND a.state IN ('running','needs_you'))`).run(
          attempt,
          applicationId,
          attempt,
          attempt,
          attempt,
        );
        if (!result.changes) return;
        sql(
          "UPDATE applications SET state='needs_you', updated_at=? WHERE id=?",
        ).run(Date.now(), applicationId);
        changed();
      });
    },
  };
}
