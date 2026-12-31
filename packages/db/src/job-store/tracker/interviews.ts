import {
  CLOSED_TRACKER_STATUSES,
  type LiveInterviewEntry,
} from "@nestor/contracts";

import type { JobStore } from "../shared/store";
import { toIso } from "../shared/to-iso";

/** tracker.next_at also includes reminders. Read the interview rounds themselves. */
export function readInterviews(store: JobStore): LiveInterviewEntry[] {
  const rows = store
    .sql(
      `
    WITH candidates AS (
      SELECT job_id FROM tracker WHERE status = 'interview'
      UNION
      SELECT job_id FROM tracker_events WHERE kind = 'interview' AND done_at IS NULL
    ), rounds AS (
      SELECT c.job_id, e.id AS event_id, e.title AS round, e.due_at, e.place, t.status_at, 0 AS done
      FROM candidates c JOIN tracker t ON t.job_id = c.job_id
      LEFT JOIN tracker_events e ON e.job_id = c.job_id AND e.kind = 'interview' AND e.done_at IS NULL
      WHERE t.archived_at IS NULL AND t.status NOT IN (SELECT value FROM json_each(?))
      UNION ALL
      SELECT e.job_id, e.id, e.title, e.due_at, e.place, t.status_at, 1
      FROM tracker_events e JOIN tracker t ON t.job_id = e.job_id
      WHERE e.kind = 'interview' AND e.done_at IS NOT NULL AND e.due_at IS NOT NULL
        AND e.event_status IS NOT 'cancelled' AND t.archived_at IS NULL
    )
    SELECT j.id, j.company, j.title, r.event_id, r.round, r.due_at, r.place, r.done
    FROM rounds r JOIN jobs j ON j.id = r.job_id
    ORDER BY r.due_at ASC NULLS LAST, r.status_at DESC, j.id, r.event_id
  `,
    )
    .all(JSON.stringify(CLOSED_TRACKER_STATUSES)) as {
    id: number;
    company: string;
    title: string;
    event_id: number | null;
    round: string | null;
    due_at: number | null;
    place: string | null;
    done: number;
  }[];
  return rows.map((row) => ({
    job: { id: row.id, company: row.company, title: row.title },
    eventId: row.event_id,
    round: row.round,
    place: row.place,
    dueAt: row.due_at === null ? null : toIso(row.due_at),
    done: !!row.done,
  }));
}
