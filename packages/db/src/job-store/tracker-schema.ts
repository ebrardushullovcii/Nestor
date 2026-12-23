import type { DatabaseSync } from "node:sqlite";

export const TRACKER_TABLE = `CREATE TABLE IF NOT EXISTS tracker (
  job_id INTEGER PRIMARY KEY REFERENCES jobs (id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN (
    'applying', 'not_sent', 'applied', 'replied', 'assessment', 'interview', 'offer',
    'rejected', 'withdrawn', 'no_reply'
  )),
  status_at INTEGER NOT NULL,
  status_change_id TEXT,
  status_source TEXT NOT NULL DEFAULT 'manual' CHECK (status_source IN ('apply', 'manual', 'mailbox')),
  manual_status_at INTEGER,
  applied_at INTEGER,
  -- The soonest open interview or reminder, kept by the event triggers.
  next_at INTEGER,
  next_title TEXT,
  -- Set when an inactive row is archived out of the active Applications queue.
  archived_at INTEGER,
  -- With status_source 'mailbox': which automatic check set the status
  -- ('board' for a signed-in job board; NULL or 'mailbox' for mail).
  status_reply_source TEXT CHECK (status_reply_source IN ('mailbox', 'board'))
);`;

export const TRACKER_EVENTS_TABLE = `CREATE TABLE IF NOT EXISTS tracker_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('status', 'reply', 'interview', 'assessment', 'reminder', 'note')),
  at INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  due_at INTEGER,
  done_at INTEGER,
  place TEXT,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'mailbox')),
  edited_at INTEGER,
  message_fingerprint TEXT,
  at_precision TEXT CHECK (at_precision IN ('day', 'unknown')),
  -- With source 'mailbox': which automatic check recorded the event ('board'
  -- for a signed-in job board; NULL or 'mailbox' for mail).
  reply_source TEXT CHECK (reply_source IN ('mailbox', 'board')),
  -- Set to 'day' for date-only deadlines (NULL = exact timestamp).
  due_at_precision TEXT CHECK (due_at_precision IN ('day')),
  -- Prior due_at and timestamp when a mailbox reschedule updated this event in place.
  previous_due_at INTEGER,
  rescheduled_at INTEGER,
  -- Structured status/outcome on interviews and assessments (NULL = open/legacy).
  event_status TEXT CHECK (event_status IN ('open', 'in_progress', 'submitted', 'completed', 'passed', 'failed', 'cancelled'))
);`;

export const TRACKER_EVENTS_INDEXES = `
CREATE INDEX IF NOT EXISTS tracker_events_by_job ON tracker_events (job_id, at DESC, id DESC);
CREATE INDEX IF NOT EXISTS tracker_agenda ON tracker_events (due_at, id) WHERE due_at IS NOT NULL AND done_at IS NULL;
CREATE INDEX IF NOT EXISTS tracker_events_open ON tracker_events (job_id, due_at)
  WHERE due_at IS NOT NULL AND done_at IS NULL;
-- Interviews and replies by day, for Home's charts.
CREATE INDEX IF NOT EXISTS tracker_events_by_kind ON tracker_events (kind, at);
-- Open interviews, assessments and reminders by when they are due, for Home and Schedule.
CREATE INDEX IF NOT EXISTS tracker_events_due ON tracker_events (kind, due_at)
  WHERE due_at IS NOT NULL AND done_at IS NULL;
`;

/**
 * Idempotently widens `tracker_events.kind` CHECK constraint on existing
 * databases to include `'assessment'` and adds Schedule columns while
 * preserving exact row IDs, `sqlite_sequence`, and all 5 indexes.
 */
