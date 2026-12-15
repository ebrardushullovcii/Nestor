import type { JobStore } from "./job-store";

// A workspace has no automatic mailbox access until the person enables it.
// Store timing only. Mail content and browser credentials do not belong here.
export const REPLY_SCHEDULE_SCHEMA = `
CREATE TABLE IF NOT EXISTS reply_check_schedule (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  next_check_at INTEGER,
  last_checked_at INTEGER,
  last_failed_at INTEGER
);
CREATE TABLE IF NOT EXISTS board_check_schedule (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  next_check_at INTEGER,
  last_checked_at INTEGER,
  last_failed_at INTEGER,
  summary TEXT,
  reviewed_through INTEGER NOT NULL DEFAULT 0
);
-- The existing Undo journal owns the edits. Keep only the job and disposition
-- here so a later check cannot hide a change or copy mailbox content.
CREATE TABLE IF NOT EXISTS tracker_reply_changes (
  undo_id INTEGER NOT NULL REFERENCES tracker_undo(id) ON DELETE CASCADE,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  status_before TEXT NOT NULL,
  status_after TEXT NOT NULL,
  outcome TEXT NOT NULL,
  automatic INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'mailbox' CHECK (source IN ('mailbox', 'board')),
  assigned INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (undo_id, job_id)
) WITHOUT ROWID;
`;

export function createReplyScheduleStore(
  { sql }: JobStore,
  source: "board" | "mailbox" = "mailbox",
) {
  const board = source === "board";
  const table = board ? "board_check_schedule" : "reply_check_schedule";
  return {
    read() {
      const row = sql(
        `SELECT enabled,next_check_at,last_checked_at,last_failed_at${board ? ",summary" : ""} FROM ${table} WHERE id=1`,
      ).get();
      return {
        ...(board
          ? {
              boardSummary: (row?.summary ?? null) as string | null,
              boardChanges:
                sql(`SELECT COUNT(*) AS count, COALESCE(MAX(undo_id),0) AS through
            FROM tracker_reply_changes WHERE source='board' AND undo_id>
            COALESCE((SELECT reviewed_through FROM board_check_schedule WHERE id=1),0)`).get() as {
                  count: number;
                  through: number;
                },
            }
          : {}),
        enabled: row?.enabled === 1,
        nextCheckAt: (row?.next_check_at ?? null) as number | null,
        lastCheckedAt: (row?.last_checked_at ?? null) as number | null,
        lastFailedAt: (row?.last_failed_at ?? null) as number | null,
      };
    },
    setEnabled(enabled: boolean, now: number) {
      sql(
        `INSERT INTO ${table}(id,enabled,next_check_at) VALUES(1,?,?)
         ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,
           next_check_at=excluded.next_check_at
         WHERE enabled<>excluded.enabled`,
      ).run(enabled ? 1 : 0, enabled ? now : null);
    },
    reviewBoardChanges(through: number) {
      sql(`UPDATE board_check_schedule SET reviewed_through=MAX(reviewed_through,?)
          WHERE id=1`).run(through);
    },
    saveBoardSummary(summary: string) {
      sql(
        "UPDATE board_check_schedule SET summary=? WHERE id=1 AND enabled=1",
      ).run(summary);
    },
    finish(at: number, next: number, success: boolean) {
      sql(
        `UPDATE ${table} SET
           next_check_at=?,
           last_checked_at=COALESCE(?,last_checked_at),
           last_failed_at=?
         WHERE id=1 AND enabled=1`,
      ).run(next, success ? at : null, success ? null : at);
    },
  };
}
