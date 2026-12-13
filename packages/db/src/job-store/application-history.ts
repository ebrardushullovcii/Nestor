import { extractRecordedApplicationUrls } from "./found-jobs";
import type { JobStore } from "./job-store";
import type { Statements } from "./statements";

type RecordedUrls = { revision: number; urls: string[] };
const caches = new WeakMap<
  Statements,
  { dataVersion: number; entries: Map<number, RecordedUrls> }
>();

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
 * Both Apply and Fit need the form URLs, not every execution and review body.
 * Keep only sanitized URLs. A TEMP stamp rolls back with its journal, while
 * total_changes keeps advancing so abandoned stamps cannot be reused.
 */
export function applicationHistoryUrls({ db, sql }: JobStore) {
  const { dataVersion, installed } = sql(`SELECT data_version AS dataVersion,
    EXISTS(SELECT 1 FROM sqlite_temp_master WHERE type='trigger'
      AND name='history_application_details_insert') AS installed FROM pragma_data_version`).get()!;
  let cache = caches.get(sql);
  // Reset drops the tables and their TEMP triggers. Other connections bypass
  // these triggers, so their commits invalidate the entire local projection.
  if (!installed) {
    db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS history_journals(id INTEGER PRIMARY KEY, revision INTEGER NOT NULL);
      DELETE FROM temp.history_journals;
      ${trackJournals("applications", "id", "submission_outcome_json")}
      ${trackJournals("application_details", "application_id", "execution_json, review_json")}`);
  }
  if (!installed || !cache || cache.dataVersion !== dataVersion) {
    cache = { dataVersion: Number(dataVersion), entries: new Map() };
    caches.set(sql, cache);
  }
  const { entries } = cache;
  const details =
    sql(`SELECT execution_json, review_json FROM application_details
    WHERE application_id = ?`);
  return (row: {
    id: number;
    journal_revision: number;
    submission_outcome_json: string | null;
  }) => {
    const existing = entries.get(row.id);
    if (existing?.revision === row.journal_revision) return existing.urls;
    const work = details.get(row.id) as
      | { execution_json: string | null; review_json: string | null }
      | undefined;
    const urls = extractRecordedApplicationUrls({
      executionJson: work?.execution_json,
      reviewJson: work?.review_json,
      outcomeJson: row.submission_outcome_json,
    });
    entries.set(row.id, { revision: row.journal_revision, urls });
    return urls;
  };
}
