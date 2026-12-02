import { PROFILE_EDIT_DRAFT_SCHEMA } from "./profile-edit-draft";
import { PROFILE_IMPORT_SCHEMA } from "./profile-import-store";
import { SEARCH_SOURCES_SCHEMA } from "./search-sources";
import { SOURCE_ACCESS_SCHEMA } from "./source-access";
import { PROFILE_SCHEMA } from "./profile-store";
import { PREFERENCES_SCHEMA } from "./preferences-store";
import { PROFILE_WORKFLOW_SCHEMA } from "./profile-workspace";
import { SITE_INSTRUCTIONS_SCHEMA } from "./site-instructions";
import { ACTIVITY_CONTROL_SCHEMA } from "./activity-control";
import { SEND_GUARDS_SCHEMA } from "./send-guards";
import { PREPARED_FORMS_SCHEMA } from "./prepared-forms";
/**
 * The Job Finder store: one SQLite file, one row per job.
 *
 * Everything a screen lists, filters, sorts or counts is a real column with an
 * index behind it; long text and detail-only facts sit in `job_details`.
 *
 * The file holds a person's real job hunt, so a new build never starts it
 * over and there is no version to bump. Every change is an additive step that
 * runs on each open and does nothing once applied:
 * - A new table, index or trigger is another `IF NOT EXISTS` entry in
 *   `JOB_STORE_SCHEMA` (`job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE
 *   CASCADE` for a table about jobs).
 * - A new column goes in its `CREATE TABLE` for new files and in
 *   `JOB_STORE_ADDED_COLUMNS` for files that already exist. SQLite adds it
 *   with its default, so a `NOT NULL` column needs one.
 * - Nothing renames, drops or redefines an existing column or table. A change
 *   that can't be made by adding needs a new table, filled from the old one.
 * `schema.test.ts` holds every column released files have and fails when one
 * goes missing or a new one isn't listed below.
 */
import type { DatabaseSync } from "node:sqlite";

import { JOB_SITES_SCHEMA } from "./job-sites";
import { TRACKER_SCHEMA, TRACKER_TABLE } from "./tracker-schema";
import { APPLICATION_SCHEMA } from "./application-schema";
import { SEEN_CARDS_SCHEMA } from "./seen-cards";
import { LISTING_CARD_EVIDENCE_SCHEMA } from "./listing-card-evidence";

/**
 * The layout the store keeps from. A file from before it (an earlier
 * development layout) is retained separately; from this version on, its rows
 * are upgraded in place.
 */
export const JOB_STORE_KEPT_FROM_VERSION = 6;

// Import receipts survive Reset everything, so retained old files never
// resurrect data the person intentionally cleared.
export const LEGACY_WORKSPACE_SCHEMA = `
CREATE TABLE IF NOT EXISTS legacy_workspace_imports(source TEXT PRIMARY KEY,completed_at TEXT NOT NULL,counts_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS legacy_workspace_jobs(old_id TEXT PRIMARY KEY,job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE);
`;

export interface AddedColumn {
  table: string;
  column: string;
  /** What follows the name in `ALTER TABLE … ADD COLUMN`. */
  definition: string;
}

