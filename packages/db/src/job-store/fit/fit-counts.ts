import type { DatabaseSync } from "node:sqlite";
import type { Statements } from "../shared/statements";
import { READY_FOR_FIT, ACTIVE_OR_OPEN_APPLICATION } from "./fit-rules";

interface FitCountsSnapshot {
  revision: string;
  checking: number;
  rechecking: number;
  deferred: number;
}

type AgeHiddenRow = {
  id: number;
  fit_score: number;
  fit_stale: number;
};

interface AgeHiddenCacheSnapshot {
  revision: string;
  byUrl: Map<string, AgeHiddenRow[]>;
}

interface FitCountsCacheState {
  db: DatabaseSync;
  installEpoch: number;
  snapshot: FitCountsSnapshot | null;
  ageHiddenInstallEpoch: number;
  ageHidden: AgeHiddenCacheSnapshot | null;
}

const fitCountsCaches = new WeakMap<Statements, FitCountsCacheState>();

let nextFitCountsEpoch = 1;

export function registerFitCountsCache(
  sql: Statements,
  db: DatabaseSync,
): void {
  fitCountsCaches.set(sql, {
    db,
    installEpoch: 0,
    snapshot: null,
    ageHiddenInstallEpoch: 0,
    ageHidden: null,
  });
}

export function releaseFitCountsCache(sql: Statements): void {
  const state = fitCountsCaches.get(sql);
  if (state) {
    state.snapshot = null;
    state.ageHidden = null;
  }
}

