import {
  ACTIVE_OR_OPEN_APPLICATION,
  ALWAYS_TERMINAL_FIT_OUTCOME,
} from "../../fit/fit-rules";

export const JOBS_TABLE = `
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY,
  stage TEXT NOT NULL CHECK (stage IN ('found', 'hidden', 'shortlisted', 'resume', 'applied')),
  stage_at INTEGER NOT NULL,
  -- why it is in its stage when the app put it there (a search hid it)
  stage_note TEXT,
  hide_owner TEXT CHECK (hide_owner IN ('person','age_retention','closed_listing','ineligible_listing')),
  closed_from_stage TEXT CHECK (closed_from_stage IN ('found','shortlisted','resume')),
  verified_open_at INTEGER,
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
  last_seen_by TEXT,
  location_fit_pending INTEGER NOT NULL DEFAULT 0,
  source_label TEXT NOT NULL,
  source_count INTEGER NOT NULL DEFAULT 1,
  url TEXT NOT NULL,
  apply_url TEXT
);`;

export const JOBS = `${JOBS_TABLE}
CREATE INDEX IF NOT EXISTS jobs_by_fit ON jobs (stage, fit_score DESC, CASE WHEN posted_at > 0 THEN posted_at ELSE found_at END DESC, found_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS jobs_by_found ON jobs (stage, found_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS jobs_by_posted ON jobs (stage, posted_at DESC, found_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS jobs_by_stage_at ON jobs (stage, stage_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS jobs_by_search ON jobs (found_by, stage, fit_score DESC, CASE WHEN posted_at > 0 THEN posted_at ELSE found_at END DESC, found_at DESC, id DESC);
-- A work-mode filter reads one range per stored mask in each order
-- (job-list.ts toFilterRanges), never the whole stage.
CREATE INDEX IF NOT EXISTS jobs_by_mode_fit ON jobs (stage, work_modes, fit_score DESC, CASE WHEN posted_at > 0 THEN posted_at ELSE found_at END DESC, found_at DESC, id DESC);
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
CREATE INDEX IF NOT EXISTS job_details_followed_url
  ON job_details (job_id)
  WHERE instr(facts_json, 'applyLinkFollowedUrl') > 0;
CREATE TRIGGER IF NOT EXISTS listing_fit_stale AFTER UPDATE OF description, seniority, employment_type, salary_min, salary_max, salary_currency ON job_details
WHEN OLD.description IS NOT NEW.description OR OLD.seniority IS NOT NEW.seniority OR OLD.employment_type IS NOT NEW.employment_type OR OLD.salary_min IS NOT NEW.salary_min OR OLD.salary_max IS NOT NEW.salary_max OR OLD.salary_currency IS NOT NEW.salary_currency
BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.job_id AND stage NOT IN ('shortlisted','resume','applied') AND hide_owner IS NOT 'closed_listing' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=jobs.id AND (a.submitted_at IS NOT NULL OR a.state IN ('queued','running','submitting','needs_you','ready','submitted','uncertain'))); END;
CREATE TRIGGER IF NOT EXISTS listing_row_fit_stale AFTER UPDATE OF title, company, location, work_modes, salary_text ON jobs
WHEN OLD.title IS NOT NEW.title OR OLD.company IS NOT NEW.company OR OLD.location IS NOT NEW.location OR OLD.work_modes IS NOT NEW.work_modes OR OLD.salary_text IS NOT NEW.salary_text
BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.id AND stage NOT IN ('shortlisted','resume','applied') AND hide_owner IS NOT 'closed_listing' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=jobs.id AND (a.submitted_at IS NOT NULL OR a.state IN ('queued','running','submitting','needs_you','ready','submitted','uncertain'))); END;
CREATE TRIGGER IF NOT EXISTS listing_read_fit_stale AFTER UPDATE OF facts_json ON job_details
WHEN json_extract(OLD.facts_json, '$.fullListingRead') IS NOT json_extract(NEW.facts_json, '$.fullListingRead')
BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.job_id AND stage NOT IN ('shortlisted','resume','applied') AND hide_owner IS NOT 'closed_listing' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=jobs.id AND (a.submitted_at IS NOT NULL OR a.state IN ('queued','running','submitting','needs_you','ready','submitted','uncertain'))); END;
CREATE TRIGGER IF NOT EXISTS listing_card_fit_stale AFTER UPDATE OF facts_json ON job_details
WHEN json_extract(OLD.facts_json, '$.listingCardText') IS NOT json_extract(NEW.facts_json, '$.listingCardText')
 OR json_extract(OLD.facts_json, '$.postingDateEvidence.card.text') IS NOT json_extract(NEW.facts_json, '$.postingDateEvidence.card.text')
 OR json_extract(OLD.facts_json, '$.postingDateEvidence.detail.text') IS NOT json_extract(NEW.facts_json, '$.postingDateEvidence.detail.text')
 OR json_extract(OLD.facts_json, '$.employerPosting') IS NOT json_extract(NEW.facts_json, '$.employerPosting')
 OR json_extract(OLD.facts_json, '$.listingLocation') IS NOT json_extract(NEW.facts_json, '$.listingLocation')
 OR json_extract(OLD.facts_json, '$.atsAvailabilityEvidence.reason') IS NOT json_extract(NEW.facts_json, '$.atsAvailabilityEvidence.reason')
 OR json_extract(OLD.facts_json, '$.atsAvailabilityEvidence.status') IS NOT json_extract(NEW.facts_json, '$.atsAvailabilityEvidence.status')
 OR json_extract(OLD.facts_json, '$.atsAvailabilityEvidence.requestedUrl') IS NOT json_extract(NEW.facts_json, '$.atsAvailabilityEvidence.requestedUrl')
 OR json_extract(OLD.facts_json, '$.atsAvailabilityEvidence.observedUrl') IS NOT json_extract(NEW.facts_json, '$.atsAvailabilityEvidence.observedUrl')
 OR json_extract(OLD.facts_json, '$.applyLinkRedirectEvidence.requestedUrl') IS NOT json_extract(NEW.facts_json, '$.applyLinkRedirectEvidence.requestedUrl')
 OR json_extract(OLD.facts_json, '$.applyLinkRedirectEvidence.landedUrl') IS NOT json_extract(NEW.facts_json, '$.applyLinkRedirectEvidence.landedUrl')
 OR coalesce(json_extract(OLD.facts_json, '$.applyLinkRedirectEvidence.differentHost'), 0) IS NOT coalesce(json_extract(NEW.facts_json, '$.applyLinkRedirectEvidence.differentHost'), 0)
 OR coalesce(json_extract(OLD.facts_json, '$.applyLinkRedirectEvidence.genericOrNonPosting'), 0) IS NOT coalesce(json_extract(NEW.facts_json, '$.applyLinkRedirectEvidence.genericOrNonPosting'), 0)
 OR (json_extract(NEW.facts_json, '$.activeFeedEvidence.absentFromLatestCompleteRead') = 1
     AND json_extract(OLD.facts_json, '$.activeFeedEvidence.sourceId') IS NOT json_extract(NEW.facts_json, '$.activeFeedEvidence.sourceId'))
 OR coalesce(json_extract(OLD.facts_json, '$.activeFeedEvidence.absentFromLatestCompleteRead'), 0) IS NOT coalesce(json_extract(NEW.facts_json, '$.activeFeedEvidence.absentFromLatestCompleteRead'), 0)
 OR json_extract(OLD.facts_json, '$.sourcePostingDates') IS NOT json_extract(NEW.facts_json, '$.sourcePostingDates')
BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.job_id AND stage NOT IN ('shortlisted','resume','applied') AND hide_owner IS NOT 'closed_listing' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=jobs.id AND (a.submitted_at IS NOT NULL OR a.state IN ('queued','running','submitting','needs_you','ready','submitted','uncertain'))); END;
CREATE TRIGGER IF NOT EXISTS listing_apply_url_fit_stale AFTER UPDATE OF apply_url ON jobs
WHEN OLD.apply_url IS NOT NEW.apply_url
BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.id AND stage NOT IN ('shortlisted','resume','applied') AND hide_owner IS NOT 'closed_listing' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=jobs.id AND (a.submitted_at IS NOT NULL OR a.state IN ('queued','running','submitting','needs_you','ready','submitted','uncertain'))); END;
CREATE TRIGGER IF NOT EXISTS listing_date_fit_stale AFTER UPDATE OF posted_at ON jobs
WHEN OLD.posted_at IS NOT NEW.posted_at
BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.id AND stage NOT IN ('shortlisted','resume','applied') AND hide_owner IS NOT 'closed_listing' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=jobs.id AND (a.submitted_at IS NOT NULL OR a.state IN ('queued','running','submitting','needs_you','ready','submitted','uncertain'))); END;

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

export const SEARCHES = `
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

