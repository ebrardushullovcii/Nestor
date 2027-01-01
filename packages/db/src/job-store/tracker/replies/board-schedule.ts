import { boardCheckTargets } from "../../job-sites/search/board-checks";
import type { JobStore } from "../../shared/store";
import {
  type BoardCheckBoardRecord,
  type RecordBoardCheckResultInput,
  type RawBoardRow,
  toBoardRecord,
  displayHostForBoard,
  isBoardTargetDue,
} from "./board-schedule-rows";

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
