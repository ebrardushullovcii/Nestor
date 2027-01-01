import type { DatabaseSync } from "node:sqlite";
import {
  TRACKER_TABLE,
  TRACKER_EVENTS_TABLE,
  TRACKER_EVENTS_INDEXES,
  TRACKER_REPLY_AMBIGUOUS_TABLE,
  TRACKER_REPLY_ASSIGNED_UNDO_TABLE,
} from "../tables/tracker-schema";

/**
 * Idempotently widens `tracker.status` CHECK constraint on existing databases
 * to include `'not_sent'`, preserving all rows inside a transaction. Indexes,
 * triggers and `tracker_counts` are recreated/resynced by `JOB_STORE_SCHEMA`.
 */
export function migrateTrackerStatuses(db: DatabaseSync): void {
  const table = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tracker'",
    )
    .get() as { sql: string } | undefined;
  if (!table || table.sql.includes("'not_sent'")) return;
  const ownTransaction = !db.isTransaction;
  if (ownTransaction) {
    db.exec("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE");
  }
  try {
    const existingColumns = new Set(
      (
        db.prepare("SELECT name FROM pragma_table_info('tracker')").all() as {
          name: string;
        }[]
      ).map((col) => col.name),
    );
    const hasArchivedAt = existingColumns.has("archived_at");
    const columns = hasArchivedAt
      ? "job_id, status, status_at, status_change_id, applied_at, next_at, next_title, archived_at"
      : "job_id, status, status_at, status_change_id, applied_at, next_at, next_title";
    db.exec(`
      ${TRACKER_TABLE.replace("IF NOT EXISTS tracker", "tracker_expanded")}
      INSERT INTO tracker_expanded (${columns}) SELECT ${columns} FROM tracker;
      PRAGMA legacy_alter_table = ON;
      DROP TABLE tracker;
      ALTER TABLE tracker_expanded RENAME TO tracker;
      PRAGMA legacy_alter_table = OFF;
    `);
    if (ownTransaction) {
      db.exec("COMMIT; PRAGMA foreign_keys = ON");
    }
  } catch (error) {
    if (ownTransaction) {
      if (db.isTransaction) db.exec("ROLLBACK");
      db.exec("PRAGMA foreign_keys = ON");
    }
    throw error;
  }
}

/**
 * Idempotently widens `tracker_events.kind` CHECK constraint on existing
 * databases to include `'assessment'` and adds Schedule columns while
 * preserving exact row IDs, `sqlite_sequence`, and all 5 indexes.
 */
export function migrateTrackerEventsForAssessments(db: DatabaseSync): void {
  const table = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tracker_events'",
    )
    .get() as { sql: string } | undefined;
  if (!table || table.sql.includes("'assessment'")) return;
  const ownTransaction = !db.isTransaction;
  if (ownTransaction) {
    db.exec("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE");
  }
  try {
    db.exec(
      TRACKER_EVENTS_TABLE.replace(
        "IF NOT EXISTS tracker_events",
        "tracker_events_new",
      ),
    );
    const prevSeqRow = db
      .prepare("SELECT seq FROM sqlite_sequence WHERE name = 'tracker_events'")
      .get() as { seq: number } | undefined;
    const targetColumns = new Set(
      (
        db
          .prepare("SELECT name FROM pragma_table_info('tracker_events_new')")
          .all() as { name: string }[]
      ).map((col) => col.name),
    );
    const sharedColumns = (
      db
        .prepare("SELECT name FROM pragma_table_info('tracker_events')")
        .all() as { name: string }[]
    )
      .map((col) => col.name)
      .filter((name) => targetColumns.has(name));
    const columnList = sharedColumns.join(", ");
    db.exec(`
      INSERT INTO tracker_events_new (${columnList}) SELECT ${columnList} FROM tracker_events;
      PRAGMA legacy_alter_table = ON;
      DROP TABLE tracker_events;
      ALTER TABLE tracker_events_new RENAME TO tracker_events;
      PRAGMA legacy_alter_table = OFF;
    `);
    db.exec("DELETE FROM sqlite_sequence WHERE name = 'tracker_events_new'");
    if (prevSeqRow) {
      const currentSeqRow = db
        .prepare(
          "SELECT seq FROM sqlite_sequence WHERE name = 'tracker_events'",
        )
        .get() as { seq: number } | undefined;
      if (currentSeqRow) {
        if (currentSeqRow.seq < prevSeqRow.seq) {
          db.prepare(
            "UPDATE sqlite_sequence SET seq = ? WHERE name = 'tracker_events'",
          ).run(prevSeqRow.seq);
        }
      } else {
        db.prepare(
          "INSERT INTO sqlite_sequence (name, seq) VALUES ('tracker_events', ?)",
        ).run(prevSeqRow.seq);
      }
    }
    db.exec(TRACKER_EVENTS_INDEXES);
    if (ownTransaction) {
      db.exec("COMMIT; PRAGMA foreign_keys = ON");
    }
  } catch (error) {
    if (ownTransaction) {
      if (db.isTransaction) db.exec("ROLLBACK");
      db.exec("PRAGMA foreign_keys = ON");
    }
    throw error;
  }
}

function rebuildTablePreservingRows(
  db: DatabaseSync,
  tableName: string,
  createSql: string,
): void {
  const tempName = `${tableName}_new`;
  db.exec(createSql.replace(`IF NOT EXISTS ${tableName}`, tempName));
  const targetColumns = new Set(
    (
      db.prepare(`SELECT name FROM pragma_table_info('${tempName}')`).all() as {
        name: string;
      }[]
    ).map((col) => col.name),
  );
  const sharedColumns = (
    db.prepare(`SELECT name FROM pragma_table_info('${tableName}')`).all() as {
      name: string;
    }[]
  )
    .map((col) => col.name)
    .filter((name) => targetColumns.has(name));
  const columnList = sharedColumns.join(", ");
  db.exec(`
    INSERT INTO ${tempName} (${columnList}) SELECT ${columnList} FROM ${tableName};
    PRAGMA legacy_alter_table = ON;
    DROP TABLE ${tableName};
    ALTER TABLE ${tempName} RENAME TO ${tableName};
    PRAGMA legacy_alter_table = OFF;
  `);
}

/**
 * Idempotently widens `tracker_reply_ambiguous.outcome` and
 * `tracker_reply_assigned_undo.outcome` CHECK constraints on existing
 * databases to include `'assessment_completed'` and adds `keep_current_status`.
 */
export function migrateTrackerReplyTablesForAssessmentCompleted(
  db: DatabaseSync,
): void {
  const targets: readonly [string, string][] = [
    ["tracker_reply_ambiguous", TRACKER_REPLY_AMBIGUOUS_TABLE],
    ["tracker_reply_assigned_undo", TRACKER_REPLY_ASSIGNED_UNDO_TABLE],
  ];
  const pending = targets.filter(([name]) => {
    const row = db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(name) as { sql: string } | undefined;
    return Boolean(row && !row.sql.includes("'assessment_completed'"));
  });
  if (pending.length === 0) return;
  const ownTransaction = !db.isTransaction;
  if (ownTransaction) {
    db.exec("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE");
  }
  try {
    for (const [name, createSql] of pending) {
      rebuildTablePreservingRows(db, name, createSql);
    }
    if (ownTransaction) {
      db.exec("COMMIT; PRAGMA foreign_keys = ON");
    }
  } catch (error) {
    if (ownTransaction) {
      if (db.isTransaction) db.exec("ROLLBACK");
      db.exec("PRAGMA foreign_keys = ON");
    }
    throw error;
  }
}