// A locked job keeps its score while Apply reads the employer page. Either
// lock may be released last. Keep the evidence pending until setFit commits,
// including if the person shortlists the job again before Fit runs.
const wakeLocationFit = (
  id: "NEW.id" | "OLD.job_id",
) => `UPDATE jobs SET fit_stale = 1
  WHERE id IN (
    SELECT j.id FROM jobs j WHERE j.id = ${id}
      AND j.location_fit_pending = 1 AND j.fit_stale NOT IN (1, 2, 5)
      AND j.stage = 'found' AND j.hide_owner IS NOT 'closed_listing'
      AND NOT ${ACTIVE_OR_OPEN_APPLICATION} AND NOT ${ALWAYS_TERMINAL_FIT_OUTCOME}
  );`;

export const LOCATION_FIT_SCHEMA = `
CREATE TRIGGER IF NOT EXISTS location_fit_return AFTER UPDATE OF stage ON jobs
WHEN NEW.stage = 'found' AND OLD.stage <> 'found' AND NEW.location_fit_pending = 1
BEGIN ${wakeLocationFit("NEW.id")} END;
CREATE TRIGGER IF NOT EXISTS location_fit_application AFTER UPDATE OF state, submitted_at ON applications
WHEN OLD.state IS NOT NEW.state OR OLD.submitted_at IS NOT NEW.submitted_at
BEGIN ${wakeLocationFit("OLD.job_id")} END;
CREATE TRIGGER IF NOT EXISTS location_fit_removed AFTER DELETE ON applications
BEGIN ${wakeLocationFit("OLD.job_id")} END;
`;
