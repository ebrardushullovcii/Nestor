import type { DatabaseSync } from "node:sqlite";

export const STOPPED_WITHOUT_RECORDED_REASON =
  "Stopped before submitting (reason not recorded in earlier build).";
export const APPLICATION_NOT_SENT_BY_PERSON =
  "You reported that this application was not sent.";

const NEEDS_YOU_TABLE = `CREATE TABLE IF NOT EXISTS needs_you (
  ask_reason_json TEXT,
  blocked_url TEXT,
  page_url TEXT,
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('question', 'sign_in', 'captcha', 'mfa', 'other')),
  answer_key TEXT NOT NULL,
  country TEXT NOT NULL,
  site_origin TEXT NOT NULL,
  prompt TEXT NOT NULL,
  prompt_key TEXT NOT NULL DEFAULT '',
  reuse_prompt INTEGER NOT NULL DEFAULT 0,
  input TEXT NOT NULL CHECK (input IN ('text', 'boolean', 'choice', 'number', 'file')),
  -- A "choice" that takes several options (multi_choice).
  multiple INTEGER NOT NULL DEFAULT 0,
  options_json TEXT NOT NULL,
  opened_at INTEGER NOT NULL,
  resolved_at INTEGER,
  answer TEXT,
  -- Optional links the apply model gives at ask time (Needs you workbench).
  answer_scope TEXT,
  profile_target TEXT,
  fact_key TEXT,
  same_as_task_id INTEGER,
  -- Set aside by the person; never holds up other jobs at the employer.
  parked_at INTEGER
);`;

// A recheck keeps its earlier open cards until the new attempt settles them.
const NO_WAITING_APPLICATION = `NOT EXISTS (
  SELECT 1 FROM application_needs_you n JOIN applications a ON a.id=n.application_id
  WHERE n.task_id=needs_you.id AND n.attempt<=a.attempt
    AND a.state IN ('queued', 'running', 'needs_you', 'failed')
)`;

/** Widen the released kind constraint, retaining row IDs for links, drafts and FTS. */
export function migrateNeedsYouKinds(db: DatabaseSync): void {
  const table = db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE type='table' AND name='needs_you'",
    )
    .get() as { sql: string } | undefined;
  if (!table || table.sql.includes("'other'")) return;
  const columns = `ask_reason_json, blocked_url, page_url, id, kind, answer_key,
    country, site_origin, prompt, prompt_key, reuse_prompt, input, multiple,
    options_json, opened_at, resolved_at, answer, answer_scope, profile_target,
    fact_key, same_as_task_id, parked_at`;
  db.exec(`
    ${NEEDS_YOU_TABLE.replace("IF NOT EXISTS needs_you", "needs_you_expanded")}
    INSERT INTO needs_you_expanded (${columns}) SELECT ${columns} FROM needs_you;
    INSERT INTO sqlite_sequence(name,seq)
      SELECT 'needs_you_expanded',seq FROM sqlite_sequence WHERE name='needs_you'
        AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='needs_you_expanded');
    UPDATE sqlite_sequence SET seq=MAX(seq,COALESCE(
      (SELECT seq FROM sqlite_sequence WHERE name='needs_you'),0
    )) WHERE name='needs_you_expanded';
    -- Other tables' triggers still name needs_you while it is being replaced.
    PRAGMA legacy_alter_table = ON;
    DROP TABLE needs_you;
    ALTER TABLE needs_you_expanded RENAME TO needs_you;
    PRAGMA legacy_alter_table = OFF;
  `);
}

