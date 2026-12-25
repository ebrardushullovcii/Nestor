import type { JobStore } from "./job-store";
import type { Statements } from "./statements";

/** A value derived from one application, with the journal stamp it was read at. */
export interface JournaledValue {
  revision: number;
}

interface JournalState {
  dataVersion: number;
  slots: Map<string, Map<number, JournaledValue>>;
}

const states = new WeakMap<Statements, JournalState>();

function trackJournals(table: string, key: string, columns: string) {
  const mark = (row: string) => `
    INSERT INTO history_journals(id,revision) VALUES (${row}.${key}, total_changes()+1)
    ON CONFLICT(id) DO UPDATE SET revision=excluded.revision;`;
  return `
    CREATE TEMP TRIGGER IF NOT EXISTS history_${table}_insert AFTER INSERT ON main.${table}
    BEGIN ${mark("NEW")} END;
    CREATE TEMP TRIGGER IF NOT EXISTS history_${table}_delete AFTER DELETE ON main.${table}
    BEGIN ${mark("OLD")} END;
    CREATE TEMP TRIGGER IF NOT EXISTS history_${table}_update
    AFTER UPDATE OF ${key}, rowid, _rowid_, oid, ${columns} ON main.${table}
    BEGIN ${mark("OLD")} ${mark("NEW")} END;`;
}

/**
 * The values one reader keeps per application, derived from that
 * application's `submission_outcome_json`, `execution_json` and
 * `review_json`. An entry is current while its `revision` equals the
 * application's stamp in `temp.history_journals` (0 when it has none), so a
 * reader re-reads those large columns only for applications that changed.
 *
 * A TEMP stamp rolls back with its journal, while total_changes keeps
 * advancing so abandoned stamps cannot be reused. Reset drops the tables and
 * their TEMP triggers, and other connections bypass these triggers, so either
 * one empties every reader's entries.
 */
export function applicationJournalSlot<T extends JournaledValue>(
  { db, sql }: JobStore,
  name: string,
): Map<number, T> {
  const { dataVersion, installed } = sql(`SELECT data_version AS dataVersion,
    EXISTS(SELECT 1 FROM sqlite_temp_master WHERE type='trigger'
      AND name='history_application_details_insert') AS installed FROM pragma_data_version`).get()!;
  let state = states.get(sql);
  if (!installed) {
    db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS history_journals(id INTEGER PRIMARY KEY, revision INTEGER NOT NULL);
      DELETE FROM temp.history_journals;
      ${trackJournals("applications", "id", "submission_outcome_json")}
      ${trackJournals("application_details", "application_id", "execution_json, review_json")}`);
  }
  if (!installed || !state || state.dataVersion !== Number(dataVersion)) {
    state = { dataVersion: Number(dataVersion), slots: new Map() };
    states.set(sql, state);
  }
  let slot = state.slots.get(name);
  if (!slot) {
    slot = new Map();
    state.slots.set(name, slot);
  }
  return slot as Map<number, T>;
}
