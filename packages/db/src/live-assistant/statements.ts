import type { DatabaseSync } from "node:sqlite";

export const SESSION_SELECT = `SELECT s.*,
  (SELECT COUNT(*) FROM transcript_lines l WHERE l.session_id = s.id) AS line_count,
  (SELECT COUNT(*) FROM turns t WHERE t.session_id = s.id) AS turn_count
  FROM sessions s`;

export function prepareStatements(database: DatabaseSync) {
  const sql = (query: string) => database.prepare(query);
  return {
    rememberSpeechTerm: sql(
      "INSERT OR REPLACE INTO speech_terms (turn_id, term) VALUES (?, ?)",
    ),
    recentSpeechTerms: sql(
      "SELECT term FROM speech_terms ORDER BY rowid DESC LIMIT 32",
    ),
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
    linkJob: sql("UPDATE sessions SET job=?, round_key=? WHERE id=?"),
    setStatus: sql("UPDATE sessions SET status = ?, ended_at = ? WHERE id = ?"),
    interrupt: sql(
      "UPDATE sessions SET status = 'interrupted', ended_at = COALESCE(ended_at, ?) WHERE status IN ('active', 'paused')",
    ),
    appendLine: sql(
      "INSERT INTO transcript_lines VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ),
    insertTurn: sql(
      // An answer can take the place of one that began on half a question.
      "INSERT OR REPLACE INTO turns VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ),
    finishTurn: sql(
      "UPDATE turns SET question = ?, answer = ?, status = ?, error = ?, first_token_ms = ?, total_ms = ? WHERE id = ?",
    ),
    summary: sql("SELECT body,error FROM summaries WHERE session_id=?"),
    saveSummary: sql(
      "INSERT INTO summaries VALUES (?,?,?) ON CONFLICT(session_id) DO UPDATE SET body=excluded.body,error=excluded.error",
    ),
    appendNote: sql("INSERT INTO notes VALUES (?, ?, ?, ?, ?)"),
    getSession: sql(`${SESSION_SELECT} WHERE s.id = ?`),

    allLines: sql(
      "SELECT * FROM transcript_lines WHERE session_id = ? ORDER BY seq",
    ),
    allTurns: sql("SELECT * FROM turns WHERE session_id = ? ORDER BY seq"),
    allNotes: sql(
      "SELECT * FROM notes WHERE session_id = ? ORDER BY created_at",
    ),
    deleteSession: sql("DELETE FROM sessions WHERE id = ?"),
  };
}
