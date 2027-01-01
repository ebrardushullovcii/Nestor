import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { Statements } from "../../shared/statements";

// Per-job compact Bloom signature sizes (800 bytes/job; zero descriptions held in JS).
// - charRow: 256 bits (0..127 exact ASCII lowercase, 128..255 hashed non-ASCII)
// - biRow:   2048 bits (hashed 2-grams)
// - triRow:  4096 bits (hashed 3-grams)
export const CHAR_WORDS = 8;

export const BI_WORDS = 64;

export const TRI_WORDS = 128;

export const INITIAL_CAPACITY = 256;

export const MAX_INDEXED_JOBS = 50_000;

export const SYNC_INDEX_LIMIT = 250;

export const WARM_SLICE_ROWS = 360;

export const WARM_YIELD_MS = 1;

export const REBUILD_DIRTY_THRESHOLD = 512;

export const RECENT_CACHE_LIMIT = 8;

export const HASH_MULT = 0x9e3779b1;

export const MATCH_NONE = Symbol("reviewMatchNone");

export const MATCH_ALL_FOUND = Symbol("reviewMatchAllFound");

export type MatchPayload = string | typeof MATCH_NONE | typeof MATCH_ALL_FOUND;

export interface RecentEntry {
  key: string;
  termsLower: string[];
  ids: number[];
  version: number;
}

export interface ReviewState {
  db: DatabaseSync;
  sql: Statements;
  trackingReady: boolean;
  functionsReady: boolean;
  dataVersion: number;
  schemaVersion: number;
  indexVersion: number;
  // Compact dense slot storage for indexed `stage = 'found'` jobs.
  capacity: number;
  count: number;
  jobToSlot: Map<number, number>;
  slotToJob: Float64Array;
  charRow: Uint32Array;
  biRow: Uint32Array;
  triRow: Uint32Array;
  // High-water mark of sequential PK warm-up; jobs with id <= builtThroughId
  // (or all found jobs when buildDone) are represented in jobToSlot.
  builtThroughId: number;
  buildDone: boolean;
  warmTimer: ReturnType<typeof setTimeout> | null;
  // Connection-private statements on temp._review_dirty.
  readDirtyStmt: StatementSync | null;
  clearDirtyStmt: StatementSync | null;
  // Synchronous single-query state for registered SQLite UDFs.
  activeRegexes: RegExp[] | null;
  pendingIndices: number[];
  // Cached match results for current indexVersion.
  last: { key: string; version: number; payload: MatchPayload } | undefined;
  recent: RecentEntry[];
}

export const caches = new WeakMap<Statements, ReviewState>();

export const TEMP_TRACKING_DDL = `
CREATE TEMP TABLE IF NOT EXISTS _review_dirty (job_id INTEGER PRIMARY KEY);
CREATE TEMP TRIGGER IF NOT EXISTS _review_jobs_ins AFTER INSERT ON main.jobs
WHEN NEW.stage = 'found' BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (NEW.id);
END;
CREATE TEMP TRIGGER IF NOT EXISTS _review_jobs_del AFTER DELETE ON main.jobs
WHEN OLD.stage = 'found' BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (OLD.id);
END;
CREATE TEMP TRIGGER IF NOT EXISTS _review_jobs_upd
AFTER UPDATE OF id, stage, title, company, location ON main.jobs
WHEN OLD.stage = 'found' OR NEW.stage = 'found' BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (OLD.id);
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (NEW.id);
END;
CREATE TEMP TRIGGER IF NOT EXISTS _review_details_ins AFTER INSERT ON main.job_details
WHEN EXISTS (SELECT 1 FROM main.jobs WHERE id = NEW.job_id AND stage = 'found') BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (NEW.job_id);
END;
CREATE TEMP TRIGGER IF NOT EXISTS _review_details_del AFTER DELETE ON main.job_details BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (OLD.job_id);
END;
CREATE TEMP TRIGGER IF NOT EXISTS _review_details_upd
AFTER UPDATE OF job_id, description, fit_json ON main.job_details
WHEN (OLD.job_id <> NEW.job_id OR OLD.description IS NOT NEW.description OR OLD.fit_json IS NOT NEW.fit_json)
  AND (EXISTS (SELECT 1 FROM main.jobs WHERE id = NEW.job_id AND stage = 'found')
    OR EXISTS (SELECT 1 FROM main.jobs WHERE id = OLD.job_id AND stage = 'found')) BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (OLD.job_id);
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (NEW.job_id);
END;
CREATE TEMP TRIGGER IF NOT EXISTS _review_history_ins AFTER INSERT ON main.job_fit_history
WHEN EXISTS (SELECT 1 FROM main.jobs WHERE id = NEW.job_id AND stage = 'found') BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (NEW.job_id);
END;
CREATE TEMP TRIGGER IF NOT EXISTS _review_history_del AFTER DELETE ON main.job_fit_history BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (OLD.job_id);
END;
CREATE TEMP TRIGGER IF NOT EXISTS _review_history_upd
AFTER UPDATE OF job_id, before_json, after_json ON main.job_fit_history
WHEN (OLD.job_id <> NEW.job_id OR OLD.before_json IS NOT NEW.before_json OR OLD.after_json IS NOT NEW.after_json)
  AND (EXISTS (SELECT 1 FROM main.jobs WHERE id = NEW.job_id AND stage = 'found')
    OR EXISTS (SELECT 1 FROM main.jobs WHERE id = OLD.job_id AND stage = 'found')) BEGIN
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (OLD.job_id);
  INSERT OR IGNORE INTO temp._review_dirty(job_id) VALUES (NEW.job_id);
END;
`;

