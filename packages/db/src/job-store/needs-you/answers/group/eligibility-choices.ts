import {
  ELIGIBILITY_CONFLICT_CONFIRM_KEY_PREFIX,
  isEligibilityConflictConfirmKey,
  type NeedsYouTask,
} from "@nestor/contracts";
import { APPLICATION_NOT_ARCHIVED } from "../../../status/status";
import type { JobStore } from "../../../shared/store";

export function createEligibilityChoices(context: { sql: JobStore["sql"] }) {
  const { sql } = context;

  /**
   * The waiting picks behind the Always option. A work-permit decision can
   * continue other work-permit decisions. It is never a saved answer to a
   * form question. Keep earlier untyped decisions and personal drafts local.
   */
  function eligibilityChoices() {
    const rows = sql(`SELECT t.id AS taskId, a.id AS applicationId, j.company,
        json_extract(t.ask_reason_json, '$.eligibilityConflict.kind') AS kind,
        t.parked_at IS NOT NULL AS parked,
        EXISTS (SELECT 1 FROM needs_you_drafts d WHERE d.task_id=t.id AND trim(d.answer)<>'') AS drafted,
        NOT EXISTS (
          SELECT 1 FROM application_needs_you n2 JOIN needs_you t2 ON t2.id=n2.task_id
          WHERE n2.application_id=a.id AND n2.attempt=a.attempt
            AND t2.resolved_at IS NULL AND t2.id<>t.id
        ) AS ready
      FROM needs_you t JOIN application_needs_you n ON n.task_id=t.id
      JOIN applications a ON a.id=n.application_id AND a.attempt=n.attempt
      JOIN jobs j ON j.id=a.job_id
      WHERE t.resolved_at IS NULL AND t.kind='question'
        AND ${APPLICATION_NOT_ARCHIVED} AND t.answer_key=? || a.id AND n.field_key=t.answer_key
        AND a.state='needs_you' AND a.disposition IS NULL AND a.daily_run_owned=0
        AND a.submitted_at IS NULL AND a.posting_closed=0 AND j.hide_owner IS NOT 'closed_listing'
      ORDER BY t.id`).all(ELIGIBILITY_CONFLICT_CONFIRM_KEY_PREFIX) as Array<{
      taskId: number;
      applicationId: number;
      company: string;
      kind: string | null;
      parked: number;
      drafted: number;
      ready: number;
    }>;
    const byTask = new Map(rows.map((row) => [row.taskId, row]));
    const byKind = new Map<string, typeof rows>();
    for (const row of rows) {
      if (!row.kind || row.kind === "other" || row.parked || row.drafted)
        continue;
      const group = byKind.get(row.kind) ?? [];
      group.push(row);
      byKind.set(row.kind, group);
    }
    return (id: number) => {
      const lead = byTask.get(id);
      if (!lead) return [];
      const group =
        lead.kind && !lead.parked ? byKind.get(lead.kind) : undefined;
      return [lead, ...(group ?? []).filter((row) => row.taskId !== id)];
    };
  }

  function withEligibilityChoice(
    task: NeedsYouTask,
    choices?: ReturnType<typeof eligibilityChoices>,
  ): NeedsYouTask {
    if (!isEligibilityConflictConfirmKey(task.key)) return task;
    const group = (choices ?? eligibilityChoices())(task.id);
    if (!group.length) return task;
    return {
      ...task,
      eligibilityContinuation: {
        applicationIds: group.map((row) => row.applicationId),
        companies: [...new Set(group.map((row) => row.company))],
        ready: group.filter((row) => row.ready).length,
      },
    };
  }
  return { eligibilityChoices, withEligibilityChoice };
}
