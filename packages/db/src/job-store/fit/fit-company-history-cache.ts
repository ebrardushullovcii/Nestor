import type { FitCompanyApplicationHistory } from "@nestor/contracts";
import type { Statements } from "../shared/statements";
import type { JobStore } from "../shared/store";
import { sentPostingRevision } from "../sends/ledger/send-ledger-revisions";

interface FitCompanyHistoryCache {
  revision: string;
  /** `null` records a verified empty company lookup for this revision. */
  byCompany: Map<string, FitCompanyApplicationHistory | null>;
}

const fitCompanyHistoryCaches = new WeakMap<
  Statements,
  FitCompanyHistoryCache
>();

function fitCompanyHistoryRevision(store: JobStore): string | undefined {
  const { sql, db } = store;
  const sentVersion = sentPostingRevision(sql);
  if (sentVersion === undefined) return undefined;
  if (
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name='fit_company_history_jobs_update'",
    ).get()
  ) {
    db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS fit_company_history_revision (revision INTEGER NOT NULL);
      DELETE FROM temp.fit_company_history_revision;
      INSERT INTO temp.fit_company_history_revision VALUES (total_changes() + 1);

      DROP TRIGGER IF EXISTS temp.fit_company_history_applications_update;
      CREATE TEMP TRIGGER fit_company_history_applications_update
        AFTER UPDATE OF disposition, posting_closed, error, updated_at ON main.applications
        WHEN OLD.disposition IS NOT NEW.disposition
          OR OLD.posting_closed IS NOT NEW.posting_closed
          OR OLD.error IS NOT NEW.error
          OR OLD.updated_at IS NOT NEW.updated_at
        BEGIN UPDATE fit_company_history_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.fit_company_history_tracker_insert;
      DROP TRIGGER IF EXISTS temp.fit_company_history_tracker_delete;
      DROP TRIGGER IF EXISTS temp.fit_company_history_tracker_update;
      CREATE TEMP TRIGGER fit_company_history_tracker_insert AFTER INSERT ON main.tracker
        BEGIN UPDATE fit_company_history_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER fit_company_history_tracker_delete AFTER DELETE ON main.tracker
        BEGIN UPDATE fit_company_history_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER fit_company_history_tracker_update AFTER UPDATE ON main.tracker
        BEGIN UPDATE fit_company_history_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.fit_company_history_tracker_events_insert;
      DROP TRIGGER IF EXISTS temp.fit_company_history_tracker_events_delete;
      DROP TRIGGER IF EXISTS temp.fit_company_history_tracker_events_update;
      CREATE TEMP TRIGGER fit_company_history_tracker_events_insert AFTER INSERT ON main.tracker_events
        BEGIN UPDATE fit_company_history_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER fit_company_history_tracker_events_delete AFTER DELETE ON main.tracker_events
        BEGIN UPDATE fit_company_history_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER fit_company_history_tracker_events_update AFTER UPDATE ON main.tracker_events
        BEGIN UPDATE fit_company_history_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.fit_company_history_resumes_insert;
      DROP TRIGGER IF EXISTS temp.fit_company_history_resumes_delete;
      DROP TRIGGER IF EXISTS temp.fit_company_history_resumes_update;
      CREATE TEMP TRIGGER fit_company_history_resumes_insert AFTER INSERT ON main.resumes
        WHEN NEW.state = 'failed' AND NEW.recoverable_read = 0
        BEGIN UPDATE fit_company_history_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER fit_company_history_resumes_delete AFTER DELETE ON main.resumes
        WHEN OLD.state = 'failed' AND OLD.recoverable_read = 0
        BEGIN UPDATE fit_company_history_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER fit_company_history_resumes_update
        AFTER UPDATE OF state, recoverable_read, updated_at, posting_result_json, error ON main.resumes
        WHEN (OLD.state = 'failed' AND OLD.recoverable_read = 0)
          OR (NEW.state = 'failed' AND NEW.recoverable_read = 0)
        BEGIN UPDATE fit_company_history_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.fit_company_history_jobs_insert;
      DROP TRIGGER IF EXISTS temp.fit_company_history_jobs_delete;
      DROP TRIGGER IF EXISTS temp.fit_company_history_jobs_update;
      CREATE TEMP TRIGGER fit_company_history_jobs_insert AFTER INSERT ON main.jobs
        WHEN EXISTS(SELECT 1 FROM main.applications a WHERE a.job_id = NEW.id)
          OR EXISTS(SELECT 1 FROM main.tracker t WHERE t.job_id = NEW.id)
          OR EXISTS(SELECT 1 FROM main.resumes r WHERE r.job_id = NEW.id AND r.state = 'failed' AND r.recoverable_read = 0)
          OR EXISTS(SELECT 1 FROM main.send_outcomes o WHERE o.job_id = CAST(NEW.id AS TEXT))
        BEGIN UPDATE fit_company_history_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER fit_company_history_jobs_delete AFTER DELETE ON main.jobs
        WHEN EXISTS(SELECT 1 FROM main.applications a WHERE a.job_id = OLD.id)
          OR EXISTS(SELECT 1 FROM main.tracker t WHERE t.job_id = OLD.id)
          OR EXISTS(SELECT 1 FROM main.resumes r WHERE r.job_id = OLD.id AND r.state = 'failed' AND r.recoverable_read = 0)
          OR EXISTS(SELECT 1 FROM main.send_outcomes o WHERE o.job_id = CAST(OLD.id AS TEXT))
        BEGIN UPDATE fit_company_history_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER fit_company_history_jobs_update
        AFTER UPDATE OF id, company, title, url, apply_url, rowid, _rowid_, oid ON main.jobs
        WHEN (OLD.id IS NOT NEW.id OR OLD.company IS NOT NEW.company OR OLD.title IS NOT NEW.title
          OR OLD.url IS NOT NEW.url OR OLD.apply_url IS NOT NEW.apply_url)
          AND (
            EXISTS(SELECT 1 FROM main.applications a WHERE a.job_id IN (OLD.id, NEW.id))
            OR EXISTS(SELECT 1 FROM main.tracker t WHERE t.job_id IN (OLD.id, NEW.id))
            OR EXISTS(SELECT 1 FROM main.resumes r WHERE r.job_id IN (OLD.id, NEW.id) AND r.state = 'failed' AND r.recoverable_read = 0)
            OR EXISTS(SELECT 1 FROM main.send_outcomes o WHERE o.job_id IN (CAST(OLD.id AS TEXT), CAST(NEW.id AS TEXT)))
          )
        BEGIN UPDATE fit_company_history_revision SET revision = total_changes() + 1; END;
    `);
  }
  const row = sql(
    "SELECT revision FROM temp.fit_company_history_revision",
  ).get() as { revision: number } | undefined;
  return row ? `${row.revision}:${sentVersion}` : undefined;
}

function cloneFitCompanyHistory(
  entry: FitCompanyApplicationHistory,
): FitCompanyApplicationHistory {
  return {
    ...(entry.priorPostingReads
      ? {
          priorPostingReads: entry.priorPostingReads.map((item) => ({
            ...item,
          })),
        }
      : {}),
    priorSends: entry.priorSends.map((item) => ({
      ...item,
      ...(item.recordedUrls ? { recordedUrls: [...item.recordedUrls] } : {}),
      ...(item.evidence ? { evidence: [...item.evidence] } : {}),
    })),
    priorStops: entry.priorStops.map((item) => ({
      ...item,
      ...(item.recordedUrls ? { recordedUrls: [...item.recordedUrls] } : {}),
      ...(item.evidence ? { evidence: [...item.evidence] } : {}),
    })),
    ...(entry.recordedOutcomes
      ? {
          recordedOutcomes: entry.recordedOutcomes.map((item) => ({
            ...item,
            ...(item.recordedUrls
              ? { recordedUrls: [...item.recordedUrls] }
              : {}),
            ...(item.evidence ? { evidence: [...item.evidence] } : {}),
          })),
        }
      : {}),
  };
}

export function readCachedFitCompanyApplicationHistory(
  store: JobStore,
  names: ReadonlySet<string>,
  buildMap: (
    store: JobStore,
    filterNames?: ReadonlySet<string>,
  ) => Map<string, FitCompanyApplicationHistory>,
): Map<string, FitCompanyApplicationHistory> {
  const revision = fitCompanyHistoryRevision(store);
  if (revision === undefined) {
    return buildMap(store, names);
  }
  let cached = fitCompanyHistoryCaches.get(store.sql);
  if (!cached || cached.revision !== revision) {
    cached = {
      revision,
      byCompany: new Map(),
    };
    fitCompanyHistoryCaches.set(store.sql, cached);
  }
  const missing = new Set<string>();
  for (const name of names) {
    if (!cached.byCompany.has(name)) missing.add(name);
  }
  if (missing.size > 0) {
    const fetched = buildMap(store, missing);
    for (const name of missing) {
      cached.byCompany.set(name, fetched.get(name) ?? null);
    }
  }
  const result = new Map<string, FitCompanyApplicationHistory>();
  for (const name of names) {
    const entry = cached.byCompany.get(name);
    if (entry) result.set(name, cloneFitCompanyHistory(entry));
  }
  return result;
}
