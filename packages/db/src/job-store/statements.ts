import type { DatabaseSync, StatementSync } from "node:sqlite";

/** Prepares each SQL text once and hands back the same statement after. */
export type Statements = (sql: string) => StatementSync;

export function createStatements(db: DatabaseSync): Statements {
  const cache = new Map<string, StatementSync>();
  return (sql) => {
    let statement = cache.get(sql);
    if (!statement) {
      statement = db.prepare(sql);
      cache.set(sql, statement);
    }
    return statement;
  };
}

/**
 * Binds a statement's values without letting SQLite read them while it plans.
 *
 * SQLite reads a bare bound `?` in some places (a LIMIT, or a value compared
 * with a column in a query over several tables) to plan with it, and then
 * compiles the whole statement again every time that value is bound, even to
 * the same value. For a short statement that is cheap. A statement that
 * carries the application status rule is long, and compiling it costs more
 * than running it, so each of those is written through this.
 *
 * `+?` binds the same value, keeps every index usable and keeps the compiled
 * statement. Text inside quotes is left alone.
 */
export function fixedPlan(sql: string): string {
  return sql
    .split(/('(?:[^']|'')*')/u)
    .map((part, index) =>
      index % 2 === 1 ? part : part.replace(/(?<!\+)\?/gu, "+?"),
    )
    .join("");
}
