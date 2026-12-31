import {
  boardCheckTargets,
  type BoardCheckTarget,
} from "../job-sites/board-checks";

import type { JobStore } from "../shared/store";

type BoardCheckBoardStatus =
  | "available"
  | "signed_out"
  | "unavailable"
  | "failed";

export interface BoardCheckBoardRecord {
  host: string;
  boardUrl: string;
  historyUrl: string | null;
  status: BoardCheckBoardStatus | null;
  summaryLine: string | null;
  lastCheckedAt: number | null;
  nextCheckAt: number | null;
  signedOutAt: number | null;
  checkingStartedAt: number | null;
  matchedCount: number;
  changesCount: number;
  ambiguousCount: number;
  lastError: string | null;
}

interface RecordBoardCheckResultInput {
  host: string;
  boardUrl: string;
  historyUrl: string | null;
  status: BoardCheckBoardStatus;
  summaryLine: string;
  checkedAt: number;
  nextCheckAt: number;
  signedOutAt?: number | null;
  matchedCount?: number;
  changesCount?: number;
  ambiguousCount?: number;
  lastError?: string | null;
}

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
CREATE TABLE IF NOT EXISTS board_check_boards (
  host TEXT PRIMARY KEY,
  board_url TEXT NOT NULL,
  history_url TEXT,
  status TEXT CHECK (status IS NULL OR status IN ('available', 'signed_out', 'unavailable', 'failed')),
  summary_line TEXT,
  last_checked_at INTEGER,
  next_check_at INTEGER,
  signed_out_at INTEGER,
  checking_started_at INTEGER,
  matched_count INTEGER NOT NULL DEFAULT 0,
  changes_count INTEGER NOT NULL DEFAULT 0,
  ambiguous_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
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

interface RawBoardRow {
  host: string;
  board_url: string;
  history_url: string | null;
  status: BoardCheckBoardStatus | null;
  summary_line: string | null;
  last_checked_at: number | null;
  next_check_at: number | null;
  signed_out_at: number | null;
  checking_started_at: number | null;
  matched_count: number;
  changes_count: number;
  ambiguous_count: number;
  last_error: string | null;
}

function toBoardRecord(row: RawBoardRow): BoardCheckBoardRecord {
  return {
    host: row.host,
    boardUrl: row.board_url,
    historyUrl: row.history_url,
    status: row.status,
    summaryLine: row.summary_line,
    lastCheckedAt: row.last_checked_at,
    nextCheckAt: row.next_check_at,
    signedOutAt: row.signed_out_at,
    checkingStartedAt: row.checking_started_at,
    matchedCount: row.matched_count,
    changesCount: row.changes_count,
    ambiguousCount: row.ambiguous_count,
    lastError: row.last_error,
  };
}

function displayHostForBoard(boardUrl: string, fallbackHost: string): string {
  return URL.parse(boardUrl)?.hostname ?? fallbackHost;
}

export function isBoardTargetDue(
  target: Pick<
    BoardCheckTarget,
    | "signInState"
    | "lastVerifiedAt"
    | "profileSignedInAt"
    | "latestNativeSubmittedAt"
  >,
  record:
    | Pick<BoardCheckBoardRecord, "status" | "nextCheckAt" | "signedOutAt">
    | null
    | undefined,
  now: number,
): boolean {
  if (!record || record.nextCheckAt === null) return true;
  if (record.nextCheckAt <= now) return true;
  if (record.status === "signed_out") {
    const signedOutAt = record.signedOutAt ?? 0;
    if (
      target.signInState === "signed_in" &&
      target.lastVerifiedAt !== null &&
      target.lastVerifiedAt > signedOutAt
    ) {
      return true;
    }
    if (
      target.profileSignedInAt !== null &&
      target.profileSignedInAt > signedOutAt
    ) {
      return true;
    }
    if (
      target.latestNativeSubmittedAt !== null &&
      target.latestNativeSubmittedAt > signedOutAt
    ) {
      return true;
    }
  }
  return false;
}

export function createReplyScheduleStore(
  store: JobStore,
  source: "board" | "mailbox" = "mailbox",
) {
  const { sql } = store;
  const board = source === "board";
  const table = board ? "board_check_schedule" : "reply_check_schedule";

  function listBoards(): BoardCheckBoardRecord[] {
    const rows = sql(
      `SELECT host, board_url, history_url, status, summary_line,
              last_checked_at, next_check_at, signed_out_at, checking_started_at,
              matched_count, changes_count, ambiguous_count, last_error
         FROM board_check_boards
         ORDER BY host`,
    ).all() as unknown as RawBoardRow[];
    return rows.map(toBoardRecord);
  }

  function finish(at: number, next: number, success: boolean) {
    sql(
      `UPDATE ${table} SET
         next_check_at=?,
         last_checked_at=COALESCE(?,last_checked_at),
         last_failed_at=?
       WHERE id=1 AND enabled=1`,
    ).run(next, success ? at : null, success ? null : at);
  }

  function saveBoardSummary(summary: string) {
    sql(
      "UPDATE board_check_schedule SET summary=? WHERE id=1 AND enabled=1",
    ).run(summary);
  }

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
      store.transaction(() => {
        const result = sql(
          `INSERT INTO ${table}(id,enabled,next_check_at) VALUES(1,?,?)
           ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,
             next_check_at=excluded.next_check_at
           WHERE enabled<>excluded.enabled`,
        ).run(enabled ? 1 : 0, enabled ? now : null);
        if (board && result.changes > 0) {
          sql(
            "DELETE FROM board_check_boards WHERE last_checked_at IS NULL",
          ).run();
          if (enabled) {
            sql(
              "UPDATE board_check_boards SET next_check_at=?, checking_started_at=NULL",
            ).run(now);
          } else {
            sql("UPDATE board_check_boards SET checking_started_at=NULL").run();
          }
        }
      });
    },
    reviewBoardChanges(through: number) {
      sql(`UPDATE board_check_schedule SET reviewed_through=MAX(reviewed_through,?)
          WHERE id=1`).run(through);
    },
    saveBoardSummary,
    finish,
    listBoards,
    /** A new sign-in or native submission can make a backed-off board
     * due before the workspace timer. Preserve every other board's time. */
    advanceAfterBoardActivity(at: number): boolean {
      if (
        !board ||
        !sql(`SELECT 1 FROM board_check_schedule
          WHERE id=1 AND enabled=1 AND next_check_at>?
            AND EXISTS (SELECT 1 FROM board_check_boards
              WHERE status='signed_out' AND next_check_at>?)`).get(at, at)
      )
        return false;
      const signedOut = new Map(
        listBoards()
          .filter(
            (row) => row.status === "signed_out" && (row.nextCheckAt ?? 0) > at,
          )
          .map((row) => [row.host, row]),
      );
      const due = boardCheckTargets(store).some((target) => {
        const state = signedOut.get(target.host);
        return state && isBoardTargetDue(target, state, at);
      });
      if (!due) return false;
      return (
        sql(`UPDATE board_check_schedule SET next_check_at=?
        WHERE id=1 AND enabled=1 AND next_check_at>?`).run(at, at).changes > 0
      );
    },
    getBoard(host: string): BoardCheckBoardRecord | null {
      const row = sql(
        `SELECT host, board_url, history_url, status, summary_line,
                last_checked_at, next_check_at, signed_out_at, checking_started_at,
                matched_count, changes_count, ambiguous_count, last_error
           FROM board_check_boards
          WHERE host=?`,
      ).get(host) as unknown as RawBoardRow | undefined;
      return row ? toBoardRecord(row) : null;
    },
    beginBoardCheck(host: string, boardUrl: string, at: number) {
      sql(
        `INSERT INTO board_check_boards(host, board_url, checking_started_at)
         VALUES(?, ?, ?)
         ON CONFLICT(host) DO UPDATE SET
           board_url=excluded.board_url,
           checking_started_at=excluded.checking_started_at`,
      ).run(host, boardUrl, at);
    },
    clearBoardChecking(host: string) {
      store.transaction(() => {
        sql(
          "DELETE FROM board_check_boards WHERE host=? AND last_checked_at IS NULL",
        ).run(host);
        sql(
          "UPDATE board_check_boards SET checking_started_at=NULL WHERE host=?",
        ).run(host);
      });
    },
    recordBoardResult(input: RecordBoardCheckResultInput) {
      sql(
        `INSERT INTO board_check_boards(
           host, board_url, history_url, status, summary_line,
           last_checked_at, next_check_at, signed_out_at, checking_started_at,
           matched_count, changes_count, ambiguous_count, last_error
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)
         ON CONFLICT(host) DO UPDATE SET
           board_url=excluded.board_url,
           history_url=excluded.history_url,
           status=excluded.status,
           summary_line=excluded.summary_line,
           last_checked_at=excluded.last_checked_at,
           next_check_at=excluded.next_check_at,
           signed_out_at=excluded.signed_out_at,
           checking_started_at=NULL,
           matched_count=excluded.matched_count,
           changes_count=excluded.changes_count,
           ambiguous_count=excluded.ambiguous_count,
           last_error=excluded.last_error`,
      ).run(
        input.host,
        input.boardUrl,
        input.historyUrl,
        input.status,
        input.summaryLine,
        input.checkedAt,
        input.nextCheckAt,
        input.signedOutAt ?? null,
        input.matchedCount ?? 0,
        input.changesCount ?? 0,
        input.ambiguousCount ?? 0,
        input.lastError ?? null,
      );
    },
    reconcileInterruptedBoards(at: number, intervalMs: number): number {
      if (!board) return 0;
      return store.transaction(() => {
        const interrupted = sql(
          `SELECT host, board_url
             FROM board_check_boards
            WHERE checking_started_at IS NOT NULL`,
        ).all() as unknown as Array<{ host: string; board_url: string }>;
        if (!interrupted.length) return 0;
        const nextCheckAt = at + intervalMs;
        for (const row of interrupted) {
          const displayHost = displayHostForBoard(row.board_url, row.host);
          sql(
            `UPDATE board_check_boards
                SET status='failed',
                    summary_line=?,
                    last_checked_at=?,
                    next_check_at=?,
                    checking_started_at=NULL,
                    last_error='The previous board check stopped before finishing.'
              WHERE host=?`,
          ).run(`${displayHost} · check failed`, at, nextCheckAt, row.host);
        }
        const byHost = new Map(listBoards().map((row) => [row.host, row]));
        const targets = boardCheckTargets(store);
        const lines = targets
          .map((target) => byHost.get(target.host)?.summaryLine ?? null)
          .filter((line): line is string => Boolean(line));
        if (lines.length) saveBoardSummary(lines.join("\n"));
        if (targets.length) {
          let earliestNext: number | null = null;
          let allCovered = true;
          let allAvailable = true;
          for (const target of targets) {
            const state = byHost.get(target.host);
            if (
              !state ||
              isBoardTargetDue(target, state, at) ||
              state.nextCheckAt === null
            ) {
              allCovered = false;
              break;
            }
            if (state.status !== "available") allAvailable = false;
            earliestNext =
              earliestNext === null
                ? state.nextCheckAt
                : Math.min(earliestNext, state.nextCheckAt);
          }
          if (allCovered && earliestNext !== null) {
            finish(at, earliestNext, allAvailable);
          }
        }
        return interrupted.length;
      });
    },
  };
}