export const APPLICATION_SCHEMA = `
CREATE TABLE IF NOT EXISTS applications (
  posting_closed INTEGER NOT NULL DEFAULT 0,
  disposition TEXT CHECK (disposition IN ('skipped', 'blocked')),
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL UNIQUE REFERENCES jobs(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('confirm_before_submit', 'autonomous_submit')),
  state TEXT NOT NULL CHECK (state IN (
    'queued', 'running', 'needs_you', 'ready', 'submitting',
    'submitted', 'stopped', 'failed', 'uncertain'
  )),
  attempt INTEGER NOT NULL DEFAULT 0,
  queued_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  submitted_at INTEGER,
  error TEXT,
  submission_outcome_id TEXT UNIQUE,
  submission_outcome_json TEXT,
  -- 1 while Open refills a lost page: that run never sends.
  review_refill INTEGER NOT NULL DEFAULT 0,
  -- 1 while the run the person's Send started is queued or running: that
  -- run is told to send the form they reviewed.
  person_send INTEGER NOT NULL DEFAULT 0,
  -- The call ID of the last send request from the sidebar, kept so the same
  -- call never starts a second send.
  send_request TEXT,
  facts_revision INTEGER NOT NULL DEFAULT 0,
  answer_recheck_at INTEGER,
  prior_verdict_json TEXT,
  -- 1 when queued as part of a bulk/filter wave (vs an explicit single-job Apply/Retry).
  queued_in_bulk INTEGER NOT NULL DEFAULT 0,
  -- 1 when queued by an unattended wave (Daily run) that must not steal focus on Needs you.
  quiet_needs_you INTEGER NOT NULL DEFAULT 0,
  -- 1 when queued directly from an untouched Daily run shortlist.
  daily_run_owned INTEGER NOT NULL DEFAULT 0,
  -- 1 when an untouched application was paused before attempting due to a site quota cooldown.
  site_quota_paused INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS applications_by_updated ON applications(updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS applications_by_state ON applications(state, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS applications_queue ON applications(state, queued_at, id);

-- Persist the latest edit so a restart during the quiet period keeps the work.
CREATE TABLE IF NOT EXISTS application_facts_revision (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL,
  changed_at INTEGER NOT NULL
);
-- Existing parked applications get one pass with the facts already on disk.
INSERT OR IGNORE INTO application_facts_revision VALUES (1, 1, 0);

-- Sidebar instructions are rechecked before work and sending, never model text.
CREATE TABLE IF NOT EXISTS application_instructions (
  application_id INTEGER PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('prepare_only', 'confirm_before_submit', 'autonomous_submit'))
);

-- Large preparation details are read only for the selected application.
CREATE TABLE IF NOT EXISTS application_details (
  application_id INTEGER PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL,
  resume_artifact_json TEXT NOT NULL,
  execution_json TEXT,
  review_json TEXT,
  authority_envelope_id TEXT,
  profile_digest TEXT NOT NULL,
  access_recheck INTEGER NOT NULL DEFAULT 0
);
-- 1: session changed; 2: watcher confirmed this page is not held by the person.
CREATE INDEX IF NOT EXISTS application_access_ready ON application_details(application_id) WHERE access_recheck=2;
CREATE TABLE IF NOT EXISTS application_resume_archive (
  application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL,
  resume_artifact_json TEXT NOT NULL,
  PRIMARY KEY (application_id, attempt)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS application_attempt_progress (
  application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL,
  progress_json TEXT NOT NULL,
  PRIMARY KEY (application_id, attempt)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS application_origins (
  application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  origin TEXT NOT NULL,
  PRIMARY KEY (application_id, origin)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS application_origins_by_site ON application_origins(origin, application_id);

-- Durable site-level application quota cooldowns (e.g. account weekly caps).
CREATE TABLE IF NOT EXISTS site_quota_cooldowns (
  origin TEXT PRIMARY KEY,
  quote TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('account', 'site')),
  reset_hint TEXT,
  recorded_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  source_application_id INTEGER REFERENCES applications(id) ON DELETE SET NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS site_quota_cooldowns_by_expiry ON site_quota_cooldowns(expires_at);

${NEEDS_YOU_TABLE}
CREATE UNIQUE INDEX IF NOT EXISTS needs_you_open_key
  ON needs_you(kind, answer_key, country, site_origin) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS needs_you_site_access ON needs_you(site_origin,id)
  WHERE resolved_at IS NULL AND kind <> 'question';
CREATE INDEX IF NOT EXISTS needs_you_open ON needs_you(id) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS needs_you_by_kind ON needs_you(kind, id) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS needs_you_by_prompt ON needs_you(prompt_key,country,site_origin) WHERE kind='question' AND resolved_at IS NULL AND reuse_prompt=1;
CREATE TABLE IF NOT EXISTS needs_you_counts (kind TEXT PRIMARY KEY, n INTEGER NOT NULL) WITHOUT ROWID;
INSERT OR IGNORE INTO needs_you_counts (kind, n) VALUES ('question',0),('sign_in',0),('captcha',0),('mfa',0),('other',0),('saved',0);
CREATE TRIGGER IF NOT EXISTS needs_you_count_insert AFTER INSERT ON needs_you WHEN NEW.resolved_at IS NULL BEGIN
  UPDATE needs_you_counts SET n = n + 1 WHERE kind = NEW.kind;
END;
CREATE TRIGGER IF NOT EXISTS needs_you_count_resolve AFTER UPDATE OF resolved_at ON needs_you
WHEN OLD.resolved_at IS NULL AND NEW.resolved_at IS NOT NULL BEGIN
  UPDATE needs_you_counts SET n = n - 1 WHERE kind = OLD.kind;
END;
CREATE TRIGGER IF NOT EXISTS needs_you_count_reopen AFTER UPDATE OF resolved_at ON needs_you
WHEN OLD.resolved_at IS NOT NULL AND NEW.resolved_at IS NULL BEGIN
  UPDATE needs_you_counts SET n = n + 1 WHERE kind = NEW.kind;
END;
CREATE TRIGGER IF NOT EXISTS needs_you_count_kind AFTER UPDATE OF kind ON needs_you
WHEN OLD.kind <> NEW.kind AND NEW.resolved_at IS NULL AND OLD.resolved_at IS NULL BEGIN
  UPDATE needs_you_counts SET n = n - 1 WHERE kind = OLD.kind;
  UPDATE needs_you_counts SET n = n + 1 WHERE kind = NEW.kind;
END;
CREATE TRIGGER IF NOT EXISTS needs_you_count_delete AFTER DELETE ON needs_you WHEN OLD.resolved_at IS NULL BEGIN
  UPDATE needs_you_counts SET n = n - 1 WHERE kind = OLD.kind;
END;
CREATE TABLE IF NOT EXISTS needs_you_drafts (
  task_id INTEGER PRIMARY KEY REFERENCES needs_you(id) ON DELETE CASCADE,
  answer TEXT NOT NULL, remember INTEGER NOT NULL, revision INTEGER NOT NULL,
  workbench_json TEXT
);
CREATE VIRTUAL TABLE IF NOT EXISTS needs_you_text USING fts5(prompt, content='needs_you', content_rowid='id');
CREATE TRIGGER IF NOT EXISTS needs_you_text_insert AFTER INSERT ON needs_you BEGIN
  INSERT INTO needs_you_text(rowid,prompt) VALUES(NEW.id,NEW.prompt);
END;
CREATE TRIGGER IF NOT EXISTS needs_you_text_delete AFTER DELETE ON needs_you BEGIN
  INSERT INTO needs_you_text(needs_you_text,rowid,prompt) VALUES('delete',OLD.id,OLD.prompt);
END;
CREATE TRIGGER IF NOT EXISTS needs_you_text_update AFTER UPDATE OF prompt ON needs_you BEGIN
  INSERT INTO needs_you_text(needs_you_text,rowid,prompt) VALUES('delete',OLD.id,OLD.prompt);
  INSERT INTO needs_you_text(rowid,prompt) VALUES(NEW.id,NEW.prompt);
END;

CREATE TABLE IF NOT EXISTS application_needs_you (
  application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL,
  field_key TEXT NOT NULL,
  task_id INTEGER NOT NULL REFERENCES needs_you(id) ON DELETE CASCADE,
  question_context_json TEXT,
  PRIMARY KEY (application_id, field_key)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS application_needs_you_by_task
  ON application_needs_you(task_id, application_id);
-- One queue transition caused by an answer. No copy of the answer. An
-- application can acquire a new queue time or attempt for other reasons.
CREATE TABLE IF NOT EXISTS application_answer_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  task_id INTEGER NOT NULL REFERENCES needs_you(id) ON DELETE CASCADE,
  origin TEXT NOT NULL,
  answered_attempt INTEGER NOT NULL,
  queued_at INTEGER NOT NULL,
  started_at INTEGER,
  cancelled_at INTEGER,
  dismissed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS answer_runs_for_application ON application_answer_runs(application_id,id);
CREATE INDEX IF NOT EXISTS answer_runs_for_task ON application_answer_runs(task_id);
CREATE INDEX IF NOT EXISTS answer_runs_visible ON application_answer_runs(id) WHERE dismissed=0;
-- The queue worker increments the attempt when claiming it. Stop followed
-- by a manual retry must never look like the answer started that retry.
CREATE TRIGGER IF NOT EXISTS answer_run_dequeued AFTER UPDATE OF state,queued_at ON applications
WHEN OLD.state='queued' AND (NEW.state<>'queued' OR NEW.queued_at<>OLD.queued_at) BEGIN
  UPDATE application_answer_runs SET
    started_at = CASE WHEN NEW.state='running' AND NEW.attempt=OLD.attempt+1 THEN NEW.updated_at END,
    cancelled_at = CASE WHEN NEW.state<>'running' OR NEW.attempt<>OLD.attempt+1 THEN NEW.updated_at END
  WHERE application_id=OLD.id AND answered_attempt=OLD.attempt AND started_at IS NULL AND cancelled_at IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS answer_run_undone AFTER UPDATE OF resolved_at ON needs_you
WHEN NEW.resolved_at IS NULL AND OLD.resolved_at IS NOT NULL BEGIN
  DELETE FROM application_answer_runs WHERE task_id=OLD.id AND started_at IS NULL;
END;
DROP TRIGGER IF EXISTS application_needs_you_delete;
CREATE TRIGGER application_needs_you_delete AFTER DELETE ON application_needs_you BEGIN
  UPDATE needs_you SET resolved_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
  WHERE id = OLD.task_id AND resolved_at IS NULL AND ${NO_WAITING_APPLICATION};
END;
DROP TRIGGER IF EXISTS application_needs_you_replace;
CREATE TRIGGER application_needs_you_replace AFTER UPDATE OF task_id ON application_needs_you
WHEN OLD.task_id <> NEW.task_id BEGIN
  UPDATE needs_you SET resolved_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
  WHERE id = OLD.task_id AND resolved_at IS NULL AND ${NO_WAITING_APPLICATION};
END;

DROP TRIGGER IF EXISTS applications_stop_tasks;
CREATE TRIGGER applications_stop_tasks AFTER UPDATE OF state ON applications
WHEN NEW.state IN ('stopped', 'submitted', 'uncertain') BEGIN
  UPDATE needs_you SET resolved_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
  WHERE resolved_at IS NULL
    AND id IN (SELECT task_id FROM application_needs_you WHERE application_id = NEW.id)
    AND ${NO_WAITING_APPLICATION};
END;

-- The refill ends with its run; a restart that requeues it keeps it.
CREATE TRIGGER IF NOT EXISTS applications_review_refill_done AFTER UPDATE OF state ON applications
WHEN NEW.review_refill = 1 AND NEW.state NOT IN ('queued', 'running') BEGIN
  UPDATE applications SET review_refill = 0 WHERE id = NEW.id;
END;

-- The person's Send ends with its run; a restart that requeues it keeps it.
CREATE TRIGGER IF NOT EXISTS applications_person_send_done AFTER UPDATE OF state ON applications
WHEN NEW.person_send = 1 AND NEW.state NOT IN ('queued', 'running') BEGIN
  UPDATE applications SET person_send = 0 WHERE id = NEW.id;
END;

-- Site-quota pause applies only while the row remains stopped and unattempted.
DROP TRIGGER IF EXISTS applications_site_quota_paused_done;
CREATE TRIGGER applications_site_quota_paused_done AFTER UPDATE OF state, attempt, submitted_at, disposition, posting_closed ON applications
WHEN NEW.site_quota_paused = 1
  AND (NEW.state <> 'stopped' OR NEW.attempt <> 0 OR NEW.submitted_at IS NOT NULL
    OR NEW.disposition IS NOT NULL OR NEW.posting_closed <> 0)
BEGIN
  UPDATE applications SET site_quota_paused = 0 WHERE id = NEW.id;
END;

-- Apply stops when the person takes the job out of Shortlisted (back to Find
-- jobs, or hidden). Approving or un-approving its resume moves it between
-- Shortlisted's two tabs and never stops Apply: approval is not a condition.
DROP TRIGGER IF EXISTS applications_approval_removed;
DROP TRIGGER IF EXISTS applications_left_shortlisted;
CREATE TRIGGER applications_left_shortlisted AFTER UPDATE OF stage ON jobs
WHEN OLD.stage IN ('shortlisted', 'resume')
  AND NEW.stage NOT IN ('shortlisted', 'resume', 'applied') BEGIN
  UPDATE applications SET state = 'stopped', updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
  WHERE job_id = NEW.id AND state IN ('queued', 'running', 'needs_you', 'ready');
END;

-- Form answer memory belongs to Needs you, never Profile or a workspace blob.
CREATE TABLE IF NOT EXISTS form_answer_undo (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, items_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS form_answers (
  option_fallback_json TEXT,
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  answer_key TEXT NOT NULL,
  country TEXT NOT NULL,
  site_origin TEXT NOT NULL,
  prompt TEXT NOT NULL,
  prompt_key TEXT NOT NULL DEFAULT '',
  answer TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'other',
  label TEXT NOT NULL DEFAULT '',
  role_families_json TEXT NOT NULL DEFAULT '[]',
  proof_entry_ids_json TEXT NOT NULL DEFAULT '[]',
  needs_confirmation INTEGER NOT NULL DEFAULT 0,
  input TEXT NOT NULL,
  options_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (answer_key, country, site_origin)
);
CREATE INDEX IF NOT EXISTS form_answers_by_kind ON form_answers(kind,country,site_origin,updated_at DESC);
CREATE INDEX IF NOT EXISTS form_answers_by_prompt ON form_answers(prompt_key,country,site_origin,updated_at DESC);
CREATE TRIGGER IF NOT EXISTS form_answers_count_insert AFTER INSERT ON form_answers BEGIN
  UPDATE needs_you_counts SET n = n + 1 WHERE kind = 'saved';
END;
CREATE TRIGGER IF NOT EXISTS form_answers_count_delete AFTER DELETE ON form_answers BEGIN
  UPDATE needs_you_counts SET n = n - 1 WHERE kind = 'saved';
END;
CREATE VIRTUAL TABLE IF NOT EXISTS form_answers_text USING fts5(prompt, answer, content='form_answers', content_rowid='id');
CREATE TRIGGER IF NOT EXISTS form_answers_text_insert AFTER INSERT ON form_answers BEGIN
  INSERT INTO form_answers_text(rowid,prompt,answer) VALUES(NEW.id,NEW.prompt,NEW.answer);
END;
CREATE TRIGGER IF NOT EXISTS form_answers_text_delete AFTER DELETE ON form_answers BEGIN
  INSERT INTO form_answers_text(form_answers_text,rowid,prompt,answer) VALUES('delete',OLD.id,OLD.prompt,OLD.answer);
END;
CREATE TRIGGER IF NOT EXISTS form_answers_text_update AFTER UPDATE OF prompt,answer ON form_answers BEGIN
  INSERT INTO form_answers_text(form_answers_text,rowid,prompt,answer) VALUES('delete',OLD.id,OLD.prompt,OLD.answer);
  INSERT INTO form_answers_text(rowid,prompt,answer) VALUES(NEW.id,NEW.prompt,NEW.answer);
END;
`;
