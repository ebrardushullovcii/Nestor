import { DatabaseSync } from "node:sqlite";
import type { AddedColumn } from "./tables/added-columns";

/** Closes `db` when `work` throws, so a failed open never leaks a handle. */
export function closingOnFailure<T>(db: DatabaseSync, work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (db.isOpen) {
      if (db.isTransaction) db.exec("ROLLBACK");
      db.close();
    }
    throw error;
  }
}

export function openDatabase(filePath: string): DatabaseSync {
  const db = new DatabaseSync(filePath);
  closingOnFailure(db, () =>
    db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA temp_store = MEMORY;
    PRAGMA busy_timeout = 5000;
    PRAGMA cache_size = -131072;
    PRAGMA mmap_size = 536870912;
  `),
  );
  return db;
}

export function readVersion(db: DatabaseSync): {
  version: number;
  empty: boolean;
} {
  const { user_version: version } = db.prepare("PRAGMA user_version").get() as {
    user_version: number;
  };
  const { n } = db.prepare("SELECT count(*) AS n FROM sqlite_master").get() as {
    n: number;
  };
  return { version, empty: n === 0 };
}

/**
 * Adds the listed columns a table doesn't have yet, keeping its rows. Tables
 * the file doesn't have yet are skipped: their `CREATE TABLE` brings them.
 * Returns the subset of columns actually added.
 */
export function addMissingColumns(
  db: DatabaseSync,
  columns: readonly AddedColumn[],
): AddedColumn[] {
  const added: AddedColumn[] = [];
  for (const entry of columns) {
    const { table, column, definition } = entry;
    const existing = db
      .prepare("SELECT name FROM pragma_table_info(?)")
      .all(table) as { name: string }[];
    if (existing.length === 0 || existing.some((row) => row.name === column))
      continue;
    db.exec(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${definition}`);
    added.push(entry);
  }
  return added;
}

export function tableHasRows(db: DatabaseSync, table: string): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get());
}
