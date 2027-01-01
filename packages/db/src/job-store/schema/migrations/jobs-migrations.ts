import type { DatabaseSync } from "node:sqlite";
import { JOBS_TABLE } from "../tables/jobs-schema";

/**
 * Idempotently widens `jobs.hide_owner` CHECK constraint on existing databases
 * to include `'ineligible_listing'`, preserving all rows, rowids and child
 * foreign keys inside a transaction. Indexes and triggers on `jobs` are
 * recreated by `JOB_STORE_SCHEMA`.
 */
export function migrateJobHideOwners(db: DatabaseSync): void {
  const table = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'jobs'",
    )
    .get() as { sql: string } | undefined;
  if (!table || table.sql.includes("'ineligible_listing'")) return;
  const ownTransaction = !db.isTransaction;
  if (ownTransaction) {
    db.exec("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE");
  }
  try {
    db.exec(JOBS_TABLE.replace("IF NOT EXISTS jobs", "jobs_expanded"));
    const targetColumns = new Set(
      (
        db
          .prepare("SELECT name FROM pragma_table_info('jobs_expanded')")
          .all() as { name: string }[]
      ).map((col) => col.name),
    );
    const sharedColumns = (
      db.prepare("SELECT name FROM pragma_table_info('jobs')").all() as {
        name: string;
      }[]
    )
      .map((col) => col.name)
      .filter((name) => targetColumns.has(name));
    const columnList = sharedColumns.join(", ");
    db.exec(`
      INSERT INTO jobs_expanded (${columnList}) SELECT ${columnList} FROM jobs;
      PRAGMA legacy_alter_table = ON;
      DROP TABLE jobs;
      ALTER TABLE jobs_expanded RENAME TO jobs;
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
