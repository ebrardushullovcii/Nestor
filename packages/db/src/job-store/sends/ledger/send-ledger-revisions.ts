import type { Statements } from "../../shared/statements";
import type { EffectiveLedgerOutcome } from "./send-outcome-types";

/**
 * Track same-connection changes, including direct SQL and nested writes.
 * The TEMP row rolls back with the write. total_changes() keeps advancing
 * across rollbacks, so a later write cannot reuse an abandoned revision.
 * PRAGMA data_version covers commits from other connections. Install with
 * the schema so Reset also replaces the revision and the dropped triggers.
 *
 * `send_ledger_revision` moves only with the ledger's own two tables. It is
 * created and reset here with `sent_posting_revision`, never apart from it.
 */
export const SENT_POSTING_INDEX_SCHEMA = `
  CREATE TEMP TABLE IF NOT EXISTS sent_posting_revision(revision INTEGER NOT NULL);
  DELETE FROM temp.sent_posting_revision;
  INSERT INTO temp.sent_posting_revision VALUES (total_changes() + 1);
  CREATE TEMP TABLE IF NOT EXISTS send_ledger_revision(revision INTEGER NOT NULL);
  DELETE FROM temp.send_ledger_revision;
  INSERT INTO temp.send_ledger_revision VALUES (total_changes() + 1);
  ${trackChanges("applications", "id, job_id, state, attempt, submitted_at, submission_outcome_json")}
  ${trackChanges("application_details", "application_id, execution_json, review_json")}
  ${trackChanges("send_outcomes", "id, job_id, value")}
  ${trackChanges("send_keys", "idempotency_key, preflight_id, value")}
  ${trackChanges("send_outcomes", "id, job_id, value", "send_ledger")}
  ${trackChanges("send_keys", "idempotency_key, preflight_id, value", "send_ledger")}
`;

export function sentPostingRevision(sql: Statements): string | undefined {
  // Raw connections have no TEMP triggers. Read through without caching.
  if (
    !indexes.has(sql) &&
    !effectiveLedgerCaches.has(sql) &&
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='table' AND name='sent_posting_revision'",
    ).get()
  )
    return undefined;
  const row = sql(`SELECT revision || ':' || data_version AS version
    FROM temp.sent_posting_revision, pragma_data_version`).get();
  return row && String(row.version);
}

/**
 * Moves when `send_outcomes` or `send_keys` change on this connection, or
 * when any other connection commits. Undefined on a raw connection, as
 * `sentPostingRevision` is.
 */
export function sendLedgerRevision(sql: Statements): string | undefined {
  if (sentPostingRevision(sql) === undefined) return undefined;
  const row = sql(`SELECT revision || ':' || data_version AS version
    FROM temp.send_ledger_revision, pragma_data_version`).get();
  return row && String(row.version);
}

function trackChanges(
  table: string,
  columns: string,
  counter = "sent_posting",
): string {
  return ["INSERT", "DELETE", "UPDATE"]
    .map((event) => {
      // UPDATE OF matches the spelling in SET, including when the rowid
      // is also an INTEGER PRIMARY KEY (applications and their details).
      const action =
        event === "UPDATE"
          ? `UPDATE OF ${columns}, rowid, _rowid_, oid`
          : event;
      return `CREATE TEMP TRIGGER IF NOT EXISTS ${counter}_${table}_${event}
        AFTER ${action} ON main.${table}
        BEGIN UPDATE ${counter}_revision SET revision = total_changes() + 1; END;`;
    })
    .join("\n");
}

export interface SentPostingIndex {
  revision: string;
  jobsByUrl: Map<string, Set<number>>;
  pagesByJob: Map<number, Set<string>>;
}

export const indexes = new WeakMap<Statements, SentPostingIndex>();

/** Where one record says it was sent, and the pages it went through, normalized. */
export interface SentAddresses {
  url: string | null;
  pages: readonly string[];
}

interface EffectiveLedgerCache {
  revision: string;
  all: readonly EffectiveLedgerOutcome[] | null;
  byJobId: Map<string, readonly EffectiveLedgerOutcome[]>;
}

export const effectiveLedgerCaches = new WeakMap<
  Statements,
  EffectiveLedgerCache
>();
