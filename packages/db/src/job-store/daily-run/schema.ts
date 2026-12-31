import type { DatabaseSync } from "node:sqlite";

// Capture ownership in the same transaction as the queue write. The shortlist
// is transient and a job can subsequently be picked up by a different run.
const recordDailyApplication = `
  INSERT OR IGNORE INTO daily_run_applications(cycle_id, application_id)
  SELECT cycle_id, NEW.id FROM daily_run_shortlist
  WHERE job_id = NEW.job_id AND cycle_id IS NOT NULL
    AND NEW.daily_run_owned = 1 AND NEW.state = 'queued';
  DELETE FROM daily_run_preparations
  WHERE job_id = NEW.job_id AND cycle_id = (
    SELECT cycle_id FROM daily_run_shortlist WHERE job_id = NEW.job_id
  ) AND NEW.daily_run_owned = 1 AND NEW.state = 'queued';
  DELETE FROM daily_run_shortlist WHERE job_id = NEW.job_id;
`;

const DAILY_RUN_CYCLES_TABLE = `CREATE TABLE IF NOT EXISTS daily_run_cycles (
  id TEXT PRIMARY KEY,
  trigger TEXT NOT NULL CHECK (trigger IN ('scheduled', 'catch_up', 'manual')),
  status TEXT NOT NULL CHECK (status IN ('running', 'paused', 'completed', 'stopped', 'failed')),
  phase TEXT NOT NULL CHECK (phase IN ('idle', 'searching', 'scoring', 'shortlisting', 'writing_resumes', 'applying', 'paused', 'stopping')),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  search_id TEXT,
  found_count INTEGER NOT NULL DEFAULT 0,
  shortlisted_count INTEGER NOT NULL DEFAULT 0,
  applied_count INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  needs_you_count INTEGER NOT NULL DEFAULT 0,
  skipped_blocked_employers_count INTEGER NOT NULL DEFAULT 0,
  skipped_cap_count INTEGER NOT NULL DEFAULT 0,
  error TEXT
);`;

/**
 * Widens the persisted `daily_run_cycles.phase` CHECK constraint on existing
 * databases to allow `'scoring'`, preserving every existing cycle and child row
 * in `daily_run_applications`, `daily_run_preparations`, and `daily_run_shortlist`.
 */
export function migrateDailyRunCyclePhases(db: DatabaseSync): void {
  const table = db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE type='table' AND name='daily_run_cycles'",
    )
    .get() as { sql: string } | undefined;
  if (!table || table.sql.includes("'scoring'")) return;
  const columns = `id, trigger, status, phase, started_at, finished_at, search_id,
    found_count, shortlisted_count, applied_count, sent_count, needs_you_count,
    skipped_blocked_employers_count, skipped_cap_count, error`;
  const manageTransaction = !db.isTransaction;
  const fkRow = manageTransaction
    ? (db.prepare("PRAGMA foreign_keys").get() as
        | { foreign_keys?: number }
        | undefined)
    : undefined;
  const restoreForeignKeys = fkRow?.foreign_keys === 1;
  if (manageTransaction) {
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec("BEGIN IMMEDIATE");
  }
  try {
    db.exec(`
      ${DAILY_RUN_CYCLES_TABLE.replace("IF NOT EXISTS daily_run_cycles", "daily_run_cycles_expanded")}
      INSERT INTO daily_run_cycles_expanded (${columns}) SELECT ${columns} FROM daily_run_cycles;
      PRAGMA legacy_alter_table = ON;
      DROP TABLE daily_run_cycles;
      ALTER TABLE daily_run_cycles_expanded RENAME TO daily_run_cycles;
      PRAGMA legacy_alter_table = OFF;
      CREATE INDEX IF NOT EXISTS daily_run_cycles_by_start ON daily_run_cycles (started_at DESC);
    `);
    if (manageTransaction) {
      db.exec("COMMIT");
    }
  } catch (error) {
    if (manageTransaction && db.isTransaction) {
      db.exec("ROLLBACK");
    }
    throw error;
  } finally {
    if (manageTransaction && restoreForeignKeys) {
      db.exec("PRAGMA foreign_keys = ON");
    }
  }
}

export const DAILY_RUN_SCHEMA = `
CREATE TABLE IF NOT EXISTS daily_run_schedule (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  cadence TEXT NOT NULL DEFAULT 'daily' CHECK (cadence IN ('daily')),
  time_local TEXT NOT NULL DEFAULT '09:00',
  daily_send_cap INTEGER,
  min_fit INTEGER,
  posted_within TEXT NOT NULL DEFAULT 'month' CHECK (posted_within IN ('week', 'month', 'any')),
  next_run_at INTEGER,
  last_run_at INTEGER,
  active_cycle_id TEXT,
  updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO daily_run_schedule (id, enabled, cadence, time_local, updated_at)
  VALUES (1, 0, 'daily', '09:00', 0);

${DAILY_RUN_CYCLES_TABLE}
CREATE INDEX IF NOT EXISTS daily_run_cycles_by_start ON daily_run_cycles (started_at DESC);
CREATE TABLE IF NOT EXISTS daily_run_applications (
  cycle_id TEXT NOT NULL REFERENCES daily_run_cycles(id) ON DELETE CASCADE,
  application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  PRIMARY KEY(cycle_id, application_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS daily_run_applications_by_application ON daily_run_applications (application_id);

-- Preserve the reason a shortlisted job never reached this run's queue.
CREATE TABLE IF NOT EXISTS daily_run_preparations (
  cycle_id TEXT NOT NULL REFERENCES daily_run_cycles(id) ON DELETE CASCADE,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  reason TEXT,
  detail TEXT,
  PRIMARY KEY(cycle_id, job_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS daily_preparation_by_job ON daily_run_preparations (job_id);

-- Ownership lasts until Apply takes the job or the person takes it back.
-- A return to Found must not immediately re-enter Daily as a fresh discovery.
CREATE TABLE IF NOT EXISTS daily_run_shortlist (
  job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  cycle_id TEXT REFERENCES daily_run_cycles(id) ON DELETE CASCADE
);
DROP TRIGGER IF EXISTS daily_run_job_moved;
CREATE TRIGGER daily_run_job_moved AFTER UPDATE OF stage ON jobs
WHEN NEW.stage <> OLD.stage
BEGIN
  UPDATE daily_run_shortlist SET cycle_id = NULL WHERE job_id = NEW.id AND NEW.stage = 'found';
  DELETE FROM daily_run_shortlist WHERE job_id = NEW.id AND NEW.stage <> 'found';
  UPDATE applications SET daily_run_owned = 0 WHERE job_id = NEW.id AND daily_run_owned = 1;
END;
DROP TRIGGER IF EXISTS daily_run_job_queued;
CREATE TRIGGER daily_run_job_queued AFTER INSERT ON applications
BEGIN ${recordDailyApplication} END;
DROP TRIGGER IF EXISTS daily_run_job_requeued;
CREATE TRIGGER daily_run_job_requeued AFTER UPDATE OF state ON applications
WHEN NEW.state <> OLD.state
BEGIN ${recordDailyApplication} END;
DROP TRIGGER IF EXISTS daily_run_draft_edited;
CREATE TRIGGER daily_run_draft_edited AFTER INSERT ON resume_changes
BEGIN
  DELETE FROM daily_run_shortlist WHERE job_id = NEW.job_id;
  UPDATE applications SET daily_run_owned = 0 WHERE job_id = NEW.job_id AND daily_run_owned = 1;
END;
`;
