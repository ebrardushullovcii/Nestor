import { normalizeEmployerKey } from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";

export const STOPPED_WITHOUT_RECORDED_REASON =
  "Stopped before submitting (reason not recorded in earlier build).";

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
  -- A question for one employer at ask time. A role selection made
  -- while answering a shared question never creates this association.
  question_employer_key TEXT,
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

/**
 * A column of the employer's first mail about the send on row `a`, or NULL
 * without one. Their reply shows the application arrived even when no separate
 * receipt was seen. Mail dated by day only is stored at midday, so half a day
 * around it is that same day; a mailbox that shows only minutes can date an
 * instant reply just before the send.
 */
export const employerMailAfterSend = (column: string) => `(
  SELECT ${column} FROM tracker_events e
  WHERE e.job_id = a.job_id AND e.kind <> 'status' AND e.source = 'mailbox'
    AND COALESCE(e.reply_source, 'mailbox') = 'mailbox'
    AND e.at >= a.submitted_at
      - CASE WHEN e.at_precision = 'day' THEN 43200000 ELSE 60000 END
  ORDER BY e.at, e.id LIMIT 1)`;

/**
 * Checks once recorded "no receipt" for every application they had not matched,
 * including ones whose mail they never read. Those go back to waiting, once per
 * database, so the next check looks for them.
 */
export function reopenUnreadReceiptMisses(db: DatabaseSync): void {
  const key = "mailbox_receipt_dates_read";
  if (
    db.prepare("SELECT 1 FROM job_store_maintenance_meta WHERE key = ?").get(key)
  )
    return;
  db.exec(
    "DELETE FROM application_mailbox_receipts WHERE result = 'no_receipt_observed'",
  );
  db.prepare(
    "INSERT INTO job_store_maintenance_meta (key, value) VALUES (?, '1')",
  ).run(key);
}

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
    options_json, opened_at, resolved_at, answer, answer_scope, question_employer_key, profile_target,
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

const SITE_QUOTA_COOLDOWNS_TABLE = `CREATE TABLE IF NOT EXISTS site_quota_cooldowns (
  origin TEXT NOT NULL,
  quote TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('platform', 'employer', 'unknown')),
  reset_hint TEXT,
  recorded_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  source_application_id INTEGER REFERENCES applications(id) ON DELETE SET NULL,
  employer_key TEXT NOT NULL DEFAULT '',
  employer TEXT,
  reset_kind TEXT NOT NULL DEFAULT 'unknown' CHECK (reset_kind IN ('observed_reset', 'rolling_window', 'unknown')),
  reset_at INTEGER,
  window_hours INTEGER
);`;

/**
 * Migrates legacy origin-keyed `site_quota_cooldowns` rows (`scope IN ('account','site')`)
 * to the employer-aware schema. Legacy rows had no employer scope, so they migrate as
 * `scope = 'unknown'` with `employer`/`employer_key` backfilled from `source_application_id`
 * when available — ensuring pre-upgrade cooldowns never freeze unrelated employers on
 * multi-tenant hosts.
 */
export function migrateSiteQuotaCooldowns(db: DatabaseSync): void {
  const table = db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE type='table' AND name='site_quota_cooldowns'",
    )
    .get() as { sql: string } | undefined;
  if (!table || table.sql.includes("'platform'")) return;
  const legacyRows = db
    .prepare(
      `SELECT q.origin, q.quote, q.reset_hint, q.recorded_at, q.expires_at,
              q.source_application_id, j.company AS source_company
       FROM site_quota_cooldowns q
       LEFT JOIN applications a ON a.id = q.source_application_id
       LEFT JOIN jobs j ON j.id = a.job_id`,
    )
    .all() as Array<{
    origin: string;
    quote: string;
    reset_hint: string | null;
    recorded_at: number;
    expires_at: number;
    source_application_id: number | null;
    source_company: string | null;
  }>;
  db.exec(
    SITE_QUOTA_COOLDOWNS_TABLE.replace(
      "IF NOT EXISTS site_quota_cooldowns",
      "site_quota_cooldowns_scoped",
    ),
  );
  const insert = db.prepare(
    `INSERT INTO site_quota_cooldowns_scoped (
       origin, quote, scope, reset_hint, recorded_at, expires_at,
       source_application_id, employer_key, employer, reset_kind, reset_at, window_hours
     ) VALUES (?, ?, 'unknown', ?, ?, ?, ?, ?, ?, 'unknown', NULL, NULL)`,
  );
  for (const row of legacyRows) {
    const employerName = row.source_company?.trim() || null;
    const employerKey = employerName ? normalizeEmployerKey(employerName) : "";
    insert.run(
      row.origin,
      row.quote,
      row.reset_hint,
      row.recorded_at,
      row.expires_at,
      row.source_application_id,
      employerKey,
      employerKey ? employerName : null,
    );
  }
  db.exec(`
    PRAGMA legacy_alter_table = ON;
    DROP TABLE site_quota_cooldowns;
    ALTER TABLE site_quota_cooldowns_scoped RENAME TO site_quota_cooldowns;
    PRAGMA legacy_alter_table = OFF;
  `);
}

