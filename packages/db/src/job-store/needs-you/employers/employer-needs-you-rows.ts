import type { NeedsYouTask } from "@nestor/contracts";
import { liveApplicationWaitsOnItem } from "../../status/status";
import type { JobStore } from "../../shared/store";
import { normalizeEmployerKey } from "./employer-needs-you";

export interface OpenEmployerNeedsYouRow {
  taskId: number;
  kind: NeedsYouTask["kind"];
  prompt: string;
  siteOrigin: string | null;
  openedAt: string;
  parked: boolean;
  applicationId: number;
  jobId: number;
  company: string;
  employerKey: string;
}

const EMPLOYER_ROW_COLUMNS = `t.id AS task_id,
  t.kind,
  COALESCE(json_extract(n.question_context_json, '$.prompt'), t.prompt) AS prompt,
  COALESCE(json_extract(n.question_context_json, '$.siteOrigin'), t.site_origin) AS site_origin,
  t.opened_at,
  t.parked_at,
  a.id AS application_id,
  a.job_id,
  j.company`;

type EmployerRowRecord = {
  task_id: number;
  kind: NeedsYouTask["kind"];
  prompt: string;
  site_origin: string | null;
  opened_at: number;
  parked_at: number | null;
  application_id: number;
  job_id: number;
  company: string;
};

function toEmployerRows(rows: EmployerRowRecord[]): OpenEmployerNeedsYouRow[] {
  const result: OpenEmployerNeedsYouRow[] = [];
  for (const row of rows) {
    const employerKey = normalizeEmployerKey(row.company);
    if (!employerKey) continue;
    result.push({
      taskId: row.task_id,
      kind: row.kind,
      prompt: row.prompt,
      siteOrigin: row.site_origin,
      openedAt: new Date(row.opened_at).toISOString(),
      parked: row.parked_at !== null,
      applicationId: row.application_id,
      jobId: row.job_id,
      company: row.company.trim(),
      employerKey,
    });
  }
  return result;
}

/**
 * The open Needs you items a live application waits on, with its employer:
 * what Needs you lists and searches by employer. Items the person parked are
 * left out unless asked for. "Waits on" and "live" are the status rule's
 * (status.ts), the same as every other Needs you list.
 */
export function readOpenEmployerNeedsYouRows(
  store: Pick<JobStore, "sql">,
  options: { includeParked?: boolean } = {},
): OpenEmployerNeedsYouRow[] {
  return toEmployerRows(
    store
      .sql(
        `SELECT DISTINCT ${EMPLOYER_ROW_COLUMNS}
       FROM needs_you t
       JOIN application_needs_you n ON n.task_id = t.id
       JOIN applications a ON a.id = n.application_id
       JOIN jobs j ON j.id = a.job_id
       WHERE (+? = 1 OR t.parked_at IS NULL)
         AND ${liveApplicationWaitsOnItem("t")}
       ORDER BY t.id, a.id`,
      )
      .all(options.includeParked ? 1 : 0) as EmployerRowRecord[],
  );
}

/**
 * The open items that make bulk Apply skip an employer ("skip employers
 * that need you"), and that Shortlisted and Home subtract from what Apply
 * would take.
 *
 * This decides what Apply queues, so it is Apply's own test and is kept
 * exactly as it was. It is not the status rule and must not follow it: where
 * the two differ (an application on a listing since hidden as closed still
 * holds its employer back here), a screen may show less than this counts.
 * Changing what Apply picks up is its own decision, never a side effect of
 * what screens say.
 */
export function readEmployerRowsHoldingApply(
  store: Pick<JobStore, "sql">,
): OpenEmployerNeedsYouRow[] {
  return toEmployerRows(
    store
      .sql(
        `SELECT DISTINCT ${EMPLOYER_ROW_COLUMNS}
       FROM needs_you t
       JOIN application_needs_you n ON n.task_id = t.id
       JOIN applications a ON a.id = n.application_id AND a.attempt = n.attempt
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN tracker tr ON tr.job_id = a.job_id
       WHERE t.resolved_at IS NULL AND tr.archived_at IS NULL
         AND t.parked_at IS NULL
         AND a.posting_closed = 0
         AND (a.disposition IS NULL OR a.disposition = 'blocked')
         AND a.submitted_at IS NULL
         AND (
           a.state IN ('needs_you', 'failed')
           OR (t.kind <> 'question' AND a.state IN ('queued', 'running'))
         )
       ORDER BY t.id, a.id`,
      )
      .all() as EmployerRowRecord[],
  );
}