function fitCountsRevision(
  sql: Statements,
  state: FitCountsCacheState,
): string {
  if (
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name='fit_counts_applications_update'",
    ).get()
  ) {
    state.db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS fit_counts_revision (revision INTEGER NOT NULL);
      DELETE FROM temp.fit_counts_revision;
      INSERT INTO temp.fit_counts_revision VALUES (total_changes() + 1);

      DROP TRIGGER IF EXISTS temp.fit_counts_jobs_insert;
      DROP TRIGGER IF EXISTS temp.fit_counts_jobs_delete;
      DROP TRIGGER IF EXISTS temp.fit_counts_jobs_update;
      CREATE TEMP TRIGGER fit_counts_jobs_insert AFTER INSERT ON main.jobs
        WHEN NEW.stage = 'found'
        BEGIN UPDATE fit_counts_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER fit_counts_jobs_delete AFTER DELETE ON main.jobs
        WHEN OLD.stage = 'found'
        BEGIN UPDATE fit_counts_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER fit_counts_jobs_update
        AFTER UPDATE OF id, stage, fit_score, fit_stale, hide_owner, stage_note, rowid, _rowid_, oid ON main.jobs
        WHEN (OLD.id IS NOT NEW.id
          OR OLD.stage IS NOT NEW.stage
          OR OLD.fit_score IS NOT NEW.fit_score
          OR OLD.fit_stale IS NOT NEW.fit_stale
          OR OLD.hide_owner IS NOT NEW.hide_owner
          OR OLD.stage_note IS NOT NEW.stage_note)
          AND (OLD.stage = 'found' OR NEW.stage = 'found')
        BEGIN UPDATE fit_counts_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.fit_counts_applications_insert;
      DROP TRIGGER IF EXISTS temp.fit_counts_applications_delete;
      DROP TRIGGER IF EXISTS temp.fit_counts_applications_update;
      CREATE TEMP TRIGGER fit_counts_applications_insert AFTER INSERT ON main.applications
        WHEN NEW.submitted_at IS NOT NULL
          OR NEW.state IN ('queued', 'running', 'submitting', 'needs_you', 'ready', 'submitted', 'uncertain')
        BEGIN UPDATE fit_counts_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER fit_counts_applications_delete AFTER DELETE ON main.applications
        WHEN OLD.submitted_at IS NOT NULL
          OR OLD.state IN ('queued', 'running', 'submitting', 'needs_you', 'ready', 'submitted', 'uncertain')
        BEGIN UPDATE fit_counts_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER fit_counts_applications_update
        AFTER UPDATE OF job_id, submitted_at, state, rowid, _rowid_, oid ON main.applications
        WHEN OLD.job_id IS NOT NEW.job_id
          OR (OLD.submitted_at IS NULL) IS NOT (NEW.submitted_at IS NULL)
          OR OLD.state IS NOT NEW.state
        BEGIN UPDATE fit_counts_revision SET revision = total_changes() + 1; END;
    `);
    state.installEpoch = nextFitCountsEpoch++;
  }
  const row = sql(
    "SELECT r.revision || ':' || data_version AS version FROM temp.fit_counts_revision r, pragma_data_version",
  ).get() as { version: string };
  return `${state.installEpoch}:${row.version}`;
}

function queryFitCountSnapshot(sql: Statements): {
  checking: number;
  rechecking: number;
  deferred: number;
} {
  return sql(`SELECT
    coalesce(sum(CASE WHEN ${READY_FOR_FIT} THEN 1 ELSE 0 END), 0) AS checking,
    coalesce(sum(CASE WHEN ${READY_FOR_FIT} AND j.fit_score >= 0 THEN 1 ELSE 0 END), 0) AS rechecking,
    coalesce(sum(CASE WHEN j.fit_score >= 0 AND j.fit_stale = 4
      AND coalesce(j.stage_note, '') NOT LIKE 'Closed:%' THEN 1 ELSE 0 END), 0) AS deferred
    FROM jobs j
    WHERE j.stage = 'found'
      AND NOT ${ACTIVE_OR_OPEN_APPLICATION}
      AND j.hide_owner IS NOT 'closed_listing'
      AND (${READY_FOR_FIT} OR (j.fit_score >= 0 AND j.fit_stale = 4))`).get() as {
    checking: number;
    rechecking: number;
    deferred: number;
  };
}

function loadFitCountSnapshot(sql: Statements): {
  checking: number;
  rechecking: number;
  deferred: number;
} {
  const state = fitCountsCaches.get(sql);
  if (!state) return queryFitCountSnapshot(sql);
  const revision = fitCountsRevision(sql, state);
  if (!state.snapshot || state.snapshot.revision !== revision) {
    state.snapshot = {
      revision,
      ...queryFitCountSnapshot(sql),
    };
  }
  return state.snapshot;
}

export function fitCounts(sql: Statements): {
  checking: number;
  rechecking: number;
} {
  const snapshot = loadFitCountSnapshot(sql);
  return { checking: snapshot.checking, rechecking: snapshot.rechecking };
}

/** Open Found jobs with an earlier view-deferred score (fit_stale = 4). */
export function deferredFitCount(sql: Statements): number {
  return loadFitCountSnapshot(sql).deferred;
}

function ageHiddenRevision(
  sql: Statements,
  state: FitCountsCacheState,
): string {
  if (
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name='age_hidden_sightings_update'",
    ).get()
  ) {
    state.db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS age_hidden_revision (revision INTEGER NOT NULL);
      DELETE FROM temp.age_hidden_revision;
      INSERT INTO temp.age_hidden_revision VALUES (total_changes() + 1);

      DROP TRIGGER IF EXISTS temp.age_hidden_jobs_insert;
      DROP TRIGGER IF EXISTS temp.age_hidden_jobs_delete;
      DROP TRIGGER IF EXISTS temp.age_hidden_jobs_update;
      CREATE TEMP TRIGGER age_hidden_jobs_insert AFTER INSERT ON main.jobs
        WHEN NEW.stage = 'hidden' AND NEW.hide_owner = 'age_retention'
        BEGIN UPDATE age_hidden_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER age_hidden_jobs_delete AFTER DELETE ON main.jobs
        WHEN OLD.stage = 'hidden' AND OLD.hide_owner = 'age_retention'
        BEGIN UPDATE age_hidden_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER age_hidden_jobs_update
        AFTER UPDATE OF id, stage, hide_owner, url, fit_score, fit_stale, rowid, _rowid_, oid ON main.jobs
        WHEN (OLD.stage = 'hidden' AND OLD.hide_owner = 'age_retention')
          OR (NEW.stage = 'hidden' AND NEW.hide_owner = 'age_retention')
        BEGIN UPDATE age_hidden_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.age_hidden_sightings_insert;
      DROP TRIGGER IF EXISTS temp.age_hidden_sightings_delete;
      DROP TRIGGER IF EXISTS temp.age_hidden_sightings_update;
      CREATE TEMP TRIGGER age_hidden_sightings_insert AFTER INSERT ON main.job_sightings
        WHEN EXISTS (
          SELECT 1 FROM main.jobs
          WHERE id = NEW.job_id AND stage = 'hidden' AND hide_owner = 'age_retention'
        )
        BEGIN UPDATE age_hidden_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER age_hidden_sightings_delete AFTER DELETE ON main.job_sightings
        WHEN EXISTS (
          SELECT 1 FROM main.jobs
          WHERE id = OLD.job_id AND stage = 'hidden' AND hide_owner = 'age_retention'
        )
        BEGIN UPDATE age_hidden_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER age_hidden_sightings_update
        AFTER UPDATE OF job_id, url ON main.job_sightings
        WHEN EXISTS (
          SELECT 1 FROM main.jobs
          WHERE id IN (OLD.job_id, NEW.job_id) AND stage = 'hidden' AND hide_owner = 'age_retention'
        )
        BEGIN UPDATE age_hidden_revision SET revision = total_changes() + 1; END;
    `);
    state.ageHiddenInstallEpoch = nextFitCountsEpoch++;
  }
  const row = sql(
    "SELECT r.revision || ':' || data_version AS version FROM temp.age_hidden_revision r, pragma_data_version",
  ).get() as { version: string };
  return `${state.ageHiddenInstallEpoch}:${row.version}`;
}