export const DROP_TEMP_TRIGGERS_DDL = `
DROP TRIGGER IF EXISTS temp._review_jobs_ins;
DROP TRIGGER IF EXISTS temp._review_jobs_del;
DROP TRIGGER IF EXISTS temp._review_jobs_upd;
DROP TRIGGER IF EXISTS temp._review_details_ins;
DROP TRIGGER IF EXISTS temp._review_details_del;
DROP TRIGGER IF EXISTS temp._review_details_upd;
DROP TRIGGER IF EXISTS temp._review_history_ins;
DROP TRIGGER IF EXISTS temp._review_history_del;
DROP TRIGGER IF EXISTS temp._review_history_upd;
`;

export const VERIFY_CANDIDATES_SQL = `SELECT json_group_array(id) AS ids FROM (
  SELECT j.id FROM json_each(?) c
  CROSS JOIN jobs j ON j.id = c.value
  WHERE +j.stage = 'found' AND CASE
    WHEN _review_match_meta(j.title, j.company, j.location) = 1
      THEN EXISTS (SELECT 1 FROM job_details d WHERE d.job_id = j.id)
    ELSE EXISTS (
      SELECT 1 FROM job_details d WHERE d.job_id = j.id
      AND CASE
        WHEN _review_match_detail(d.description, d.fit_json) = 1 THEN 1
        WHEN EXISTS (SELECT 1 FROM job_fit_history h WHERE h.job_id = j.id)
          THEN _review_match_history((
            SELECT json_group_array(json_array(h.before_json, h.after_json))
            FROM job_fit_history h WHERE h.job_id = j.id
          ))
        ELSE 0
      END = 1
    )
  END = 1
)`;

export const SCAN_UNINDEXED_SQL = `SELECT json_group_array(id) AS ids FROM (
  SELECT j.id FROM jobs j
  WHERE j.id > ? AND +j.stage = 'found' AND CASE
    WHEN _review_match_meta(j.title, j.company, j.location) = 1
      THEN EXISTS (SELECT 1 FROM job_details d WHERE d.job_id = j.id)
    ELSE EXISTS (
      SELECT 1 FROM job_details d WHERE d.job_id = j.id
      AND CASE
        WHEN _review_match_detail(d.description, d.fit_json) = 1 THEN 1
        WHEN EXISTS (SELECT 1 FROM job_fit_history h WHERE h.job_id = j.id)
          THEN _review_match_history((
            SELECT json_group_array(json_array(h.before_json, h.after_json))
            FROM job_fit_history h WHERE h.job_id = j.id
          ))
        ELSE 0
      END = 1
    )
  END = 1
)`;

export const SLICE_FOUND_SQL = `SELECT j.id, j.title, j.company, j.location, d.description, d.fit_json
  FROM jobs j CROSS JOIN job_details d ON d.job_id = j.id
  WHERE j.id > ? AND +j.stage = 'found'
  ORDER BY j.id
  LIMIT ?`;

export const HISTORY_RANGE_SQL = `SELECT job_id, before_json, after_json
  FROM job_fit_history
  WHERE job_id >= ? AND job_id <= ?`;

export const READ_DIRTY_JOBS_SQL = `SELECT j.id, j.title, j.company, j.location, d.description, d.fit_json
  FROM json_each(?) c
  CROSS JOIN jobs j ON j.id = c.value
  CROSS JOIN job_details d ON d.job_id = j.id
  WHERE +j.stage = 'found'`;

export const READ_DIRTY_HISTORY_SQL = `SELECT job_id, before_json, after_json
  FROM job_fit_history
  WHERE job_id IN (SELECT value FROM json_each(?))`;

export const VERSIONS_SQL = `SELECT
  (SELECT data_version FROM pragma_data_version) AS dataVersion,
  (SELECT schema_version FROM pragma_schema_version) AS schemaVersion`;

export const FOUND_STAGE_COUNT_SQL = `SELECT n FROM job_stage_counts WHERE stage = 'found'`;

export type IndexRow = {
  id: number;
  title: string;
  company: string;
  location: string;
  description: string;
  fit_json: string | null;
};

export type HistoryRow = {
  job_id: number;
  before_json: string;
  after_json: string;
};
