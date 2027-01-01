import type { JobStore } from "../../shared/store";

export function columnsOf(store: JobStore, table: string): Set<string> {
  return new Set(
    (
      store.sql(`SELECT name FROM pragma_table_info('${table}')`).all() as {
        name: string;
      }[]
    ).map((column) => column.name),
  );
}

/** The saved cells this table still has, other than its key. */
function savedColumns(
  store: JobStore,
  table: string,
  key: string,
  cells: Cells,
  only?: readonly string[],
): string[] {
  const known = columnsOf(store, table);
  return Object.keys(cells).filter(
    (column) =>
      column !== key &&
      known.has(column) &&
      (only === undefined || only.includes(column)),
  );
}

/** Writes back the saved cells this table still has, and nothing else. */
export function restoreRow(
  store: JobStore,
  table: string,
  key: string,
  id: number,
  cells: Cells,
  only?: readonly string[],
): void {
  const columns = savedColumns(store, table, key, cells, only);
  if (!columns.length) return;
  store
    .sql(
      `UPDATE ${table} SET ${columns.map((column) => `${column} = ?`).join(", ")} WHERE ${key} = ?`,
    )
    .run(...columns.map((column) => cells[column] ?? null), id);
}

/** Whether the row now holds every saved cell again. */
export function holds(
  store: JobStore,
  table: string,
  key: string,
  id: number,
  cells: Cells,
  only?: readonly string[],
): boolean {
  const columns = savedColumns(store, table, key, cells, only);
  if (!columns.length) return true;
  const current = store
    .sql(`SELECT ${columns.join(", ")} FROM ${table} WHERE ${key} = ?`)
    .get(id) as Cells | undefined;
  return (
    !!current &&
    columns.every(
      (column) => (current[column] ?? null) === (cells[column] ?? null),
    )
  );
}

export type Cells = Record<string, string | number | null>;