/** Columns added to tables after their release, in the order they came. */
export const JOB_STORE_ADDED_COLUMNS: readonly AddedColumn[] = [
  {
    table: "applications",
    column: "posting_closed",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  {
    table: "jobs",
    column: "fit_stale",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  {
    table: "jobs",
    column: "hide_owner",
    definition:
      "TEXT CHECK (hide_owner IN ('person','age_retention','closed_listing'))",
  },
  {
    table: "searches",
    column: "already_saved",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  { table: "job_move_items", column: "from_hide_owner", definition: "TEXT" },
  { table: "resume_changes", column: "before_stage_at", definition: "INTEGER" },
  { table: "resume_changes", column: "after_stage_at", definition: "INTEGER" },
  { table: "resume_changes", column: "after_move_id", definition: "INTEGER" },
  // SQLite cannot widen a CHECK later, so the column names both outcomes
  // now: a saved rule's skip, and the blocked site that the next change records.
  {
    table: "applications",
    column: "disposition",
    definition: "TEXT CHECK (disposition IN ('skipped', 'blocked'))",
  },
  { table: "form_answers", column: "option_fallback_json", definition: "TEXT" },
  { table: "needs_you", column: "blocked_url", definition: "TEXT" },
  { table: "needs_you", column: "page_url", definition: "TEXT" },
  {
    table: "application_needs_you",
    column: "question_context_json",
    definition: "TEXT",
  },
  { table: "needs_you", column: "ask_reason_json", definition: "TEXT" },
  {
    table: "needs_you",
    column: "multiple",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  {
    table: "applications",
    column: "review_refill",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  {
    table: "applications",
    column: "person_send",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  { table: "applications", column: "send_request", definition: "TEXT" },
  {
    table: "applications",
    column: "facts_revision",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  // Empty means Standard (speedLevelOf), as in a file that never had it.
  { table: "profile_settings", column: "speed_level", definition: "TEXT" },
  // Empty means off, as in a file from before the browser permissions.
  {
    table: "profile_settings",
    column: "ai_behavior_browser_permissions_solve_captchas",
    definition: "INTEGER",
  },
  // A few-word form of fit_summary for narrow rows; empty in older rows.
  { table: "jobs", column: "fit_short", definition: "TEXT" },
  {
    table: "profile_settings",
    column: "ai_behavior_browser_permissions_sign_in",
    definition: "INTEGER",
  },
  {
    table: "profile_settings",
    column: "ai_behavior_browser_permissions_google_sign_in",
    definition: "INTEGER",
  },
  {
    table: "profile_settings",
    column: "ai_behavior_browser_permissions_create_accounts",
    definition: "INTEGER",
  },
  // Why the source's last attempt failed; a resume tries it again.
  { table: "search_source_queue", column: "failure", definition: "TEXT" },
  { table: "search_listing_queue", column: "completed_as", definition: "TEXT" },
  {
    table: "search_listing_queue",
    column: "browser_read",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  { table: "search_sources", column: "full_reads", definition: "INTEGER" },
  { table: "search_sources", column: "partial_reads", definition: "INTEGER" },
  { table: "fit_context", column: "scoring_fingerprint", definition: "TEXT" },
  // The person's work rule in their own words; empty in older files.
  {
    table: "profile",
    column: "work_eligibility_work_authorization_in_own_words",
    definition: "TEXT",
  },
  // Whether the saved pay is before or after tax; empty means not said.
  {
    table: "profile_goals",
    column: "compensation_tax_basis",
    definition: "TEXT",
  }, // Postal address and date of birth for application forms; empty in older files.
  { table: "profile", column: "street_address", definition: "TEXT" },
  { table: "profile", column: "postal_code", definition: "TEXT" },
  { table: "profile", column: "date_of_birth", definition: "TEXT" },
];

const JOBS = `
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY,
  stage TEXT NOT NULL CHECK (stage IN ('found', 'hidden', 'shortlisted', 'resume', 'applied')),
  stage_at INTEGER NOT NULL,
  -- why it is in its stage when the app put it there (a search hid it)
  stage_note TEXT,
  hide_owner TEXT CHECK (hide_owner IN ('person','age_retention','closed_listing')),
  title TEXT NOT NULL,
  company TEXT NOT NULL,
  location TEXT NOT NULL,
  -- remote 1, hybrid 2, onsite 4, flexible 8
  work_modes INTEGER NOT NULL DEFAULT 0,
  salary_text TEXT,
  -- -1 until scored, so the fit order needs no NULL handling
  fit_score INTEGER NOT NULL DEFAULT -1,
  fit_summary TEXT,
  fit_short TEXT,
  fit_stale INTEGER NOT NULL DEFAULT 0,
  -- 0 when the listing shows no date
  posted_at INTEGER NOT NULL DEFAULT 0,
  found_at INTEGER NOT NULL,
  seen_at INTEGER NOT NULL,
  found_by TEXT,
  source_label TEXT NOT NULL,
  source_count INTEGER NOT NULL DEFAULT 1,
  url TEXT NOT NULL,
  apply_url TEXT
);
CREATE INDEX IF NOT EXISTS jobs_by_fit ON jobs (stage, fit_score DESC, found_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS jobs_by_found ON jobs (stage, found_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS jobs_by_posted ON jobs (stage, posted_at DESC, found_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS jobs_by_stage_at ON jobs (stage, stage_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS jobs_by_search ON jobs (found_by, stage, fit_score DESC, found_at DESC, id DESC);
-- A work-mode filter reads one range per stored mask in each order
-- (job-list.ts toFilterRanges), never the whole stage.
CREATE INDEX IF NOT EXISTS jobs_by_mode_fit ON jobs (stage, work_modes, fit_score DESC, found_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS jobs_by_mode_found ON jobs (stage, work_modes, found_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS jobs_by_mode_posted ON jobs (stage, work_modes, posted_at DESC, found_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS jobs_by_mode_stage_at ON jobs (stage, work_modes, stage_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS jobs_pending_fit ON jobs (stage, fit_stale, fit_score DESC, found_at DESC);
CREATE INDEX IF NOT EXISTS jobs_waiting_fit ON jobs (stage, fit_score DESC, found_at DESC) WHERE fit_score=-1 OR fit_stale=1;
CREATE TABLE IF NOT EXISTS fit_context (id INTEGER PRIMARY KEY CHECK (id=1), fingerprint TEXT NOT NULL, scoring_fingerprint TEXT);

CREATE TABLE IF NOT EXISTS job_stage_counts (
  stage TEXT PRIMARY KEY,
  n INTEGER NOT NULL
) WITHOUT ROWID;
INSERT OR IGNORE INTO job_stage_counts (stage, n) VALUES
  ('found', 0), ('hidden', 0), ('shortlisted', 0), ('resume', 0), ('applied', 0);
CREATE TRIGGER IF NOT EXISTS jobs_count_insert AFTER INSERT ON jobs BEGIN
  UPDATE job_stage_counts SET n = n + 1 WHERE stage = NEW.stage;
END;
CREATE TRIGGER IF NOT EXISTS jobs_count_delete AFTER DELETE ON jobs BEGIN
  UPDATE job_stage_counts SET n = n - 1 WHERE stage = OLD.stage;
END;
CREATE TRIGGER IF NOT EXISTS jobs_count_stage AFTER UPDATE OF stage ON jobs
WHEN OLD.stage <> NEW.stage BEGIN
  UPDATE job_stage_counts SET n = n - 1 WHERE stage = OLD.stage;
  UPDATE job_stage_counts SET n = n + 1 WHERE stage = NEW.stage;
END;

CREATE VIRTUAL TABLE IF NOT EXISTS jobs_text USING fts5(
  title, company, location, content = 'jobs', content_rowid = 'rowid'
);
CREATE TRIGGER IF NOT EXISTS jobs_text_insert AFTER INSERT ON jobs BEGIN
  INSERT INTO jobs_text (rowid, title, company, location)
  VALUES (NEW.rowid, NEW.title, NEW.company, NEW.location);
END;
CREATE TRIGGER IF NOT EXISTS jobs_text_delete AFTER DELETE ON jobs BEGIN
  INSERT INTO jobs_text (jobs_text, rowid, title, company, location)
  VALUES ('delete', OLD.rowid, OLD.title, OLD.company, OLD.location);
END;
CREATE TRIGGER IF NOT EXISTS jobs_text_update AFTER UPDATE OF title, company, location ON jobs BEGIN
  INSERT INTO jobs_text (jobs_text, rowid, title, company, location)
  VALUES ('delete', OLD.rowid, OLD.title, OLD.company, OLD.location);
  INSERT INTO jobs_text (rowid, title, company, location)
  VALUES (NEW.rowid, NEW.title, NEW.company, NEW.location);
END;

CREATE TABLE IF NOT EXISTS job_details (
  job_id INTEGER PRIMARY KEY REFERENCES jobs (id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  summary TEXT,
  seniority TEXT,
  employment_type TEXT,
  salary_min REAL,
  salary_max REAL,
  salary_currency TEXT,
  facts_json TEXT NOT NULL DEFAULT '{}',
  fit_json TEXT
);
CREATE TRIGGER IF NOT EXISTS listing_fit_stale AFTER UPDATE OF description, seniority, employment_type, salary_min, salary_max, salary_currency ON job_details
WHEN OLD.description IS NOT NEW.description OR OLD.seniority IS NOT NEW.seniority OR OLD.employment_type IS NOT NEW.employment_type OR OLD.salary_min IS NOT NEW.salary_min OR OLD.salary_max IS NOT NEW.salary_max OR OLD.salary_currency IS NOT NEW.salary_currency
BEGIN UPDATE jobs SET fit_stale=1 WHERE id=NEW.job_id; END;
CREATE TRIGGER IF NOT EXISTS listing_row_fit_stale AFTER UPDATE OF title, company, location, work_modes, salary_text ON jobs
WHEN OLD.title IS NOT NEW.title OR OLD.company IS NOT NEW.company OR OLD.location IS NOT NEW.location OR OLD.work_modes IS NOT NEW.work_modes OR OLD.salary_text IS NOT NEW.salary_text
BEGIN UPDATE jobs SET fit_stale=1 WHERE id=NEW.id; END;
CREATE TRIGGER IF NOT EXISTS listing_read_fit_stale AFTER UPDATE OF facts_json ON job_details
WHEN json_extract(OLD.facts_json, '$.fullListingRead') IS NOT json_extract(NEW.facts_json, '$.fullListingRead')
BEGIN UPDATE jobs SET fit_stale=1 WHERE id=NEW.job_id; END;
CREATE TRIGGER IF NOT EXISTS listing_date_fit_stale AFTER UPDATE OF posted_at ON jobs
WHEN OLD.posted_at IS NOT NEW.posted_at
BEGIN UPDATE jobs SET fit_stale=1 WHERE id=NEW.id; END;

-- Each site that lists the job. A job seen on two sites is one job.
CREATE TABLE IF NOT EXISTS job_sightings (
  job_id INTEGER NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  site TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_label TEXT NOT NULL,
  apply_url TEXT,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (job_id, url)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS job_sightings_by_site ON job_sightings (job_id, site);

-- Identity keys: a found job that shares a key with a saved one is that job.
CREATE TABLE IF NOT EXISTS job_keys (
  key TEXT PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs (id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS job_keys_by_job ON job_keys (job_id);

-- Recent moves, so Undo puts each job back where it was.
CREATE TABLE IF NOT EXISTS job_moves (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  to_stage TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS job_move_items (
  move_id INTEGER NOT NULL REFERENCES job_moves (id) ON DELETE CASCADE,
  job_id INTEGER NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  from_stage TEXT NOT NULL,
  from_stage_at INTEGER NOT NULL,
  from_stage_note TEXT,
  from_hide_owner TEXT,
  PRIMARY KEY (move_id, job_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS job_move_items_by_job ON job_move_items (job_id);
`;

const SEARCHES = `
CREATE TABLE IF NOT EXISTS searches (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('running', 'done', 'stopped', 'failed')),
  settings_json TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  sources_total INTEGER NOT NULL DEFAULT 0,
  sources_done INTEGER NOT NULL DEFAULT 0,
  found INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  merged INTEGER NOT NULL DEFAULT 0,
  already_saved INTEGER NOT NULL DEFAULT 0,
  scored INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
CREATE INDEX IF NOT EXISTS searches_by_start ON searches (started_at DESC);
`;

/**
 * A shortlisted job's resume. The draft is one JSON document because only the
 * editor reads it; what a list shows or filters on is a column.
 */
const RESUMES = `
CREATE TABLE IF NOT EXISTS resumes (
  job_id INTEGER PRIMARY KEY REFERENCES jobs (id) ON DELETE CASCADE,
  level TEXT NOT NULL CHECK (level IN ('original', 'light', 'tailored', 'aggressive')),
  state TEXT NOT NULL CHECK (state IN ('queued', 'writing', 'ready', 'failed')),
  updated_at INTEGER NOT NULL,
  error TEXT,
  draft_json TEXT,
  -- What the last level change replaced, for its Undo: {level, draft, approvedAt, pdfPath}
  previous_json TEXT,
  approved_at INTEGER,
  pdf_path TEXT
);
CREATE INDEX IF NOT EXISTS resumes_by_state ON resumes (state, updated_at);
CREATE TABLE IF NOT EXISTS resume_changes (
  id TEXT PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  before_json TEXT NOT NULL,
  before_stage TEXT NOT NULL,
    before_stage_at INTEGER,
  after_stage TEXT NOT NULL,
    after_stage_at INTEGER,
    after_move_id INTEGER,
  expected_updated_at INTEGER NOT NULL,
  undone_at INTEGER
);
CREATE INDEX IF NOT EXISTS resume_changes_by_job ON resume_changes(job_id);
CREATE TABLE IF NOT EXISTS resume_pdf_assets (
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  approved_at INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  PRIMARY KEY (job_id, path, approved_at)
) WITHOUT ROWID;
`;

/**
 * Idempotent startup reconciliation for pre-fix rows that contradict current
 * invariants. Runs inside `openJobStore`'s `BEGIN IMMEDIATE` transaction after
 * all tables, added columns, and triggers exist, and touches only rows matching
 * exact legacy-bug predicates.
 */
const LEGACY_STATE_RECONCILIATION = `
-- 1. Legacy declined applications stuck in 'ready' without sends/filled forms.
UPDATE applications
SET state = 'stopped',
    updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE state = 'ready'
  AND submitted_at IS NULL
  AND submission_outcome_id IS NULL
  AND submission_outcome_json IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM application_attempt_progress p
    WHERE p.application_id = applications.id
      AND p.attempt = applications.attempt
      AND json_valid(p.progress_json)
      AND COALESCE(json_array_length(p.progress_json, '$.sends'), 0) > 0
  )
  AND (
    error LIKE '%Did not apply:%'
    OR (
      error LIKE 'The model finished without sending:%'
      AND NOT EXISTS (
        SELECT 1 FROM application_details d
        WHERE d.application_id = applications.id
          AND d.attempt = applications.attempt
          AND d.review_json IS NOT NULL
          AND json_valid(d.review_json)
          AND (
            COALESCE(json_array_length(d.review_json, '$.answers'), 0) > 0
            OR COALESCE(json_array_length(d.review_json, '$.attachments'), 0) > 0
            OR json_extract(d.review_json, '$.letter') IS NOT NULL
            OR COALESCE(json_extract(d.review_json, '$.intermediateSaved'), 0) != 0
          )
      )
    )
  );

-- 2. Legacy closed-posting jobs still in shortlisted/resume (via posting_closed,
-- closed stage_note, or closed-posting error without a submitted application).
-- Matches job-store.ts closeFoundUrls convention (stage='hidden', hide_owner='closed_listing').
UPDATE jobs
SET stage = 'hidden',
    hide_owner = 'closed_listing',
    stage_at = CAST(unixepoch('subsec') * 1000 AS INTEGER),
    stage_note = CASE
      WHEN stage_note LIKE 'Closed:%' THEN stage_note
      ELSE 'Closed: this vacancy is no longer accepting applications.'
    END
WHERE stage IN ('shortlisted', 'resume')
  AND (hide_owner IS NULL OR hide_owner = 'closed_listing')
  AND NOT EXISTS (
    SELECT 1 FROM applications submitted_app
    WHERE submitted_app.job_id = jobs.id
      AND submitted_app.submitted_at IS NOT NULL
  )
  AND (
    EXISTS (
      SELECT 1 FROM applications a
      WHERE a.job_id = jobs.id
        AND a.submitted_at IS NULL
        AND (
          a.posting_closed = 1
          OR a.error LIKE 'The posting is closed:%'
        )
    )
    OR stage_note LIKE 'Closed:%'
    OR EXISTS (
      SELECT 1 FROM resumes r
      WHERE r.job_id = jobs.id
        AND r.state = 'failed'
        AND r.error LIKE '%The posting is closed:%'
    )
  );

-- 3a. Reconcile job_sites wrongly marked 'needs_sign_in' solely from a legacy
-- non-auth Cloudflare/security check ('blocked') or search truncation ('healthy') card.
UPDATE job_sites
SET health = CASE
      WHEN EXISTS (
        SELECT 1 FROM needs_you t
        WHERE t.resolved_at IS NULL
          AND t.kind = 'sign_in'
          AND t.answer_key LIKE 'source-access:%'
          AND (
            t.answer_key = 'source-access:' || job_sites.id
            OR EXISTS (
              SELECT 1 FROM source_needs_you sn
              WHERE sn.task_id = t.id AND sn.source_id = job_sites.id
            )
          )
          AND t.prompt LIKE '%Cloudflare%'
      ) THEN 'blocked'
      ELSE 'healthy'
    END,
    sign_in_state = CASE
      WHEN sign_in_state = 'required' THEN 'unknown'
      ELSE sign_in_state
    END
WHERE health = 'needs_sign_in'
  AND EXISTS (
    SELECT 1 FROM needs_you t
    WHERE t.resolved_at IS NULL
      AND t.kind = 'sign_in'
      AND t.answer_key LIKE 'source-access:%'
      AND (
        t.answer_key = 'source-access:' || job_sites.id
        OR EXISTS (
          SELECT 1 FROM source_needs_you sn
          WHERE sn.task_id = t.id AND sn.source_id = job_sites.id
        )
      )
      AND (
        t.prompt LIKE '%Cloudflare%'
        OR t.prompt LIKE '%Stopped early after reading%'
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM needs_you other
    WHERE other.resolved_at IS NULL
      AND other.kind = 'sign_in'
      AND other.answer_key LIKE 'source-access:%'
      AND (
        other.answer_key = 'source-access:' || job_sites.id
        OR EXISTS (
          SELECT 1 FROM source_needs_you sn2
          WHERE sn2.task_id = other.id AND sn2.source_id = job_sites.id
        )
      )
      AND other.prompt NOT LIKE '%Cloudflare%'
      AND other.prompt NOT LIKE '%Stopped early after reading%'
  );

-- 3b. Resolve stale source-access sign_in cards whose site is already healthy/signed_in
-- or whose prompt describes a search truncation or Cloudflare check rather than sign-in.
UPDATE needs_you
SET resolved_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE resolved_at IS NULL
  AND kind = 'sign_in'
  AND answer_key LIKE 'source-access:%'
  AND (
    prompt LIKE '%Stopped early after reading%'
    OR prompt LIKE '%Cloudflare%'
    OR EXISTS (
      SELECT 1 FROM job_sites s
      WHERE (
        needs_you.answer_key = 'source-access:' || s.id
        OR EXISTS (
          SELECT 1 FROM source_needs_you sn
          WHERE sn.task_id = needs_you.id AND sn.source_id = s.id
        )
      )
        AND (s.health = 'healthy' OR s.sign_in_state = 'signed_in')
    )
  );
-- 4. Legacy tracker rows for never-sent stopped, failed, closed, or skipped applications
-- (including rows previously moved to 'withdrawn' with applied_at IS NULL or 'failed' left in 'applying').
UPDATE tracker
SET status = 'not_sent',
    status_at = COALESCE(
      (SELECT a.updated_at FROM applications a WHERE a.job_id = tracker.job_id),
      status_at
    )
WHERE status IN ('applying', 'withdrawn')
  AND applied_at IS NULL
  AND EXISTS (
    SELECT 1 FROM applications a
    WHERE a.job_id = tracker.job_id
      AND a.submitted_at IS NULL
      AND (
        (a.state = 'failed' AND a.disposition IS NULL)
        OR a.state = 'stopped'
        OR a.posting_closed = 1
        OR a.disposition = 'skipped'
      )
  );
UPDATE tracker_counts
SET n = (SELECT COUNT(*) FROM tracker WHERE tracker.status = tracker_counts.status);

-- 5. Deduplicate (application_id, task_id) rows in application_needs_you,
-- keeping the newest attempt (and deterministic field_key tie-break), and
-- prevent future inserts or task consolidations from creating duplicates.
DELETE FROM application_needs_you
WHERE EXISTS (
  SELECT 1 FROM application_needs_you newer
  WHERE newer.application_id = application_needs_you.application_id
    AND newer.task_id = application_needs_you.task_id
    AND (
      newer.attempt > application_needs_you.attempt
      OR (
        newer.attempt = application_needs_you.attempt
        AND newer.field_key > application_needs_you.field_key
      )
    )
);
DROP TRIGGER IF EXISTS application_needs_you_dedupe_insert;
CREATE TRIGGER application_needs_you_dedupe_insert AFTER INSERT ON application_needs_you BEGIN
  DELETE FROM application_needs_you
  WHERE application_id = NEW.application_id
    AND task_id = NEW.task_id
    AND field_key <> NEW.field_key;
END;
DROP TRIGGER IF EXISTS application_needs_you_dedupe_update;
CREATE TRIGGER application_needs_you_dedupe_update AFTER UPDATE OF task_id ON application_needs_you BEGIN
  DELETE FROM application_needs_you
  WHERE application_id = NEW.application_id
    AND task_id = NEW.task_id
    AND field_key <> NEW.field_key;
END;

-- 6. Retire legacy pre-PR-#578 duplicate jobs rows in found/shortlisted/resume
-- that have no application of their own when their normalized url/apply_url
-- matches another job that already has an application row.
WITH raw_urls(job_id, raw_url) AS (
  SELECT id, url FROM jobs WHERE url IS NOT NULL AND trim(url) <> ''
  UNION ALL
  SELECT id, apply_url FROM jobs WHERE apply_url IS NOT NULL AND trim(apply_url) <> ''
  UNION ALL
  SELECT job_id, url FROM job_sightings WHERE url IS NOT NULL AND trim(url) <> ''
  UNION ALL
  SELECT job_id, apply_url FROM job_sightings WHERE apply_url IS NOT NULL AND trim(apply_url) <> ''
),
step1(job_id, u) AS (
  SELECT
    job_id,
    CASE
      WHEN lower(trim(raw_url)) LIKE 'https://%' THEN substr(lower(trim(raw_url)), 9)
      WHEN lower(trim(raw_url)) LIKE 'http://%' THEN substr(lower(trim(raw_url)), 8)
      ELSE lower(trim(raw_url))
    END
  FROM raw_urls
),
step2(job_id, u) AS (
  SELECT
    job_id,
    CASE WHEN instr(u, '#') > 0 THEN substr(u, 1, instr(u, '#') - 1) ELSE u END
  FROM step1
),
step3(job_id, u) AS (
  SELECT
    job_id,
    CASE
      WHEN instr(u, '?') > 0
        AND u NOT LIKE '%?gh_jid=%' AND u NOT LIKE '%&gh_jid=%'
        AND u NOT LIKE '%?job_id=%' AND u NOT LIKE '%&job_id=%'
        AND u NOT LIKE '%?jobid=%' AND u NOT LIKE '%&jobid=%'
        AND u NOT LIKE '%?jid=%' AND u NOT LIKE '%&jid=%'
        AND u NOT LIKE '%?id=%' AND u NOT LIKE '%&id=%'
        AND u NOT LIKE '%?posting=%' AND u NOT LIKE '%&posting=%'
        AND u NOT LIKE '%?vacancy=%' AND u NOT LIKE '%&vacancy=%'
        AND u NOT LIKE '%?req=%' AND u NOT LIKE '%&req=%'
        AND u NOT LIKE '%?reqid=%' AND u NOT LIKE '%&reqid=%'
        AND u NOT LIKE '%?position=%' AND u NOT LIKE '%&position=%'
        AND u NOT LIKE '%?opening=%' AND u NOT LIKE '%&opening=%'
      THEN substr(u, 1, instr(u, '?') - 1)
      ELSE u
    END
  FROM step2
),
step4(job_id, u) AS (
  SELECT
    job_id,
    rtrim(
      CASE
        WHEN rtrim(u, '/') LIKE '%/application'
          AND instr(substr(rtrim(u, '/'), instr(rtrim(u, '/'), '/') + 1), '/') > 0
        THEN substr(rtrim(u, '/'), 1, length(rtrim(u, '/')) - 12)
        ELSE rtrim(u, '/')
      END,
      '/'
    )
  FROM step3
),
posting_keys(job_id, norm_url) AS (
  SELECT DISTINCT job_id, u
  FROM step4
  WHERE u <> ''
    AND (
      instr(u, '?') > 0
      OR (
        instr(u, '/') > 0
        AND instr(substr(u, instr(u, '/') + 1), '/') > 0
      )
    )
),
applied_keys(job_id, norm_url) AS (
  SELECT pk.job_id, pk.norm_url
  FROM posting_keys pk
  WHERE EXISTS (
    SELECT 1 FROM applications a
    WHERE a.job_id = pk.job_id
  )
)
UPDATE jobs
SET stage = 'hidden',
    hide_owner = 'closed_listing',
    stage_at = CAST(unixepoch('subsec') * 1000 AS INTEGER),
    stage_note = 'Duplicate of an existing application posting.'
WHERE stage IN ('found', 'shortlisted', 'resume')
  AND NOT EXISTS (
    SELECT 1 FROM applications own_app
    WHERE own_app.job_id = jobs.id
  )
  AND EXISTS (
    SELECT 1
    FROM posting_keys candidate_key
    JOIN applied_keys existing_key
      ON existing_key.norm_url = candidate_key.norm_url
     AND existing_key.job_id <> jobs.id
    WHERE candidate_key.job_id = jobs.id
  );
UPDATE job_stage_counts
SET n = (SELECT COUNT(*) FROM jobs WHERE jobs.stage = job_stage_counts.stage);

-- 7. Backfill legacy failed applications that were recorded with a NULL or blank error.
UPDATE applications
SET error = 'Application stopped with an unrecorded error before completion.'
WHERE state = 'failed'
  AND (error IS NULL OR trim(error) = '');
`;

/**
 * Idempotently widens `tracker.status` CHECK constraint on existing databases
 * to include `'not_sent'`, preserving all rows inside a transaction. Indexes,
 * triggers and `tracker_counts` are recreated/resynced by `JOB_STORE_SCHEMA`.
 */
export function migrateTrackerStatuses(db: DatabaseSync): void {
  const table = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tracker'",
    )
    .get() as { sql: string } | undefined;
  if (!table || table.sql.includes("'not_sent'")) return;
  const ownTransaction = !db.isTransaction;
  if (ownTransaction) {
    db.exec("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE");
  }
  try {
    const columns =
      "job_id, status, status_at, status_change_id, applied_at, next_at, next_title";
    db.exec(`
      ${TRACKER_TABLE.replace("IF NOT EXISTS tracker", "tracker_expanded")}
      INSERT INTO tracker_expanded (${columns}) SELECT ${columns} FROM tracker;
      PRAGMA legacy_alter_table = ON;
      DROP TABLE tracker;
      ALTER TABLE tracker_expanded RENAME TO tracker;
      PRAGMA legacy_alter_table = OFF;
    `);
    if (ownTransaction) {
      db.exec("COMMIT; PRAGMA foreign_keys = ON");
    }
  } catch (error) {
    if (ownTransaction) {
      if (db.isTransaction) db.exec("ROLLBACK");
      db.exec("PRAGMA foreign_keys = ON");
    }
    throw error;
  }
}

export const JOB_STORE_SCHEMA: readonly string[] = [
  JOBS,
  SEARCHES,
  RESUMES,
  APPLICATION_SCHEMA,
  SEEN_CARDS_SCHEMA,
  LISTING_CARD_EVIDENCE_SCHEMA,
  TRACKER_SCHEMA,
  JOB_SITES_SCHEMA,
  SOURCE_ACCESS_SCHEMA,
  SEARCH_SOURCES_SCHEMA,
  PROFILE_SCHEMA,
  PREFERENCES_SCHEMA,
  PROFILE_WORKFLOW_SCHEMA,
  PROFILE_EDIT_DRAFT_SCHEMA,
  PROFILE_IMPORT_SCHEMA,
  SITE_INSTRUCTIONS_SCHEMA,
  ACTIVITY_CONTROL_SCHEMA,
  SEND_GUARDS_SCHEMA,
  PREPARED_FORMS_SCHEMA,
  LEGACY_WORKSPACE_SCHEMA,
  LEGACY_STATE_RECONCILIATION,
];
