import {
  type LiveHistoryQuery,
  type LiveReviewPage,
  LiveAssistantSettingsSchema,
  type LiveAssistantSettings,
  type LiveNote,
  type LiveSession,
  type LiveSessionRecord,
  type LiveSessionStatus,
  type LiveTranscriptLine,
  type LiveTurn,
} from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";
import { importLegacyLiveAssistant } from "./legacy-import";
import {
  lineValues,
  toLine,
  toNote,
  toSession,
  toTurn,
  turnValues,
  type Row,
} from "./rows";
import { historyQuery, pageBounds } from "./history";
import { prepChat } from "./prep-chat";
import { inTransaction, openLiveAssistantDatabase } from "./schema";

/**
 * Live Assistant's own SQLite file. Transcript lines and notes are only ever
 * appended; a turn is inserted once and finished once; a session row changes
 * its status, end time and optional job link. Summaries are replaceable.
 */
export interface LiveAssistantStore {
  readonly prepChat: ReturnType<typeof prepChat>;
  readSettings(): LiveAssistantSettings;
  writeSettings(settings: LiveAssistantSettings): void;
  insertSession(session: LiveSession): void;
  setSessionStatus(
    sessionId: string,
    status: LiveSessionStatus,
    endedAt: string | null,
  ): void;
  /** Marks every active or paused session interrupted (the app stopped mid-call). */
  interruptOpenSessions(at: string): number;
  appendLine(line: LiveTranscriptLine): void;
  insertTurn(turn: LiveTurn): void;
  finishTurn(turn: LiveTurn): void;
  appendNote(note: LiveNote): void;
  linkJob(id: string, job: LiveSession["job"]): void;
  saveSummary(id: string, text: string, error: string | null): void;
  getSession(sessionId: string): LiveSession | null;
  /** Newest first. */
  listSessions(query?: LiveHistoryQuery): LiveSession[];
  /** The last `lines` lines and `turns` turns, oldest first. */
  readTail(
    sessionId: string,
    limits: { lines: number; turns: number },
  ): Pick<LiveSessionRecord, "lines" | "turns">;
  readRecord(
    sessionId: string,
    page?: LiveReviewPage,
  ): LiveSessionRecord | null;
  deleteSession(sessionId: string): void;
  close(): void;
}

interface LiveAssistantStoreOptions {
  readonly filePath: string;
  /** The retired workspace file; imported once, never changed. */
  readonly legacyFilePath?: string | undefined;
}

const SESSION_SELECT = `SELECT s.*,
  (SELECT COUNT(*) FROM transcript_lines l WHERE l.session_id = s.id) AS line_count,
  (SELECT COUNT(*) FROM turns t WHERE t.session_id = s.id) AS turn_count
  FROM sessions s`;

