import { RESUME_SOURCE_REFS_SCHEMA } from "../../documents/resume-source-refs";

/**
 * A shortlisted job's resume. The draft is one JSON document because only the
 * editor reads it; what a list shows or filters on is a column.
 */
export const RESUMES = `
CREATE TABLE IF NOT EXISTS resumes (
  job_id INTEGER PRIMARY KEY REFERENCES jobs (id) ON DELETE CASCADE,
  level TEXT NOT NULL CHECK (level IN ('original', 'light', 'tailored', 'aggressive')),
  state TEXT NOT NULL CHECK (state IN ('queued', 'writing', 'ready', 'failed')),
  updated_at INTEGER NOT NULL,
  error TEXT,
  recoverable_read INTEGER NOT NULL DEFAULT 0,
  posting_result_json TEXT,
  -- 1 on a sent job's resume that would have been written again: see resumes_once_unsent.
  rewrite_if_unsent INTEGER NOT NULL DEFAULT 0,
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
CREATE INDEX IF NOT EXISTS resume_changes_active_pdf ON resume_changes (
  CASE WHEN json_valid(before_json) THEN json_extract(before_json, '$.pdf_path') END,
  CASE WHEN json_valid(before_json) THEN json_extract(before_json, '$.pdf_sha256') END
) WHERE undone_at IS NULL AND before_json IS NOT NULL AND json_valid(before_json) AND json_extract(before_json, '$.pdf_path') IS NOT NULL;
CREATE TABLE IF NOT EXISTS resume_pdf_assets (
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  approved_at INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  PRIMARY KEY (job_id, path, approved_at)
) WITHOUT ROWID;
${RESUME_SOURCE_REFS_SCHEMA}
`;
