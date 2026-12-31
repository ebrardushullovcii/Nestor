import { APPLICATION_NOT_ARCHIVED } from "../../status/status";
import type { JobStore } from "../../shared/store";
import { type Task } from "../cards/task";

export function createQuestionResolution(context: {
  sql: JobStore["sql"];
  changed: () => void;
}) {
  const { sql, changed } = context;

  const resolve = (
    task: Task,
    answer: string | null,
    origin: "reply" | "reuse" = "reply",
    answerId?: number,
  ): number => {
    const now = Date.now();
    sql("UPDATE needs_you SET resolved_at = ?, answer = ? WHERE id = ?").run(
      now,
      answer,
      task.id,
    );
    if (answerId !== undefined)
      // Each field retains its original question and the exact saved row
      // that resolved it, even when the lead and sibling keys differ.
      sql(`UPDATE application_needs_you SET question_context_json =
        json_set(COALESCE(question_context_json, '{}'), '$.resolvedByAnswerId', ?)
        WHERE task_id = ?`).run(answerId, task.id);
    const queued = sql(
      `UPDATE applications SET state = 'queued', queued_at = ?, updated_at = ?, answer_recheck_at = NULL,
         mode = CASE WHEN (SELECT application_automation_mode FROM profile_settings WHERE id=1)
           = 'confirm_before_submit' THEN 'confirm_before_submit' ELSE mode END
       WHERE id IN (
         SELECT n.application_id FROM application_needs_you n
         JOIN applications a ON a.id = n.application_id
         WHERE n.task_id = ? AND n.attempt = a.attempt AND a.state IN ('needs_you','failed')
           -- A closed posting does not continue; Archive closed settles it.
           AND a.posting_closed = 0 AND a.submitted_at IS NULL AND ${APPLICATION_NOT_ARCHIVED}
       ) AND NOT EXISTS (
         SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id = n.task_id
         WHERE n.application_id = applications.id AND n.attempt = applications.attempt
           AND t.resolved_at IS NULL
       ) RETURNING id`,
    ).all(now, now, task.id) as { id: number }[];
    if (queued.length && task.kind === "question" && answer !== null) {
      sql(`INSERT INTO application_answer_runs
        (application_id, task_id, origin, answered_attempt, queued_at)
        SELECT id, ?, ?, attempt, queued_at FROM applications
        WHERE id IN (SELECT value FROM json_each(?))`).run(
        task.id,
        origin,
        JSON.stringify(queued.map((row) => row.id)),
      );
    }
    // If an application still waits on other open questions after this one was
    // resolved, and facts or permissions already changed since that form last
    // ran, reconsider ONLY this application against those unseen changes now
    // that the resolved question no longer blocks it.
    if (task.kind === "question") {
      sql(`UPDATE applications
        SET facts_triaged = facts_revision
        WHERE id IN (
          SELECT n.application_id FROM application_needs_you n
          JOIN applications a ON a.id = n.application_id
          WHERE n.task_id = ? AND n.attempt = a.attempt AND a.state = 'needs_you'
            AND a.posting_closed = 0 AND a.disposition IS NULL AND a.submitted_at IS NULL AND ${APPLICATION_NOT_ARCHIVED}
        )
        AND facts_triaged > facts_revision`).run(task.id);
    }
    sql("DELETE FROM needs_you_drafts WHERE task_id = ?").run(task.id);
    changed();
    return queued.length;
  };
  return { resolve };
}