function prepareStatements(database: DatabaseSync) {
  const sql = (query: string) => database.prepare(query);
  return {
    readSettings: sql("SELECT value FROM settings WHERE id = 1"),
    writeSettings: sql(
      "INSERT INTO settings (id, value) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET value = excluded.value",
    ),
    insertSession: sql(
      "INSERT INTO sessions (id, status, title, context, started_at, ended_at, job, interview) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ),
    linkJob: sql("UPDATE sessions SET job=? WHERE id=?"),
    setStatus: sql("UPDATE sessions SET status = ?, ended_at = ? WHERE id = ?"),
    interrupt: sql(
      "UPDATE sessions SET status = 'interrupted', ended_at = COALESCE(ended_at, ?) WHERE status IN ('active', 'paused')",
    ),
    appendLine: sql(
      "INSERT INTO transcript_lines VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ),
    insertTurn: sql(
      "INSERT INTO turns VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ),
    finishTurn: sql(
      "UPDATE turns SET answer = ?, status = ?, error = ?, first_token_ms = ?, total_ms = ? WHERE id = ?",
    ),
    summary: sql("SELECT body,error FROM summaries WHERE session_id=?"),
    saveSummary: sql(
      "INSERT INTO summaries VALUES (?,?,?) ON CONFLICT(session_id) DO UPDATE SET body=excluded.body,error=excluded.error",
    ),
    appendNote: sql("INSERT INTO notes VALUES (?, ?, ?, ?, ?)"),
    getSession: sql(`${SESSION_SELECT} WHERE s.id = ?`),

    tailLines: sql(
      "SELECT * FROM (SELECT * FROM transcript_lines WHERE session_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq",
    ),
    tailTurns: sql(
      "SELECT * FROM (SELECT * FROM turns WHERE session_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq",
    ),
    allLines: sql(
      "SELECT * FROM transcript_lines WHERE session_id = ? ORDER BY seq LIMIT ? OFFSET ?",
    ),
    allTurns: sql(
      "SELECT * FROM turns WHERE session_id = ? ORDER BY seq LIMIT ? OFFSET ?",
    ),
    allNotes: sql(
      "SELECT * FROM notes WHERE session_id = ? ORDER BY created_at",
    ),
    deleteSession: sql("DELETE FROM sessions WHERE id = ?"),
  };
}

function readSettings(row: Row | undefined): LiveAssistantSettings {
  const parsed = LiveAssistantSettingsSchema.safeParse(
    row ? (JSON.parse(String(row.value)) as unknown) : {},
  );
  return parsed.success ? parsed.data : LiveAssistantSettingsSchema.parse({});
}

function readSummary(saved: Row | undefined) {
  return saved
    ? {
        summary: {
          text: String(saved.body),
          error: saved.error === null ? null : String(saved.error),
          pending: false,
        },
      }
    : {};
}

export function createLiveAssistantStore(
  options: LiveAssistantStoreOptions,
): LiveAssistantStore {
  const database = openLiveAssistantDatabase(options.filePath);
  if (options.legacyFilePath)
    importLegacyLiveAssistant(database, options.legacyFilePath);
  const q = prepareStatements(database);
  const rows = (
    statement: { all(...args: Array<string | number>): unknown[] },
    ...args: Array<string | number>
  ) => statement.all(...args) as Row[];
  const getSession = (id: string) => {
    const row = q.getSession.get(id) as Row | undefined;
    return row ? toSession(row) : null;
  };
  return {
    prepChat: prepChat(database),
    readSettings: () => readSettings(q.readSettings.get() as Row | undefined),
    writeSettings: (settings) =>
      void q.writeSettings.run(JSON.stringify(settings)),
    insertSession: (s) =>
      void q.insertSession.run(
        s.id,
        s.status,
        s.title,
        s.context,
        s.startedAt,
        s.endedAt,
        s.job ? JSON.stringify(s.job) : null,
        s.interview ?? null,
      ),
    linkJob: (id, job) =>
      void q.linkJob.run(job ? JSON.stringify(job) : null, id),
    setSessionStatus: (id, status, endedAt) =>
      void q.setStatus.run(status, endedAt, id),
    interruptOpenSessions: (at) => Number(q.interrupt.run(at).changes),
    appendLine: (line) => void q.appendLine.run(...lineValues(line)),
    insertTurn: (turn) => void q.insertTurn.run(...turnValues(turn)),
    finishTurn: (t) =>
      void q.finishTurn.run(
        t.answer,
        t.status,
        t.error,
        t.firstTokenMs,
        t.totalMs,
        t.id,
      ),
    saveSummary: (id, text, error) => void q.saveSummary.run(id, text, error),
    appendNote: (n) =>
      void q.appendNote.run(n.id, n.sessionId, n.lineId, n.body, n.createdAt),
    getSession,
    listSessions: historyQuery(database, SESSION_SELECT),
    readTail: (id, limits) => ({
      lines: rows(q.tailLines, id, limits.lines).map(toLine),
      turns: rows(q.tailTurns, id, limits.turns).map(toTurn),
    }),
    readRecord: (id, page) => {
      return inTransaction(database, () => {
        const session = getSession(id);
        if (!session) return null;
        const lines = rows(q.allLines, id, ...pageBounds(page, "lines")).map(
          toLine,
        );
        const turns = rows(q.allTurns, id, ...pageBounds(page, "turns")).map(
          toTurn,
        );
        const saved = q.summary.get(id);
        return {
          ...readSummary(saved),
          session,
          lines,
          turns,
          notes: rows(q.allNotes, id).map(toNote),
        };
      });
    },
    deleteSession: (id) => void q.deleteSession.run(id),
    close: () => database.close(),
  };
}
