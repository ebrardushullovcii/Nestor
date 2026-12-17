import {
  CLOSED_TRACKER_STATUSES,
  type LiveInterviewEntry,
} from "@nestor/contracts";
import type { JobStore } from "./job-store";
import { toIso } from "./job-list";

/** tracker.next_at also includes reminders. Read the interview rounds themselves. */
export function readInterviews(store: JobStore): LiveInterviewEntry[] {
  const rows = store
    .sql(
      `
    WITH candidates AS (
      SELECT job_id FROM tracker WHERE status = 'interview'
      UNION
      SELECT job_id FROM tracker_events WHERE kind = 'interview' AND done_at IS NULL
    )
    SELECT j.id, j.company, j.title, e.id AS event_id, e.title AS round, e.due_at, e.place
    FROM candidates c JOIN tracker t ON t.job_id = c.job_id
    JOIN jobs j ON j.id = c.job_id
    LEFT JOIN tracker_events e ON e.job_id = c.job_id AND e.kind = 'interview' AND e.done_at IS NULL
    WHERE t.archived_at IS NULL AND t.status NOT IN (SELECT value FROM json_each(?))
    ORDER BY e.due_at ASC NULLS LAST, t.status_at DESC, j.id, e.id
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
  }[];
  return rows.map(({ id, company, title, event_id, round, due_at, place }) => ({
    job: { id, company, title },
    eventId: event_id,
    round,
    place,
    dueAt: due_at === null ? null : toIso(due_at),
  }));
}