export function migrateTrackerEventsForAssessments(db: DatabaseSync): void {
  const table = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tracker_events'",
    )
    .get() as { sql: string } | undefined;
  if (!table || table.sql.includes("'assessment'")) return;
  const ownTransaction = !db.isTransaction;
  if (ownTransaction) {
    db.exec("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE");
  }
  try {
    db.exec(
      TRACKER_EVENTS_TABLE.replace(
        "IF NOT EXISTS tracker_events",
        "tracker_events_new",
      ),
    );
    const prevSeqRow = db
      .prepare("SELECT seq FROM sqlite_sequence WHERE name = 'tracker_events'")
      .get() as { seq: number } | undefined;
    const targetColumns = new Set(
      (
        db
          .prepare("SELECT name FROM pragma_table_info('tracker_events_new')")
          .all() as { name: string }[]
      ).map((col) => col.name),
    );
    const sharedColumns = (
      db
        .prepare("SELECT name FROM pragma_table_info('tracker_events')")
        .all() as { name: string }[]
    )
      .map((col) => col.name)
      .filter((name) => targetColumns.has(name));
    const columnList = sharedColumns.join(", ");
    db.exec(`
      INSERT INTO tracker_events_new (${columnList}) SELECT ${columnList} FROM tracker_events;
      PRAGMA legacy_alter_table = ON;
      DROP TABLE tracker_events;
      ALTER TABLE tracker_events_new RENAME TO tracker_events;
      PRAGMA legacy_alter_table = OFF;
    `);
    db.exec("DELETE FROM sqlite_sequence WHERE name = 'tracker_events_new'");
    if (prevSeqRow) {
      const currentSeqRow = db
        .prepare(
          "SELECT seq FROM sqlite_sequence WHERE name = 'tracker_events'",
        )
        .get() as { seq: number } | undefined;
      if (currentSeqRow) {
        if (currentSeqRow.seq < prevSeqRow.seq) {
          db.prepare(
            "UPDATE sqlite_sequence SET seq = ? WHERE name = 'tracker_events'",
          ).run(prevSeqRow.seq);
        }
      } else {
        db.prepare(
          "INSERT INTO sqlite_sequence (name, seq) VALUES ('tracker_events', ?)",
        ).run(prevSeqRow.seq);
      }
    }
    db.exec(TRACKER_EVENTS_INDEXES);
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

export const TRACKER_REPLY_AMBIGUOUS_TABLE = `CREATE TABLE IF NOT EXISTS tracker_reply_ambiguous (
  id INTEGER PRIMARY KEY,
  recorded_at INTEGER NOT NULL,
  outcome TEXT CHECK (outcome IN ('replied', 'assessment', 'assessment_completed', 'interview', 'interview_rescheduled', 'offer', 'rejected')),
  title TEXT,
  summary TEXT,
  at INTEGER,
  at_precision TEXT CHECK (at_precision IN ('day', 'unknown')),
  at_day TEXT,
  due_at INTEGER,
  place TEXT,
  keep_current_status INTEGER NOT NULL DEFAULT 0
);`;

export const TRACKER_REPLY_ASSIGNED_UNDO_TABLE = `CREATE TABLE IF NOT EXISTS tracker_reply_assigned_undo (
  undo_id INTEGER PRIMARY KEY REFERENCES tracker_undo (id) ON DELETE CASCADE,
  ambiguous_id INTEGER NOT NULL,
  recorded_at INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('replied', 'assessment', 'assessment_completed', 'interview', 'interview_rescheduled', 'offer', 'rejected')),
  title TEXT,
  summary TEXT,
  at INTEGER,
  at_precision TEXT CHECK (at_precision IN ('day', 'unknown')),
  at_day TEXT,
  due_at INTEGER,
  place TEXT,
  keep_current_status INTEGER NOT NULL DEFAULT 0,
  candidates_json TEXT NOT NULL
);`;

function rebuildTablePreservingRows(
  db: DatabaseSync,
  tableName: string,
  createSql: string,
): void {
  const tempName = `${tableName}_new`;
  db.exec(createSql.replace(`IF NOT EXISTS ${tableName}`, tempName));
  const targetColumns = new Set(
    (
      db
        .prepare(`SELECT name FROM pragma_table_info('${tempName}')`)
        .all() as { name: string }[]
    ).map((col) => col.name),
  );
  const sharedColumns = (
    db
      .prepare(`SELECT name FROM pragma_table_info('${tableName}')`)
      .all() as { name: string }[]
  )
    .map((col) => col.name)
    .filter((name) => targetColumns.has(name));
  const columnList = sharedColumns.join(", ");
  db.exec(`
    INSERT INTO ${tempName} (${columnList}) SELECT ${columnList} FROM ${tableName};
    PRAGMA legacy_alter_table = ON;
    DROP TABLE ${tableName};
    ALTER TABLE ${tempName} RENAME TO ${tableName};
    PRAGMA legacy_alter_table = OFF;
  `);
}

/**
 * Idempotently widens `tracker_reply_ambiguous.outcome` and
 * `tracker_reply_assigned_undo.outcome` CHECK constraints on existing
 * databases to include `'assessment_completed'` and adds `keep_current_status`.
 */
export function migrateTrackerReplyTablesForAssessmentCompleted(
  db: DatabaseSync,
): void {
  const targets: readonly [string, string][] = [
    ["tracker_reply_ambiguous", TRACKER_REPLY_AMBIGUOUS_TABLE],
    ["tracker_reply_assigned_undo", TRACKER_REPLY_ASSIGNED_UNDO_TABLE],
  ];
  const pending = targets.filter(([name]) => {
    const row = db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(name) as { sql: string } | undefined;
    return Boolean(row && !row.sql.includes("'assessment_completed'"));
  });
  if (pending.length === 0) return;
  const ownTransaction = !db.isTransaction;
  if (ownTransaction) {
    db.exec("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE");
  }
  try {
    for (const [name, createSql] of pending) {
      rebuildTablePreservingRows(db, name, createSql);
    }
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

/**
 * The Applications tracker, beside Apply's `applications` table: where each
 * application stands after it is sent, its replies, interviews, reminders,
 * notes and tags. Apply's table keeps the work state; triggers here only add
 * a tracker row when Apply queues a job and keep its sent/not-sent state in sync.
 */
export const TRACKER_SCHEMA = `
${TRACKER_TABLE}
CREATE INDEX IF NOT EXISTS tracker_by_status ON tracker (status, status_at DESC, job_id DESC);
CREATE INDEX IF NOT EXISTS tracker_by_recent ON tracker (status_at DESC, job_id DESC);
CREATE INDEX IF NOT EXISTS tracker_by_applied ON tracker (applied_at DESC, job_id DESC);
CREATE INDEX IF NOT EXISTS tracker_by_next ON tracker (next_at, job_id) WHERE next_at IS NOT NULL;
-- The Applied and Next sorts order by these exact expressions (tracker.ts),
-- so a page reads them in index order instead of sorting every row.
CREATE INDEX IF NOT EXISTS tracker_by_applied_order ON tracker (COALESCE(applied_at, 0) DESC, job_id DESC);
CREATE INDEX IF NOT EXISTS tracker_by_next_order ON tracker (COALESCE(next_at, 9007199254740991), job_id);
CREATE INDEX IF NOT EXISTS tracker_by_status_applied ON tracker (status, COALESCE(applied_at, 0) DESC, job_id DESC);
CREATE INDEX IF NOT EXISTS tracker_by_status_next ON tracker (status, COALESCE(next_at, 9007199254740991), job_id);
CREATE INDEX IF NOT EXISTS tracker_archived ON tracker (archived_at DESC, job_id DESC) WHERE archived_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS tracker_counts (
  status TEXT PRIMARY KEY,
  n INTEGER NOT NULL
) WITHOUT ROWID;
INSERT OR IGNORE INTO tracker_counts (status, n) VALUES
  ('applying', 0), ('not_sent', 0), ('applied', 0), ('replied', 0), ('assessment', 0),
  ('interview', 0), ('offer', 0), ('rejected', 0), ('withdrawn', 0), ('no_reply', 0);
DROP TRIGGER IF EXISTS tracker_count_insert;
CREATE TRIGGER tracker_count_insert AFTER INSERT ON tracker
WHEN NEW.archived_at IS NULL BEGIN
  UPDATE tracker_counts SET n = n + 1 WHERE status = NEW.status;
END;
DROP TRIGGER IF EXISTS tracker_count_delete;
CREATE TRIGGER tracker_count_delete AFTER DELETE ON tracker
WHEN OLD.archived_at IS NULL BEGIN
  UPDATE tracker_counts SET n = n - 1 WHERE status = OLD.status;
END;
DROP TRIGGER IF EXISTS tracker_count_status;
CREATE TRIGGER tracker_count_status AFTER UPDATE OF status, archived_at ON tracker
WHEN OLD.status <> NEW.status OR (OLD.archived_at IS NULL) <> (NEW.archived_at IS NULL) BEGIN
  UPDATE tracker_counts SET n = n - 1 WHERE status = OLD.status AND OLD.archived_at IS NULL;
  UPDATE tracker_counts SET n = n + 1 WHERE status = NEW.status AND NEW.archived_at IS NULL;
END;

-- Replies, interviews, assessments, reminders, notes, and each status change.
${TRACKER_EVENTS_TABLE}
${TRACKER_EVENTS_INDEXES}

-- Privacy-safe latest reply check status (no raw email content, headers or codes).
-- mailbox_url keeps only the webmail root that last worked (origin and account
-- path, never a message, folder or search URL). full_check_started_at is when the
-- last completed check of every sent application began.
CREATE TABLE IF NOT EXISTS tracker_reply_checks (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  status TEXT NOT NULL CHECK (status IN ('idle', 'running', 'completed', 'unavailable', 'failed')),
  started_at INTEGER,
  finished_at INTEGER,
  checked_applications INTEGER NOT NULL DEFAULT 0,
  updated_applications INTEGER NOT NULL DEFAULT 0,
  added_events INTEGER NOT NULL DEFAULT 0,
  updated_events INTEGER NOT NULL DEFAULT 0,
  ambiguous_count INTEGER NOT NULL DEFAULT 0,
  undo_id INTEGER,
  availability TEXT CHECK (availability IN ('available', 'signed_out', 'unavailable', 'no_applications', 'ai_unavailable')),
  summary TEXT,
  error TEXT,
  mailbox_url TEXT,
  full_check_started_at INTEGER,
  -- Mailbox changes up to this undo id were reviewed; later ones are offered.
  reviewed_through INTEGER NOT NULL DEFAULT 0
);

-- Replies a check could not attribute to one role, kept until the person
-- assigns or dismisses them. Only the paraphrased update Nestor records on
-- assignment, as for any reply; never the subject, sender, date text or the
-- reader's explanation.
${TRACKER_REPLY_AMBIGUOUS_TABLE}

-- Only local job IDs and, per role, the one-way fingerprint the message
-- would be recorded under; never the mailbox subject, sender or explanation.
-- message_index is the tracker_reply_ambiguous id.
CREATE TABLE IF NOT EXISTS tracker_reply_candidates (
  message_index INTEGER NOT NULL,
  job_id INTEGER NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  fingerprint TEXT,
  PRIMARY KEY (message_index, job_id)
) WITHOUT ROWID;
-- Candidates kept before replies were stored keep their group as a reply
-- whose content is unknown.
INSERT OR IGNORE INTO tracker_reply_ambiguous (id, recorded_at)
  SELECT DISTINCT message_index,
    COALESCE((SELECT finished_at FROM tracker_reply_checks WHERE id = 1), 0)
  FROM tracker_reply_candidates;

-- Safe snapshot of an ambiguous reply assigned by the person, tied to its
-- tracker_undo entry so Undo can restore the ambiguous reply and clear its
-- candidate dedupe fingerprints. Stores only the already-safe paraphrased
-- fields and opaque candidate fingerprints; never raw email text, subjects,
-- senders or the reader's explanation.
${TRACKER_REPLY_ASSIGNED_UNDO_TABLE}

-- Opaque SHA-256 fingerprints processed by reply checking so repeats and restarts never duplicate:
-- mailbox messages, and job-board statuses (keyed apart, on the role and outcome only).
CREATE TABLE IF NOT EXISTS tracker_reply_dedupe (
  fingerprint TEXT PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  event_id INTEGER,
  kind TEXT NOT NULL,
  recorded_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tracker_reply_dedupe_by_job ON tracker_reply_dedupe (job_id);

CREATE TABLE IF NOT EXISTS tracker_tags (
  tag TEXT NOT NULL,
  job_id INTEGER NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  PRIMARY KEY (tag, job_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS tracker_tags_by_job ON tracker_tags (job_id, tag);

-- Individual tracker changes Undo can put back without overwriting later edits.
CREATE TABLE IF NOT EXISTS tracker_undo (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  items_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tracker_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  filter_json TEXT NOT NULL,
  sort TEXT NOT NULL
);

-- Apply queued the job: it is being applied to (or already not_sent on direct terminal insert).
DROP TRIGGER IF EXISTS tracker_on_queue;
CREATE TRIGGER tracker_on_queue AFTER INSERT ON applications BEGIN
  INSERT OR IGNORE INTO tracker (job_id, status, status_at)
  VALUES (
    NEW.job_id,
    CASE
      WHEN NEW.submitted_at IS NULL AND (
        (NEW.state = 'failed' AND NEW.disposition IS NULL)
        OR NEW.state = 'stopped'
        OR NEW.posting_closed = 1
        OR NEW.disposition = 'skipped'
      ) THEN 'not_sent'
      ELSE 'applying'
    END,
    NEW.queued_at
  );
END;
-- Apply stopped, failed, closed or skipped without sending: move unsent row to 'not_sent'.
DROP TRIGGER IF EXISTS tracker_on_not_sent;
CREATE TRIGGER tracker_on_not_sent AFTER UPDATE OF state, posting_closed, disposition ON applications
WHEN NEW.submitted_at IS NULL AND (
  (NEW.state = 'failed' AND NEW.disposition IS NULL)
  OR NEW.state = 'stopped'
  OR NEW.posting_closed = 1
  OR NEW.disposition = 'skipped'
) BEGIN
  UPDATE tracker SET status = 'not_sent', status_at = NEW.updated_at
  WHERE job_id = NEW.job_id AND status = 'applying' AND applied_at IS NULL;
END;
-- Apply resumed or retried an unsent application: move 'not_sent' back to 'applying' and unarchive.
DROP TRIGGER IF EXISTS tracker_on_resume;
CREATE TRIGGER tracker_on_resume AFTER UPDATE OF state, posting_closed, disposition ON applications
WHEN NEW.submitted_at IS NULL
  AND NEW.posting_closed = 0
  AND COALESCE(NEW.disposition, '') <> 'skipped'
  AND (
    NEW.state IN ('queued', 'running', 'needs_you', 'ready', 'submitting', 'uncertain')
    OR (NEW.state = 'failed' AND NEW.disposition = 'blocked')
  )
BEGIN
  UPDATE tracker SET status = 'applying', status_at = NEW.updated_at, archived_at = NULL
  WHERE job_id = NEW.job_id AND status = 'not_sent' AND applied_at IS NULL;
END;
-- Apply sent it: the application is out and the job leaves Shortlisted.
DROP TRIGGER IF EXISTS tracker_on_submit;
CREATE TRIGGER tracker_on_submit AFTER UPDATE OF state ON applications
WHEN NEW.state = 'submitted' AND OLD.state <> 'submitted' BEGIN
  INSERT OR IGNORE INTO tracker (job_id, status, status_at, status_source)
  VALUES (NEW.job_id, 'applying', NEW.updated_at, 'apply');
  UPDATE tracker SET status = 'applied', status_at = COALESCE(NEW.submitted_at, NEW.updated_at),
    status_source = 'apply', manual_status_at = NULL,
    applied_at = COALESCE(NEW.submitted_at, NEW.updated_at)
  WHERE job_id = NEW.job_id AND status IN ('applying', 'not_sent');
  UPDATE jobs
  SET stage = 'applied',
      stage_at = COALESCE(NEW.submitted_at, NEW.updated_at),
      fit_stale = 0,
      hide_owner = NULL,
      closed_from_stage = NULL,
      stage_note = NULL
  WHERE id = NEW.job_id AND (
    stage <> 'applied'
    OR fit_stale <> 0
    OR hide_owner IS NOT NULL
    OR closed_from_stage IS NOT NULL
    OR stage_note IS NOT NULL
  );
  UPDATE resumes
  SET state = 'ready',
      error = NULL,
      rewrite_if_unsent = 1
  WHERE job_id = NEW.job_id
    AND state IN ('queued', 'writing')
    AND draft_json IS NOT NULL;
END;

DROP TRIGGER IF EXISTS tracker_on_revised_submission;
CREATE TRIGGER tracker_on_revised_submission AFTER UPDATE OF state ON applications
WHEN OLD.state = 'submitted' AND NEW.state <> 'submitted' AND NOT EXISTS (
  SELECT 1 FROM applications WHERE job_id = NEW.job_id AND state = 'submitted'
) BEGIN
  UPDATE tracker SET
    status = CASE
      WHEN (NEW.state = 'failed' AND NEW.disposition IS NULL)
        OR NEW.state = 'stopped'
        OR NEW.posting_closed = 1
        OR NEW.disposition = 'skipped'
      THEN 'not_sent'
      ELSE 'applying'
    END,
    applied_at = NULL,
    status_at = NEW.updated_at, status_change_id = NULL
  WHERE job_id = NEW.job_id AND status = 'applied';
  UPDATE jobs SET stage = 'shortlisted', stage_at = NEW.updated_at
  WHERE id = NEW.job_id AND stage = 'applied';
END;

-- A sent job's resume is left as it went out: one that waited to be written
-- again is called ready, and edits to the Profile pass it by, each leaving a
-- mark. Once it is certain that nothing was sent, whichever way that came
-- out, the marked one waits to be written again, or Apply could take it. A
-- send still being checked, or stopped before that was known, is not certain.
DROP TRIGGER IF EXISTS resumes_once_unsent;
CREATE TRIGGER resumes_once_unsent AFTER UPDATE OF state, submission_outcome_json ON applications
WHEN NEW.state NOT IN ('submitted', 'uncertain', 'submitting')
  AND COALESCE(CASE WHEN json_valid(NEW.submission_outcome_json)
    THEN json_extract(NEW.submission_outcome_json, '$.outcome') END, 'not_submitted') = 'not_submitted'
BEGIN
  UPDATE resumes
  SET state = 'queued', error = NULL, approved_at = NULL, pdf_path = NULL,
      rewrite_if_unsent = 0
  WHERE job_id = NEW.job_id AND rewrite_if_unsent = 1;
END;
DROP TRIGGER IF EXISTS resumes_written_anew;
CREATE TRIGGER resumes_written_anew AFTER UPDATE OF draft_json, approved_at ON resumes
WHEN NEW.rewrite_if_unsent = 1 AND (
  NEW.draft_json IS NOT OLD.draft_json
  OR (NEW.approved_at IS NOT NULL AND NEW.approved_at IS NOT OLD.approved_at)
) BEGIN
  UPDATE resumes SET rewrite_if_unsent = 0 WHERE job_id = NEW.job_id;
END;

-- The soonest open interview, assessment or reminder, so lists sort and Home counts by it.
DROP TRIGGER IF EXISTS tracker_next_insert;
CREATE TRIGGER tracker_next_insert AFTER INSERT ON tracker_events
WHEN NEW.kind IN ('interview', 'assessment', 'reminder') AND NEW.due_at IS NOT NULL BEGIN
  UPDATE tracker SET (next_at, next_title) = (
    SELECT due_at, title FROM tracker_events
    WHERE job_id = NEW.job_id AND kind IN ('interview', 'assessment', 'reminder')
      AND due_at IS NOT NULL AND done_at IS NULL
    ORDER BY due_at, id LIMIT 1
  ) WHERE job_id = NEW.job_id;
END;
DROP TRIGGER IF EXISTS tracker_next_update;
CREATE TRIGGER tracker_next_update AFTER UPDATE OF due_at, done_at, title, kind ON tracker_events
WHEN OLD.kind IN ('interview', 'assessment', 'reminder') OR NEW.kind IN ('interview', 'assessment', 'reminder') BEGIN
  UPDATE tracker SET (next_at, next_title) = (
    SELECT due_at, title FROM tracker_events
    WHERE job_id = NEW.job_id AND kind IN ('interview', 'assessment', 'reminder')
      AND due_at IS NOT NULL AND done_at IS NULL
    ORDER BY due_at, id LIMIT 1
  ) WHERE job_id = NEW.job_id;
END;
DROP TRIGGER IF EXISTS tracker_next_delete;
CREATE TRIGGER tracker_next_delete AFTER DELETE ON tracker_events
WHEN OLD.kind IN ('interview', 'assessment', 'reminder') AND OLD.due_at IS NOT NULL BEGIN
  UPDATE tracker SET (next_at, next_title) = (
    SELECT due_at, title FROM tracker_events
    WHERE job_id = OLD.job_id AND kind IN ('interview', 'assessment', 'reminder')
      AND due_at IS NOT NULL AND done_at IS NULL
    ORDER BY due_at, id LIMIT 1
  ) WHERE job_id = OLD.job_id;
END;

-- Older builds could select a dated note or reply as the next reminder.
-- Only repair derived dates still pointing at one of those events.
UPDATE tracker SET (next_at, next_title) = (
  SELECT due_at, title FROM tracker_events
  WHERE job_id = tracker.job_id AND kind IN ('interview', 'assessment', 'reminder')
    AND due_at IS NOT NULL AND done_at IS NULL
  ORDER BY due_at, id LIMIT 1
)
WHERE next_at IS NOT NULL AND EXISTS (
  SELECT 1 FROM tracker_events e
  WHERE e.job_id = tracker.job_id AND e.due_at = tracker.next_at
    AND e.done_at IS NULL AND e.kind NOT IN ('interview', 'assessment', 'reminder')
    AND e.title = tracker.next_title
);

-- Confirmed applied jobs must not retain obsolete hidden metadata from earlier
-- triage or bulk moves.
UPDATE jobs
SET hide_owner = NULL,
    closed_from_stage = NULL,
    stage_note = NULL
WHERE stage = 'applied'
  AND (
    hide_owner IS NOT NULL
    OR closed_from_stage IS NOT NULL
    OR stage_note IS NOT NULL
  );
`;
