import { type NeedsYouTask } from "@nestor/contracts";
import {
  APPLICATION_NOT_ARCHIVED,
  NEEDS_YOU_ITEM_IS_OPEN_WORK,
} from "../../../status/status";
import type { JobStore } from "../../../shared/store";
import { type Task, toTask } from "../../cards/task";
import type { createTaskReads } from "../../cards/task-reads";

export function createAccessQuestions(context: {
  sql: JobStore["sql"];
  store: JobStore;
  get: ReturnType<typeof createTaskReads>["get"];
  changed: () => void;
}) {
  const { sql, store, get, changed } = context;

  return {
    accessForApplication(applicationId: number): NeedsYouTask[] {
      return (
        sql(`SELECT t.* FROM application_needs_you n JOIN needs_you t ON t.id = n.task_id
        JOIN applications a ON a.id = n.application_id
        WHERE n.application_id = ? AND n.attempt = a.attempt AND t.kind <> 'question'
          AND t.resolved_at IS NULL`).all(applicationId) as Task[]
      ).map(toTask);
    },

    /** A completed site sign-in can be checked from each waiting posting. */
    applicationsToCheckForAccess(taskId: number): Array<{
      id: number;
      attempt: number;
    }> {
      return sql(`SELECT DISTINCT a.id,a.attempt FROM needs_you requested
        JOIN needs_you t ON (t.id=requested.id OR
          (requested.kind='sign_in' AND t.kind='sign_in' AND t.site_origin=requested.site_origin))
        JOIN application_needs_you n ON n.task_id=t.id
        JOIN applications a ON a.id=n.application_id AND a.attempt=n.attempt
        WHERE requested.id=? AND requested.kind<>'question' AND ${APPLICATION_NOT_ARCHIVED}
          AND requested.resolved_at IS NULL AND requested.blocked_url IS NULL
          AND t.resolved_at IS NULL AND t.blocked_url IS NULL AND a.state='needs_you'`).all(
        taskId,
      ) as Array<{ id: number; attempt: number }>;
    },

    blockedSite(origin: string): NeedsYouTask | null {
      const row = sql(
        `SELECT * FROM needs_you t WHERE site_origin=+? AND blocked_url IS NOT NULL AND resolved_at IS NULL AND ${NEEDS_YOU_ITEM_IS_OPEN_WORK} ORDER BY id LIMIT 1`,
      ).get(origin) as Task | undefined;
      return row ? toTask(row) : null;
    },

    /** Complete the handoff only after its own application page was checked. */
    completeAccess(id: number, verifiedApplicationId: number): boolean {
      return store.transaction(() => {
        const task = get(id);
        if (
          !task ||
          task.kind === "question" ||
          task.blocked_url ||
          task.resolved_at !== null
        )
          return false;
        const linked =
          sql(`SELECT 1 FROM application_needs_you n JOIN applications a ON a.id=n.application_id
          WHERE n.task_id=? AND n.application_id=? AND n.attempt=a.attempt AND ${APPLICATION_NOT_ARCHIVED} AND a.state IN ('needs_you','running','failed')`).get(
            id,
            verifiedApplicationId,
          );
        if (!linked) return false;
        sql(
          "DELETE FROM application_needs_you WHERE task_id=? AND application_id=?",
        ).run(id, verifiedApplicationId);
        sql(`UPDATE applications SET state='queued',queued_at=?,updated_at=? WHERE id=? AND state IN ('needs_you','failed')
          AND NOT EXISTS (SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
          WHERE n.application_id=applications.id AND n.attempt=applications.attempt AND t.resolved_at IS NULL)`).run(
          Date.now(),
          Date.now(),
          verifiedApplicationId,
        );
        sql(`UPDATE needs_you SET resolved_at=? WHERE id=? AND resolved_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM application_needs_you n JOIN applications a ON a.id=n.application_id
          WHERE n.task_id=? AND n.attempt=a.attempt AND a.state IN ('queued','running','needs_you','failed'))`).run(
          Date.now(),
          id,
          id,
        );
        changed();
        return true;
      });
    },
  };
}
