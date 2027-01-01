import type { Statements } from "../../shared/statements";

/** A single atomic search observation. Keep any recorded closure intact. */
export function markVerifiedOpen(
  sql: Statements,
  ids: readonly number[],
  observedAt: number,
): void {
  if (!ids.length) return;
  sql(`UPDATE jobs
    SET verified_open_at = ?
    WHERE id IN (SELECT value FROM json_each(?))
      AND stage = 'found'
      AND hide_owner IS NULL
      AND (stage_note IS NULL OR stage_note NOT LIKE 'Closed:%')
      AND NOT EXISTS (
        SELECT 1 FROM applications a
        WHERE a.job_id = jobs.id
          AND (a.posting_closed = 1 OR a.error LIKE 'The posting is closed:%')
      )
      AND NOT EXISTS (
        SELECT 1 FROM resumes r
        WHERE r.job_id = jobs.id
          AND r.state = 'failed'
          AND r.error LIKE '%The posting is closed:%'
      )`).run(observedAt, JSON.stringify(ids));
}