/**
 * The version of the send reviews (application-send-review.ts) as one SQL
 * value: its revision table, plus what another connection committed. Kept in
 * this leaf file so the reviews and the status rule, which import each
 * other's neighbours, read the very same expression.
 */
export const SEND_REVIEW_VERSION_SQL = `(SELECT revision || ':' || data_version
  FROM temp.send_review_revision, pragma_data_version)`;

/**
 * The states whose sends the ledger reviews (application-send-review.ts): an
 * application that stopped, failed or was left unsure of a send. Kept here
 * for the same reason as the version above.
 */
export const SEND_REVIEW_STATES_SQL = "('stopped','failed','uncertain')";

/** The send remains uncertain in the ledger until its receipt is resolved. */
export const RECEIPT_CHECK_PENDING = `(a.state = 'uncertain' AND a.id IN (
  SELECT application_id FROM application_receipt_checks WHERE interruption IS NULL
))`;

/** Scheduled epoch ms when a delayed pending receipt check becomes due, if any. */
export const RECEIPT_CHECK_AT = `CASE WHEN ${RECEIPT_CHECK_PENDING} THEN (
  SELECT check_at FROM application_receipt_checks
  WHERE application_id = a.id AND attempt = a.attempt AND interruption IS NULL
) END`;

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
  -- The facts revision the model last reviewed for this waiting form, and the
  -- revision whose review reopened it (Undo withdraws only that reopening).
  facts_triaged INTEGER NOT NULL DEFAULT 0,
  answer_recheck_revision INTEGER,
  prior_verdict_json TEXT,
  -- 1 when queued as part of a bulk/filter wave (vs an explicit single-job Apply/Retry).
  queued_in_bulk INTEGER NOT NULL DEFAULT 0,
  -- 1 when queued by an unattended wave (Daily run) that must not steal focus on Needs you.
  quiet_needs_you INTEGER NOT NULL DEFAULT 0,
  -- 1 when queued directly from an untouched Daily run shortlist.
  daily_run_owned INTEGER NOT NULL DEFAULT 0,
  -- 1 when an untouched application was paused before attempting due to a site quota cooldown.
  site_quota_paused INTEGER NOT NULL DEFAULT 0,
  -- 1 when the person confirmed applying to this specific explicitly selected job despite a hard eligibility conflict.
  eligibility_conflict_confirmed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS applications_by_updated ON applications(updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS applications_by_state ON applications(state, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS applications_queue ON applications(state, queued_at, id);

-- Only an outage during this particular send schedules a check. A later
-- reopening of an old receipt must never inherit its previous check.
CREATE TABLE IF NOT EXISTS application_receipt_checks (
  application_id INTEGER PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL,
  interruption TEXT CHECK(interruption IN ('stopped','failed')),
  check_at INTEGER
);
CREATE TRIGGER IF NOT EXISTS applications_receipt_check_done
AFTER UPDATE OF state, attempt, submitted_at, posting_closed, disposition ON applications
WHEN OLD.state IN ('running','submitting','uncertain') AND (
  NEW.attempt <> OLD.attempt OR NEW.state NOT IN ('running','submitting','uncertain')
  OR NEW.submitted_at IS NOT NULL OR NEW.posting_closed <> 0 OR NEW.disposition IS NOT NULL
) BEGIN
  DELETE FROM application_receipt_checks WHERE application_id = NEW.id;
END;
-- An armed press can turn out to be an emailed verification step. The
-- original application continues that step. It is not a lost receipt.
CREATE TRIGGER IF NOT EXISTS applications_receipt_check_waiting
AFTER UPDATE OF submission_outcome_json ON applications
WHEN NEW.state='uncertain' AND NEW.submission_outcome_json IS NOT NULL
  AND json_valid(NEW.submission_outcome_json)
  AND json_extract(NEW.submission_outcome_json,'$.browserAction.reason')='awaiting_email_verification'
BEGIN
  DELETE FROM application_receipt_checks WHERE application_id = NEW.id;
END;

-- What the scheduled mailbox check found for a sent application's own receipt
-- email, for the send it was looked up for (send_no, application_sends).
-- Structured result only, never mail text. Another send of the application
-- (a later attempt, a report taken back and made again) is looked for anew.
CREATE TABLE IF NOT EXISTS application_mailbox_receipts (
  application_id INTEGER PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('receipt_observed','no_receipt_observed')),
  received_at INTEGER,
  checked_at INTEGER NOT NULL,
  send_no INTEGER
);

-- Persist the latest edit so a restart during the quiet period keeps the work.
CREATE TABLE IF NOT EXISTS application_facts_revision (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL,
  changed_at INTEGER NOT NULL
);
-- Existing parked applications get one pass with the facts already on disk.
INSERT OR IGNORE INTO application_facts_revision VALUES (1, 1, 0);

-- The person's facts and applying permissions at each revision a waiting form
-- read, so a later review is told exactly what changed since that form last read them.
CREATE TABLE IF NOT EXISTS application_facts_snapshot (
  revision INTEGER PRIMARY KEY,
  profile_json TEXT NOT NULL,
  answers_json TEXT NOT NULL,
  permissions_json TEXT
);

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

-- Durable site- or employer-scoped application quota cooldowns (e.g. platform weekly caps or employer 90-day caps).
${SITE_QUOTA_COOLDOWNS_TABLE}
CREATE UNIQUE INDEX IF NOT EXISTS site_quota_cooldowns_key
  ON site_quota_cooldowns(origin, scope, employer_key);
CREATE INDEX IF NOT EXISTS site_quota_cooldowns_by_expiry ON site_quota_cooldowns(expires_at);

${NEEDS_YOU_TABLE}
CREATE UNIQUE INDEX IF NOT EXISTS needs_you_open_key
  ON needs_you(kind, answer_key, country, site_origin) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS needs_you_site_access ON needs_you(site_origin,id)
  WHERE resolved_at IS NULL AND kind <> 'question';
CREATE INDEX IF NOT EXISTS needs_you_open ON needs_you(id) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS needs_you_by_kind ON needs_you(kind, id) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS needs_you_employer_history ON needs_you(question_employer_key, resolved_at)
  WHERE question_employer_key IS NOT NULL AND resolved_at IS NOT NULL AND answer IS NOT NULL;
-- Answers kept to one employer or role, for the person's list of them.
CREATE INDEX IF NOT EXISTS needs_you_employer_answers ON needs_you(resolved_at, id)
  WHERE answer_scope = 'employer' AND resolved_at IS NOT NULL AND answer IS NOT NULL;
-- The person's later word on an answer kept to one employer or role. The
-- question keeps the answer that was used, so sent applications keep their
-- record; this row only changes what later forms are told. A NULL answer or
-- scope keeps the original. 'role' narrows it to the roles it was given for,
-- 'employer' widens it to every role at that employer, and 'withdrawn' stops
-- later forms reusing it.
CREATE TABLE IF NOT EXISTS employer_answer_edits (
  task_id INTEGER PRIMARY KEY REFERENCES needs_you(id) ON DELETE CASCADE,
  answer TEXT,
  scope TEXT CHECK (scope IN ('employer', 'role', 'withdrawn')),
  updated_at INTEGER NOT NULL
);
-- A reopened or re-answered question is a new answer: an earlier edit never
-- carries over to it.
CREATE TRIGGER IF NOT EXISTS employer_answer_edit_reopened AFTER UPDATE OF resolved_at, answer ON needs_you
WHEN NEW.resolved_at IS NULL OR OLD.answer IS NOT NEW.answer BEGIN
  DELETE FROM employer_answer_edits WHERE task_id = OLD.id;
END;
-- Each change the person made to an answer kept to one employer or role, in
-- order: the answer and use later forms had from then on. Undo removes the
-- change it took back. Edits made before this log have only their latest
-- state in employer_answer_edits.
CREATE TABLE IF NOT EXISTS employer_answer_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES needs_you(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  answer TEXT NOT NULL,
  use TEXT NOT NULL CHECK (use IN ('employer', 'role', 'withdrawn'))
);
CREATE INDEX IF NOT EXISTS employer_answer_history_task ON employer_answer_history(task_id, id);
CREATE TRIGGER IF NOT EXISTS employer_answer_history_reopened AFTER UPDATE OF resolved_at, answer ON needs_you
WHEN NEW.resolved_at IS NULL OR OLD.answer IS NOT NEW.answer BEGIN
  DELETE FROM employer_answer_history WHERE task_id = OLD.id;
END;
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
  -- The asking model's canonical fact for the question this answers, with
  -- its conditions (currency, pay period, tax basis, country, time window).
  fact_key TEXT,
  UNIQUE (answer_key, country, site_origin)
);
CREATE INDEX IF NOT EXISTS form_answers_by_kind ON form_answers(kind,country,site_origin,updated_at DESC);
CREATE INDEX IF NOT EXISTS form_answers_by_prompt ON form_answers(prompt_key,country,site_origin,updated_at DESC);
-- Forgetting a reusable answer also withdraws its exact copies on a
-- resumed form. Keep the original answer and all receipt history intact.
-- Only IDs and the time of the person's action belong here.
CREATE TABLE IF NOT EXISTS forgotten_form_answer_sources (
  task_id INTEGER PRIMARY KEY REFERENCES needs_you(id) ON DELETE CASCADE,
  answer_id INTEGER NOT NULL,
  withdrawn_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS forgotten_form_answer_id ON forgotten_form_answer_sources(answer_id);
-- Undo restores the original AUTOINCREMENT id. A later new answer with
-- the same key is a separate fact and must not revive the old response.
CREATE TRIGGER IF NOT EXISTS forgotten_form_answer_restored AFTER INSERT ON form_answers BEGIN
  DELETE FROM forgotten_form_answer_sources WHERE answer_id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS forgotten_form_answer_reopened AFTER UPDATE OF resolved_at, answer ON needs_you
WHEN NEW.resolved_at IS NULL OR OLD.answer IS NOT NEW.answer BEGIN
  DELETE FROM forgotten_form_answer_sources WHERE task_id = OLD.id;
END;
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