function loadAgeHiddenByUrl(sql: Statements): Map<string, AgeHiddenRow[]> {
  const byUrl = new Map<string, AgeHiddenRow[]>();
  const hiddenJobs = sql(
    `SELECT id, fit_score, fit_stale, url
     FROM jobs
     WHERE stage = 'hidden' AND hide_owner = 'age_retention'`,
  ).all() as (AgeHiddenRow & { url: string })[];
  if (!hiddenJobs.length) return byUrl;

  const byId = new Map<number, AgeHiddenRow>();
  const add = (url: string, entry: AgeHiddenRow) => {
    const list = byUrl.get(url);
    if (list) list.push(entry);
    else byUrl.set(url, [entry]);
  };
  for (const row of hiddenJobs) {
    const entry: AgeHiddenRow = {
      id: row.id,
      fit_score: row.fit_score,
      fit_stale: row.fit_stale,
    };
    byId.set(row.id, entry);
    add(row.url, entry);
  }
  const sightings = sql(
    `SELECT s.job_id, s.url
     FROM job_sightings s
     WHERE s.job_id IN (SELECT value FROM json_each(?))`,
  ).all(JSON.stringify([...byId.keys()])) as { job_id: number; url: string }[];
  for (const sighting of sightings) {
    const entry = byId.get(sighting.job_id);
    if (entry) add(sighting.url, entry);
  }
  return byUrl;
}

/**
 * Restores legacy `age_retention`-hidden rows when an active-openings feed
 * confirms their URL is still live and open. Never touches user dismissals
 * (`hide_owner = 'person'`) or upstream closures (`hide_owner = 'closed_listing'`).
 */
export function restoreAgeHiddenUrls(
  sql: Statements,
  urls: readonly string[],
): { restoredIds: number[]; needsFitIds: number[] } {
  if (!urls.length) return { restoredIds: [], needsFitIds: [] };
  let rows: AgeHiddenRow[];
  const state = fitCountsCaches.get(sql);
  if (state) {
    const revision = ageHiddenRevision(sql, state);
    if (!state.ageHidden || state.ageHidden.revision !== revision) {
      state.ageHidden = {
        revision,
        byUrl: loadAgeHiddenByUrl(sql),
      };
    }
    const { byUrl } = state.ageHidden;
    if (byUrl.size === 0) return { restoredIds: [], needsFitIds: [] };
    const matched = new Map<number, AgeHiddenRow>();
    for (const url of urls) {
      const entries = byUrl.get(url);
      if (!entries) continue;
      for (const entry of entries) matched.set(entry.id, entry);
    }
    if (matched.size === 0) return { restoredIds: [], needsFitIds: [] };
    rows = [...matched.values()];
  } else {
    if (
      !sql(
        "SELECT 1 FROM jobs WHERE stage = 'hidden' AND hide_owner = 'age_retention' LIMIT 1",
      ).get()
    ) {
      return { restoredIds: [], needsFitIds: [] };
    }
    rows = sql(`WITH wanted(url) AS (SELECT DISTINCT value FROM json_each(?))
      SELECT DISTINCT j.id, j.fit_score, j.fit_stale
      FROM jobs j
      WHERE j.stage = 'hidden' AND j.hide_owner = 'age_retention'
        AND (
          j.url IN (SELECT url FROM wanted)
          OR EXISTS (
            SELECT 1 FROM job_sightings s
            WHERE s.job_id = j.id AND s.url IN (SELECT url FROM wanted)
          )
        )`).all(JSON.stringify(urls)) as AgeHiddenRow[];
    if (!rows.length) return { restoredIds: [], needsFitIds: [] };
  }
  const restoredIds = rows.map((row) => row.id);
  sql(`UPDATE jobs SET stage='found',stage_at=?,stage_note=NULL,hide_owner=NULL
    WHERE id IN (SELECT value FROM json_each(?))
      AND stage='hidden' AND hide_owner='age_retention'`).run(
    Date.now(),
    JSON.stringify(restoredIds),
  );
  const needsFitIds = rows
    .filter(
      (row) =>
        row.fit_score < 0 ||
        row.fit_stale === 1 ||
        row.fit_stale === 2 ||
        row.fit_stale === 5,
    )
    .map((row) => row.id);
  return { restoredIds, needsFitIds };
}
