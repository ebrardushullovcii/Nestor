import type { BoardCheckTarget } from "../../job-sites/search/board-checks";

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

export interface RecordBoardCheckResultInput {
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

export interface RawBoardRow {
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

export function toBoardRecord(row: RawBoardRow): BoardCheckBoardRecord {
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

export function displayHostForBoard(
  boardUrl: string,
  fallbackHost: string,
): string {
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
