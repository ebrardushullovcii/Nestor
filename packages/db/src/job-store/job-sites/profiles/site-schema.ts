import { SITE_PROFILE_STEP } from "./site-profile-steps";

export const JOB_SITES_SCHEMA = `
CREATE TABLE IF NOT EXISTS job_site_undo (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, items_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS job_sites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL COLLATE NOCASE,
  url TEXT NOT NULL UNIQUE,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  provider TEXT,
  lane TEXT NOT NULL DEFAULT 'auto' CHECK (lane IN ('auto', 'http', 'browser')),
  health TEXT NOT NULL DEFAULT 'unknown' CHECK (health IN ('unknown', 'healthy', 'needs_sign_in', 'blocked', 'failed')),
  last_searched_at TEXT,
  sign_in_state TEXT NOT NULL DEFAULT 'unknown' CHECK (sign_in_state IN ('unknown', 'not_required', 'required', 'signed_in')),
  custom_instructions TEXT,
  instruction_status TEXT NOT NULL DEFAULT 'missing',
  validated_instruction_id TEXT,
  draft_instruction_id TEXT,
  last_debug_run_id TEXT,
  last_verified_at TEXT,
  stale_reason TEXT,
  added_by TEXT NOT NULL DEFAULT 'user' CHECK (added_by IN ('user', 'assistant')),
  batch_id TEXT,
  added_reason TEXT,
  added_request_summary TEXT,
  site_profile_json TEXT,
  attention INTEGER GENERATED ALWAYS AS (health IN ('needs_sign_in', 'blocked', 'failed') OR instruction_status IN ('stale', 'unsupported')) STORED
);
CREATE INDEX IF NOT EXISTS job_sites_label ON job_sites(label, id);
CREATE INDEX IF NOT EXISTS job_sites_enabled ON job_sites(enabled, label, id);
CREATE INDEX IF NOT EXISTS job_sites_attention ON job_sites(attention, label, id);
CREATE INDEX IF NOT EXISTS job_sites_provider ON job_sites(provider, label, id);
CREATE INDEX IF NOT EXISTS job_sites_lane ON job_sites(lane, label, id);
CREATE INDEX IF NOT EXISTS job_sites_health ON job_sites(health, label, id);
CREATE INDEX IF NOT EXISTS job_sites_searched ON job_sites(last_searched_at, id);
CREATE INDEX IF NOT EXISTS job_sites_sign_in ON job_sites(sign_in_state, label, id);
CREATE INDEX IF NOT EXISTS job_sites_batch_id ON job_sites(batch_id, id);
CREATE INDEX IF NOT EXISTS job_sites_profile_steps ON job_sites(label, id) WHERE ${SITE_PROFILE_STEP};
CREATE VIRTUAL TABLE IF NOT EXISTS job_sites_fts USING fts5(label, url, content='job_sites', content_rowid='rowid', tokenize='trigram');
CREATE TRIGGER IF NOT EXISTS job_sites_fts_add AFTER INSERT ON job_sites BEGIN
  INSERT INTO job_sites_fts(rowid, label, url) VALUES (new.rowid, new.label, new.url);
END;
CREATE TRIGGER IF NOT EXISTS job_sites_fts_remove AFTER DELETE ON job_sites BEGIN
  INSERT INTO job_sites_fts(job_sites_fts, rowid, label, url) VALUES ('delete', old.rowid, old.label, old.url);
END;
CREATE TRIGGER IF NOT EXISTS job_sites_fts_update AFTER UPDATE OF label, url ON job_sites BEGIN
  INSERT INTO job_sites_fts(job_sites_fts, rowid, label, url) VALUES ('delete', old.rowid, old.label, old.url);
  INSERT INTO job_sites_fts(rowid, label, url) VALUES (new.rowid, new.label, new.url);
END;
`;
