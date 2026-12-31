/**
 * What was true when an application was sent, kept apart from the rows that
 * keep changing afterwards: the job's score, its listing, its resume.
 *
 * One row per send of an application, numbered in the order they were
 * recorded and written once. The triggers refuse every later write, whatever
 * the statement's own conflict clause says, so a rescore, a rewritten
 * resume, a changed listing or a cleanup leaves the row as it was. There is
 * no foreign key on purpose: the row outlives its job. A NULL fact was not
 * known when the row was written and is never filled in later.
 *
 * `application_standing_sends` names the send each sent application has now
 * (see `STANDING_SEND_OF_ROW`). A send the application no longer has (a
 * report the person took back, an earlier attempt that was sent again) keeps
 * its row and is no longer the one named.
 */
export const SEND_RECORDS_SCHEMA = `
CREATE TABLE IF NOT EXISTS application_sends (
  application_id INTEGER NOT NULL,
  -- The application's first recorded send is 1, its next 2.
  send_no INTEGER NOT NULL,
  -- The send call it was made through: Apply's press, or the person's in the
  -- app's window. That call is this send however often it is confirmed.
  -- NULL for a send the person reported having made themselves, and for a
  -- row marked sent with nothing that names a call.
  call_key TEXT,
  -- The Apply attempt the send belongs to.
  attempt INTEGER NOT NULL,
  -- The job it was under when recorded. A merge can move the application
  -- since, so reads follow application_id to where it is now.
  job_id INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  recorded_at INTEGER NOT NULL,
  -- 'send': written as the send was recorded. 'backfill': written later.
  capture TEXT NOT NULL CHECK (capture IN ('send', 'backfill')),
  -- Who pressed Send: the app, or the person themselves.
  sent_by TEXT CHECK (sent_by IN ('app', 'person')),
  company TEXT NOT NULL,
  title TEXT NOT NULL,
  listing_url TEXT NOT NULL,
  fit_score INTEGER,
  fit_short TEXT,
  fit_summary TEXT,
  fit_scored_at INTEGER,
  fit_scorer_version INTEGER,
  posted_at INTEGER,
  found_on TEXT NOT NULL,
  sent_to TEXT,
  resume_level TEXT CHECK (resume_level IN ('original', 'light', 'tailored', 'aggressive')),
  resume_file_name TEXT,
  resume_sha256 TEXT,
  -- 'send_ledger': the file the send ledger bound to the press. 'prepared':
  -- the file on the form prepared for it, where the ledger holds no press
  -- (the person sent it themselves).
  resume_basis TEXT CHECK (resume_basis IN ('send_ledger', 'prepared')),
  PRIMARY KEY (application_id, send_no)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS application_sends_first_write
BEFORE INSERT ON application_sends
WHEN EXISTS (
  SELECT 1 FROM application_sends
  WHERE application_id = NEW.application_id AND send_no = NEW.send_no
) BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER IF NOT EXISTS application_sends_no_update
BEFORE UPDATE ON application_sends
BEGIN SELECT RAISE(ABORT, 'A send record is written once and never changes.'); END;
CREATE TRIGGER IF NOT EXISTS application_sends_no_delete
BEFORE DELETE ON application_sends
BEGIN SELECT RAISE(ABORT, 'A send record is kept: it is never deleted.'); END;

-- The send each sent application has now, with the facts of its row this
-- was read from: its attempt, when it was sent and its receipt.
CREATE TABLE IF NOT EXISTS application_standing_sends (
  application_id INTEGER PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,
  send_no INTEGER NOT NULL,
  attempt INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  outcome_id TEXT
);
`;
