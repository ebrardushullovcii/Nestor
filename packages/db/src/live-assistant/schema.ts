import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dropOldBackup, keepBackup } from "./backup";

/** Bump with a new step in MIGRATIONS; never edit a shipped step. */
const MIGRATIONS: readonly string[] = [
  `CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL);
   CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE sessions (
     id TEXT PRIMARY KEY, status TEXT NOT NULL, title TEXT NOT NULL,
     context TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT
   );
   CREATE TABLE transcript_lines (
     id TEXT PRIMARY KEY,
     session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
     seq INTEGER NOT NULL, speaker TEXT NOT NULL, text TEXT NOT NULL,
     started_at TEXT NOT NULL, ended_at TEXT NOT NULL,
     engine TEXT NOT NULL, engine_ms INTEGER NOT NULL,
     UNIQUE (session_id, seq)
   );
   CREATE TABLE turns (
     id TEXT PRIMARY KEY,
     session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
     seq INTEGER NOT NULL, trigger TEXT NOT NULL, question TEXT NOT NULL,
     attachments TEXT NOT NULL, answer TEXT NOT NULL, status TEXT NOT NULL,
     error TEXT, model TEXT NOT NULL, reasoning_effort TEXT NOT NULL,
     created_at TEXT NOT NULL, first_token_ms INTEGER, total_ms INTEGER,
     UNIQUE (session_id, seq)
   );
   CREATE TABLE notes (
     id TEXT PRIMARY KEY,
     session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
     line_id TEXT, body TEXT NOT NULL, created_at TEXT NOT NULL
   );
   CREATE INDEX notes_session ON notes (session_id, created_at);
   CREATE INDEX sessions_started ON sessions (started_at);`,
  `ALTER TABLE turns ADD COLUMN heard TEXT;
   ALTER TABLE turns ADD COLUMN sent_as TEXT;`,
  `ALTER TABLE sessions ADD COLUMN job TEXT;
   CREATE TABLE summaries (
     session_id TEXT PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
     body TEXT NOT NULL, error TEXT
   );`,
  `ALTER TABLE sessions ADD COLUMN interview TEXT;`,
  `CREATE TABLE prep_turns (
     id INTEGER PRIMARY KEY, job_key TEXT NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL
   );
   CREATE INDEX prep_turns_job ON prep_turns(job_key, id);`,
  `ALTER TABLE sessions ADD COLUMN round_key TEXT;
   CREATE INDEX completed_rounds ON sessions(round_key) WHERE ended_at IS NOT NULL AND round_key IS NOT NULL;`,
  `CREATE INDEX sessions_job_history ON sessions (
    json_extract(job,'$.id'), started_at DESC, id DESC
  ) WHERE ended_at IS NOT NULL;`,
  `ALTER TABLE transcript_lines ADD COLUMN utterance_id TEXT;
   ALTER TABLE turns ADD COLUMN utterance_id TEXT;`,
  `ALTER TABLE transcript_lines ADD COLUMN speaker_name TEXT;`,
  `CREATE INDEX transcript_remote ON transcript_lines(session_id, seq) WHERE speaker = 'them';`,
  `CREATE TABLE interview_reflections (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    goal TEXT NOT NULL, result TEXT NOT NULL
  );`,
  `CREATE TABLE follow_ups (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    body TEXT NOT NULL
  );`,
  `ALTER TABLE turns ADD COLUMN missing_picture TEXT;`,
  `ALTER TABLE turns ADD COLUMN is_update INTEGER;`,
  `ALTER TABLE prep_turns ADD COLUMN stopped INTEGER;`,
  `ALTER TABLE turns ADD COLUMN files TEXT;`,
  `CREATE TABLE call_reviews (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    body TEXT NOT NULL, error TEXT
  );
  CREATE TABLE call_pictures (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    turn_id TEXT NOT NULL, name TEXT NOT NULL, mime_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL, created_at TEXT NOT NULL,
    kept INTEGER NOT NULL DEFAULT 0, shows TEXT NOT NULL DEFAULT '',
    gone INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX call_pictures_session ON call_pictures (session_id, created_at);`,
  `ALTER TABLE sessions ADD COLUMN sources TEXT;`,
  `CREATE TABLE speech_terms (
    turn_id TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE,
    term TEXT NOT NULL
  );`,
  `ALTER TABLE transcript_lines ADD COLUMN timing TEXT;`,
];

/** All steps or none: a stopped update leaves the file as it was. */
function migrate(database: DatabaseSync, filePath: string): void {
  const row = database.prepare("PRAGMA user_version").get();
  const version = Number(row?.user_version ?? 0);
  if (version >= MIGRATIONS.length) return dropOldBackup(filePath);
  if (version > 0) keepBackup(database, filePath);
  inTransaction(database, () => {
    for (const step of MIGRATIONS.slice(version)) database.exec(step);
    database.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  });
}

/** Opens (and creates or migrates) the private Live Assistant database. */
export function openLiveAssistantDatabase(filePath: string): DatabaseSync {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const database = new DatabaseSync(filePath, { timeout: 5_000 });
  try {
    if (process.platform !== "win32") chmodSync(filePath, 0o600);
    database.exec(
      "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;",
    );
    migrate(database, filePath);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

/** Runs `operation` in one write transaction. */
export function inTransaction<T>(
  database: DatabaseSync,
  operation: () => T,
): T {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

/** One state of the file for several reads, also while another program writes. */
export function readTogether<T>(database: DatabaseSync, read: () => T): T {
  database.exec("BEGIN");
  try {
    return read();
  } finally {
    database.exec("COMMIT");
  }
}
