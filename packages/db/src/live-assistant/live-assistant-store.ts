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
  readSummary,
  toLine,
  toNote,
  toTurn,
  turnValues,
  type Row,
} from "./rows";
import { historyQuery, pageBounds, previousSummaries } from "./history";
import { contextBatch, tailQuery } from "./context-batch";
import { interviewReview, lookupSession } from "./call-reflections";
import { callPrep, prepChat } from "./prep-chat";
import { callOverview } from "./call-overview";
import { inTransaction, openLiveAssistantDatabase } from "./schema";

/**
 * Live Assistant's own SQLite file. Transcript lines and notes are only ever
 * appended; a turn is inserted once and finished once; a session row changes
 * its status, end time and optional job link. Summaries are replaceable.
 */
export interface LiveAssistantStore {
  readonly interviews: ReturnType<typeof interviewReview>;
  readonly previousSummaries: ReturnType<typeof previousSummaries>;
  readonly contextBatch: ReturnType<typeof contextBatch>;
  readonly prepChat: ReturnType<typeof prepChat>;
  readonly overview: ReturnType<typeof callOverview>;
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
  completedRounds(): Set<string>;
  listSessions(query?: LiveHistoryQuery): LiveSession[];
  /** The last `lines` lines and `turns` turns, oldest first. */
  readonly readTail: ReturnType<typeof tailQuery>;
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
      "INSERT INTO sessions (id, status, title, context, started_at, ended_at, job, interview, round_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ),
    completed: sql(
      "SELECT round_key FROM sessions WHERE status='ended' AND ended_at IS NOT NULL AND round_key IS NOT NULL",
    ),
    linkJob: sql("UPDATE sessions SET job=?, round_key=NULL WHERE id=?"),
    setStatus: sql("UPDATE sessions SET status = ?, ended_at = ? WHERE id = ?"),
    interrupt: sql(
      "UPDATE sessions SET status = 'interrupted', ended_at = COALESCE(ended_at, ?) WHERE status IN ('active', 'paused')",
    ),
    appendLine: sql(
      "INSERT INTO transcript_lines VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ),
    insertTurn: sql(
      // An answer can take the place of one that began on half a question.
      "INSERT OR REPLACE INTO turns VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
  const raw = row ? (JSON.parse(String(row.value)) as unknown) : {};
  const parsed = LiveAssistantSettingsSchema.safeParse(raw);
  if (!parsed.success) return LiveAssistantSettingsSchema.parse({});
  // Older installs shared the summary route. Keep an opted-in call on its
  // existing provider. An explicit null always means inherit Chat.
  const { autoCompact, answer } = parsed.data;
  if (autoCompact && answer.summary && !hasCompactionSetting(raw))
    answer.compaction = { ...answer.summary };
  return parsed.data;
}

function hasCompactionSetting(raw: unknown) {
  return (
    !!raw &&
    typeof raw === "object" &&
    "answer" in raw &&
    !!raw.answer &&
    typeof raw.answer === "object" &&
    "compaction" in raw.answer
  );
}

const rows = (
  statement: { all(...args: Array<string | number>): unknown[] },
  ...args: Array<string | number>
) => statement.all(...args) as Row[];

const recordPage = (
  q: ReturnType<typeof prepareStatements>,
  id: string,
  page: Parameters<typeof pageBounds>[0],
) => ({
  lines: rows(q.allLines, id, ...pageBounds(page, "lines")).map(toLine),
  turns: rows(q.allTurns, id, ...pageBounds(page, "turns")).map(toTurn),
});

export function createLiveAssistantStore(
  options: LiveAssistantStoreOptions,
): LiveAssistantStore {
  const database = openLiveAssistantDatabase(options.filePath);
  if (options.legacyFilePath)
    importLegacyLiveAssistant(database, options.legacyFilePath);
  const q = prepareStatements(database);
  const interviews = interviewReview(database);
  const getSession = lookupSession(q.getSession);
  const prep = prepChat(database);
  return {
    interviews,
    previousSummaries: previousSummaries(database),
    prepChat: prep,
    overview: callOverview(database, SESSION_SELECT),
    contextBatch: contextBatch(database),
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
        s.roundKey ?? null,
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
    completedRounds: () =>
      new Set(rows(q.completed).map((row) => String(row.round_key))),
    listSessions: historyQuery(database, SESSION_SELECT),
    readTail: tailQuery(database),
    readRecord: (id, page) => {
      return inTransaction(database, () => {
        const session = getSession(id);
        if (!session) return null;
        return {
          ...readSummary(q.summary.get(id)),
          ...interviews.afterwards(id),
          session,
          ...recordPage(q, id, page),
          notes: rows(q.allNotes, id).map(toNote),
        };
      });
    },
    deleteSession: (id) => {
      prep.clear(callPrep(id));
      q.deleteSession.run(id);
    },
    close: () => database.close(),
  };
}
