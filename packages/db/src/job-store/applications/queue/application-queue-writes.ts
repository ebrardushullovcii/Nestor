import {
  type ApplicationApplyMode,
  type ApplicationAutomationMode,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import { HAS_APPLY_READY_RESUME } from "../../resumes/resumes";
import type { ApplicationContext } from "../preparation/application-context";
import type { queueBlockers } from "./application-queue-blockers";
export function queueApplications(
  input: Pick<
    ReturnType<typeof queueBlockers>,
    "employerBlockedByJob" | "siteQuotaBlockedByJob" | "pacingBlockedByJob"
  > & {
    sql: ApplicationContext["sql"];
    now: number;
    isBulkWave: boolean;
    quietNeedsYou: boolean | undefined;
    queueWhere: string;
    params: SQLInputValue[];
    mode: ApplicationApplyMode;
    instruction:
      | { conversationId: string; mode: ApplicationAutomationMode }
      | undefined;
  },
) {
  const {
    employerBlockedByJob,
    siteQuotaBlockedByJob,
    pacingBlockedByJob,
    sql,
    now,
    isBulkWave,
    quietNeedsYou,
    queueWhere,
    params,
    mode,
    instruction,
  } = input;
  const excludedBlockedIds = [
    ...new Set([
      ...employerBlockedByJob.keys(),
      ...siteQuotaBlockedByJob.keys(),
      ...pacingBlockedByJob.keys(),
    ]),
  ];
  const insertWhere =
    excludedBlockedIds.length > 0
      ? `${queueWhere} AND ${HAS_APPLY_READY_RESUME} AND j.id NOT IN (SELECT value FROM json_each(?))`
      : `${queueWhere} AND ${HAS_APPLY_READY_RESUME}`;
  const insertParams: SQLInputValue[] =
    excludedBlockedIds.length > 0
      ? [...params, JSON.stringify(excludedBlockedIds)]
      : params;
  const queuedInBulkFlag = isBulkWave ? 1 : 0;
  const quietNeedsYouFlag = quietNeedsYou ? 1 : 0;
  const result = sql(
    `INSERT INTO applications (job_id, mode, state, queued_at, updated_at, queued_in_bulk, quiet_needs_you, daily_run_owned, site_quota_paused)
           SELECT j.id, ?, 'queued', ?, ?, ?, ?,
             CASE
               WHEN ? = 1 AND ? = 1 AND EXISTS (
                 SELECT 1 FROM daily_run_shortlist d
                 WHERE d.job_id = j.id AND d.cycle_id IS NOT NULL
               ) THEN 1
               ELSE 0
             END,
             0
           FROM jobs j
           WHERE ${insertWhere}
           ON CONFLICT(job_id) DO UPDATE SET
             prior_verdict_json = CASE
               WHEN applications.site_quota_paused = 1 AND applications.attempt = 0
                 THEN applications.prior_verdict_json
               WHEN applications.posting_closed = 1
                 OR applications.disposition IS NOT NULL
                 OR COALESCE(trim(applications.error), '') <> ''
               THEN json_object(
                 'state', CASE
                   WHEN applications.posting_closed = 1 THEN 'closed'
                   WHEN applications.disposition = 'skipped' THEN 'skipped'
                   ELSE applications.state
                 END,
                 'postingClosed', applications.posting_closed = 1,
                 'disposition', applications.disposition,
                 'error', applications.error
               )
               ELSE applications.prior_verdict_json
             END,
             mode = excluded.mode, state = 'queued', queued_at = excluded.queued_at,
             updated_at = excluded.updated_at, error = NULL, disposition = NULL, posting_closed = 0,
             queued_in_bulk = excluded.queued_in_bulk,
             quiet_needs_you = excluded.quiet_needs_you,
             daily_run_owned = excluded.daily_run_owned,
             site_quota_paused = 0
           WHERE applications.state IN ('stopped', 'failed')
             AND applications.submitted_at IS NULL
             AND COALESCE(json_extract(applications.submission_outcome_json, '$.outcome'), 'not_submitted') <> 'outcome_uncertain' RETURNING id, job_id`,
  ).all(
    mode,
    now,
    now,
    queuedInBulkFlag,
    quietNeedsYouFlag,
    queuedInBulkFlag,
    quietNeedsYouFlag,
    ...insertParams,
  ) as {
    id: number;
    job_id: number;
  }[];
  for (const { id, job_id } of result) {
    sql(`UPDATE jobs SET fit_stale = 0 WHERE id = ? AND fit_stale <> 0`).run(
      job_id,
    );
    sql(
      `UPDATE tracker SET status = 'applying', status_at = ?, archived_at = NULL
             WHERE job_id = ? AND status IN ('withdrawn', 'not_sent') AND applied_at IS NULL`,
    ).run(now, job_id);
    if (instruction)
      sql(`INSERT INTO application_instructions (application_id, conversation_id, mode)
            VALUES (?, ?, ?) ON CONFLICT(application_id) DO UPDATE SET conversation_id = excluded.conversation_id, mode = excluded.mode`).run(
        id,
        instruction.conversationId,
        instruction.mode,
      );
    else
      sql("DELETE FROM application_instructions WHERE application_id = ?").run(
        id,
      );
  }
  return result;
}
