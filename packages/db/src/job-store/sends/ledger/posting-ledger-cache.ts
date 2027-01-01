import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import type { Statements } from "../../shared/statements";
import type { JobStore } from "../../shared/store";
import { isSpecificApplyUrl, normalizeUrl } from "../../postings/urls";
import { sentPostingRevision } from "./send-ledger-revisions";
import type { UrlFacts } from "./posting-ledger-types";

const sameUrlLedgerEpochs = new WeakMap<Statements, number>();

let nextSameUrlLedgerEpoch = 1;

const URL_FACTS_LIMIT = 50_000;

export const urlFactCaches = new WeakMap<Statements, Map<string, UrlFacts>>();

export function urlFactsFor(sql: Statements): (raw: string) => UrlFacts {
  let facts = urlFactCaches.get(sql);
  if (!facts) {
    facts = new Map();
    urlFactCaches.set(sql, facts);
  }
  const known = facts;
  return (raw) => {
    let entry = known.get(raw);
    if (!entry) {
      const trimmed = raw.trim();
      entry = {
        key:
          trimmed && isSpecificApplyUrl(trimmed) ? normalizeUrl(trimmed) : null,
        safe: sanitizeRecordedUrl(raw),
      };
      if (known.size >= URL_FACTS_LIMIT) known.clear();
      known.set(raw, entry);
    }
    return entry;
  };
}

export function sameUrlSendLedgerRevision(store: JobStore): string | undefined {
  const { sql, db } = store;
  const sentVersion = sentPostingRevision(sql);
  if (sentVersion === undefined) return undefined;
  if (
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name='same_url_ledger_job_sightings_update'",
    ).get()
  ) {
    const inLedger = (col: string) =>
      `(EXISTS(SELECT 1 FROM main.applications a WHERE a.job_id = ${col}) OR EXISTS(SELECT 1 FROM main.tracker t WHERE t.job_id = ${col} AND t.status = 'applied') OR EXISTS(SELECT 1 FROM main.send_outcomes o WHERE o.job_id = CAST(${col} AS TEXT)))`;
    db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS same_url_ledger_revision (revision INTEGER NOT NULL);
      DELETE FROM temp.same_url_ledger_revision;
      INSERT INTO temp.same_url_ledger_revision VALUES (total_changes() + 1);

      DROP TRIGGER IF EXISTS temp.same_url_ledger_applications_updated_at;
      CREATE TEMP TRIGGER same_url_ledger_applications_updated_at
        AFTER UPDATE OF updated_at ON main.applications
        WHEN OLD.updated_at IS NOT NEW.updated_at
          AND (
            OLD.state IN ('submitted', 'uncertain')
            OR NEW.state IN ('submitted', 'uncertain')
            OR OLD.submitted_at IS NOT NULL
            OR NEW.submitted_at IS NOT NULL
            OR OLD.submission_outcome_json IS NOT NULL
            OR NEW.submission_outcome_json IS NOT NULL
          )
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.same_url_ledger_tracker_insert;
      DROP TRIGGER IF EXISTS temp.same_url_ledger_tracker_delete;
      DROP TRIGGER IF EXISTS temp.same_url_ledger_tracker_update;
      CREATE TEMP TRIGGER same_url_ledger_tracker_insert AFTER INSERT ON main.tracker
        WHEN NEW.status = 'applied'
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER same_url_ledger_tracker_delete AFTER DELETE ON main.tracker
        WHEN OLD.status = 'applied'
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER same_url_ledger_tracker_update
        AFTER UPDATE OF job_id, status, status_at, applied_at, rowid, _rowid_, oid ON main.tracker
        WHEN OLD.status = 'applied' OR NEW.status = 'applied'
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.same_url_ledger_jobs_insert;
      DROP TRIGGER IF EXISTS temp.same_url_ledger_jobs_delete;
      DROP TRIGGER IF EXISTS temp.same_url_ledger_jobs_update;
      CREATE TEMP TRIGGER same_url_ledger_jobs_insert AFTER INSERT ON main.jobs
        WHEN ${inLedger("NEW.id")}
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER same_url_ledger_jobs_delete BEFORE DELETE ON main.jobs
        WHEN ${inLedger("OLD.id")}
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER same_url_ledger_jobs_update
        AFTER UPDATE OF id, company, title, url, apply_url, rowid, _rowid_, oid ON main.jobs
        WHEN (OLD.id IS NOT NEW.id OR OLD.company IS NOT NEW.company OR OLD.title IS NOT NEW.title
          OR OLD.url IS NOT NEW.url OR OLD.apply_url IS NOT NEW.apply_url)
          AND (${inLedger("OLD.id")} OR ${inLedger("NEW.id")})
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.same_url_ledger_job_sightings_insert;
      DROP TRIGGER IF EXISTS temp.same_url_ledger_job_sightings_delete;
      DROP TRIGGER IF EXISTS temp.same_url_ledger_job_sightings_update;
      CREATE TEMP TRIGGER same_url_ledger_job_sightings_insert AFTER INSERT ON main.job_sightings
        WHEN ${inLedger("NEW.job_id")}
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER same_url_ledger_job_sightings_delete AFTER DELETE ON main.job_sightings
        WHEN ${inLedger("OLD.job_id")}
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER same_url_ledger_job_sightings_update
        AFTER UPDATE OF job_id, url, apply_url ON main.job_sightings
        WHEN (OLD.job_id IS NOT NEW.job_id OR OLD.url IS NOT NEW.url OR OLD.apply_url IS NOT NEW.apply_url)
          AND (${inLedger("OLD.job_id")} OR ${inLedger("NEW.job_id")})
        BEGIN UPDATE same_url_ledger_revision SET revision = total_changes() + 1; END;
    `);
    sameUrlLedgerEpochs.set(sql, nextSameUrlLedgerEpoch++);
  }
  const row = sql(
    "SELECT revision FROM temp.same_url_ledger_revision",
  ).get() as { revision: number } | undefined;
  if (!row) return undefined;
  const epoch = sameUrlLedgerEpochs.get(sql) ?? 0;
  return `${epoch}:${row.revision}:${sentVersion}`;
}
