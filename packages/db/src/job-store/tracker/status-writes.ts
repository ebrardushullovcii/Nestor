import { TRACKER_STATUS_LABEL, type TrackerStatus } from "@nestor/contracts";
import { randomUUID } from "node:crypto";
import type { createRowUndo } from "../shared/row-undo";
import type { JobStore } from "../shared/store";
import type { createTrackerNotices } from "./notices";
import { DAY_MS } from "../shared/dates";

/** Moves applications between statuses. */
export function createTrackerStatusWrites(
  store: JobStore,
  {
    undo,
    invalidateEmployerFitsForJobs,
    changed,
  }: {
    undo: ReturnType<typeof createRowUndo>;
    invalidateEmployerFitsForJobs: ReturnType<
      typeof createTrackerNotices
    >["invalidateEmployerFitsForJobs"];
    changed: ReturnType<typeof createTrackerNotices>["changed"];
  },
) {
  const { sql } = store;

  const statusOfLabel = new Map(
    (Object.entries(TRACKER_STATUS_LABEL) as [TrackerStatus, string][]).map(
      ([status, label]) => [label, status],
    ),
  );

  const writeStatus = (jobId: number, status: TrackerStatus, at: number) => {
    sql(
      `UPDATE tracker
       SET status = ?, status_at = ?, status_change_id = ?,
           status_source = 'manual', status_reply_source = NULL, manual_status_at = ?
       WHERE job_id = ?`,
    ).run(status, at, randomUUID(), at, jobId);
    return Number(
      sql(
        "INSERT INTO tracker_events (job_id, kind, at, title, source) VALUES (?, 'status', ?, ?, 'manual')",
      ).run(jobId, at, TRACKER_STATUS_LABEL[status]).lastInsertRowid,
    );
  };

  /**
   * A reply or interview entry moves the status at the moment it is logged
   * (addEvent, a mailbox check): the status entry written at that same
   * moment belongs to it. Deleting the entry hands that status to the next
   * remaining entry that still supports it, or else withdraws it: its status
   * entry goes and the application returns to the status before it (Applied
   * when nothing earlier was logged). A status the person set themselves, or
   * any later change, is never touched. Undo restores all of it.
   */
  const settleStatusOfDeletedEvent = (
    change: ReturnType<typeof undo.begin>,
    event: { job_id: number; at: number },
  ) => {
    const row = sql(
      "SELECT status, status_at, applied_at FROM tracker WHERE job_id = ?",
    ).get(event.job_id) as
      | { status: TrackerStatus; status_at: number; applied_at: number | null }
      | undefined;
    const caused = sql(
      `SELECT id, at, title FROM tracker_events
       WHERE job_id = ? AND kind = 'status'
       ORDER BY at DESC, id DESC LIMIT 1`,
    ).get(event.job_id) as
      | { id: number; at: number; title: string }
      | undefined;
    if (
      !row ||
      !caused ||
      caused.at !== event.at ||
      row.status_at !== caused.at ||
      statusOfLabel.get(caused.title) !== row.status
    )
      return;
    // An interview status rests on an interview; any other on a reply, assessment or one.
    const supporting = sql(
      `SELECT at FROM tracker_events
       WHERE job_id = ? AND at >= ? AND (
         kind = 'interview'
         OR (kind IN ('assessment', 'reply') AND ? = 0)
       )
       ORDER BY at, id LIMIT 1`,
    ).get(event.job_id, caused.at, row.status === "interview" ? 1 : 0) as
      | { at: number }
      | undefined;
    if (supporting?.at === caused.at) return;
    change.capture({ table: "tracker", job_id: event.job_id });
    change.capture({ table: "tracker_events", id: caused.id });
    if (supporting) {
      sql("UPDATE tracker_events SET at = ? WHERE id = ?").run(
        supporting.at,
        caused.id,
      );
      sql(
        `UPDATE tracker
         SET status_at = ?,
             manual_status_at = CASE WHEN manual_status_at = ? THEN ? ELSE manual_status_at END
         WHERE job_id = ?`,
      ).run(supporting.at, caused.at, supporting.at, event.job_id);
      return;
    }
    sql("DELETE FROM tracker_events WHERE id = ?").run(caused.id);
    const before = sql(
      `SELECT at, title, source, reply_source FROM tracker_events
       WHERE job_id = ? AND kind = 'status' AND (at < ? OR (at = ? AND id < ?))
       ORDER BY at DESC, id DESC LIMIT 1`,
    ).get(event.job_id, caused.at, caused.at, caused.id) as
      | {
          at: number;
          title: string;
          source: "manual" | "mailbox";
          reply_source: string | null;
        }
      | undefined;
    const earlier = before && statusOfLabel.get(before.title);
    if (before && earlier) {
      sql(
        `UPDATE tracker
         SET status = ?, status_at = ?, status_change_id = ?, status_source = ?,
             status_reply_source = ?, manual_status_at = ?
         WHERE job_id = ?`,
      ).run(
        earlier,
        before.at,
        randomUUID(),
        before.source,
        before.source === "mailbox" ? before.reply_source : null,
        before.source === "manual" ? before.at : null,
        event.job_id,
      );
      return;
    }
    sql(
      `UPDATE tracker
       SET status = 'applied', status_at = ?, status_change_id = ?,
           status_source = ?, status_reply_source = NULL, manual_status_at = ?
       WHERE job_id = ?`,
    ).run(
      row.applied_at ?? caused.at,
      randomUUID(),
      row.applied_at === null ? "manual" : "apply",
      row.applied_at === null ? caused.at : null,
      event.job_id,
    );
  };

  return {
    writeStatus,
    settleStatusOfDeletedEvent,

    setStatus(ids: readonly number[], status: TrackerStatus) {
      return store.transaction(() => {
        const current = sql(
          `SELECT job_id, status, status_at FROM tracker
           WHERE job_id IN (SELECT value FROM json_each(?))
             AND status NOT IN ('applying', 'not_sent')
             AND archived_at IS NULL AND status <> ?`,
        ).all(JSON.stringify(ids), status) as {
          job_id: number;
          status: TrackerStatus;
          status_at: number;
        }[];
        const change = undo.begin();
        for (const row of current) {
          change.capture({ table: "tracker", job_id: row.job_id });
          const id = writeStatus(row.job_id, status, Date.now());
          change.capture({ table: "tracker_events", id }, null);
        }
        const receipt = change.finish();
        if (current.length) {
          const changedIds = current.map((row) => row.job_id);
          invalidateEmployerFitsForJobs(changedIds);
          changed(changedIds);
        }
        return { changed: current.length, ...receipt };
      });
    },

    /**
     * Moves silent `applied` applications to `no_reply` once they exceed the
     * configured `applicationCrm.noResponseAutomation.afterDays` window.
     * Keeps `manual_status_at = NULL` so any later employer reply automatically
     * reopens the application, skips rows with open next steps or unresolved
     * ambiguous replies, and records a reversible undo batch.
     */
    applyNoResponseAutomation(now = Date.now()) {
      return store.transaction(() => {
        const setting = sql(
          `SELECT application_crm_no_response_automation_enabled AS enabled,
                  application_crm_no_response_automation_after_days AS after_days
           FROM profile_settings WHERE id = 1`,
        ).get() as
          | { enabled: number | null; after_days: number | null }
          | undefined;
        if (
          !setting ||
          setting.enabled !== 1 ||
          !Number.isInteger(setting.after_days) ||
          (setting.after_days ?? 0) < 1
        ) {
          return { changed: 0, undoId: null, undoCount: 0 };
        }
        const cutoff = now - setting.after_days! * DAY_MS;
        const quiet = sql(
          `SELECT t.job_id FROM tracker t
           WHERE t.status = 'applied'
             AND t.archived_at IS NULL
             AND t.next_at IS NULL
             AND t.status_at <= ?
             AND COALESCE(t.applied_at, t.status_at) <= ?
             AND NOT EXISTS (
               SELECT 1 FROM tracker_reply_candidates c
               WHERE c.job_id = t.job_id
             )
             AND NOT EXISTS (
               SELECT 1 FROM applications a
               WHERE a.job_id = t.job_id
                 AND a.state IN ('queued', 'running', 'needs_you', 'ready', 'submitting', 'uncertain')
             )
           ORDER BY t.status_at ASC, t.job_id ASC`,
        ).all(cutoff, cutoff) as { job_id: number }[];
        if (!quiet.length) {
          return { changed: 0, undoId: null, undoCount: 0 };
        }
        const change = undo.begin();
        for (const row of quiet) {
          change.capture({ table: "tracker", job_id: row.job_id });
          sql(
            `UPDATE tracker
             SET status = 'no_reply', status_at = ?, status_change_id = ?,
                 status_source = 'apply', status_reply_source = NULL, manual_status_at = NULL
             WHERE job_id = ?`,
          ).run(now, randomUUID(), row.job_id);
          const eventId = Number(
            sql(
              `INSERT INTO tracker_events (job_id, kind, at, title, source)
               VALUES (?, 'status', ?, ?, 'manual')`,
            ).run(row.job_id, now, TRACKER_STATUS_LABEL.no_reply)
              .lastInsertRowid,
          );
          change.capture({ table: "tracker_events", id: eventId }, null);
        }
        const receipt = change.finish();
        const changedIds = quiet.map((row) => row.job_id);
        invalidateEmployerFitsForJobs(changedIds);
        changed(changedIds);
        return { changed: quiet.length, ...receipt };
      });
    },
  };
}
