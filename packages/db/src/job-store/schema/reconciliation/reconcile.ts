import type { DatabaseSync } from "node:sqlite";
import { reconcileJobAddresses } from "./reconcile-job-addresses";
import { reconcileDuplicateJobs } from "./reconcile-duplicate-jobs";
import {
  RECONCILE_SITE_ACCESS_SQL,
  RECONCILE_APP_NEEDS_YOU_DEDUPE_SQL,
  RECONCILE_NEEDS_YOU_SUFFIXES_SQL,
} from "./reconcile-needs-you";
import {
  RECONCILE_APPLICATIONS_SQL,
  RECONCILE_TRACKER_NOT_SENT_SQL,
  RECONCILE_APP_ERRORS_AND_ASSETS_SQL,
  RECONCILE_SEND_OUTCOMES_SQL,
  RECONCILE_UNCERTAIN_WITH_SUBMITTED_SQL,
} from "./reconcile-applications";
import {
  RECONCILE_CLOSED_JOBS_SQL,
  RECONCILE_STALE_RESUMES_SQL,
  RECONCILE_LEGACY_SCORER_STALE_FIT_SQL,
} from "./reconcile-jobs";
import {
  upgradeListingFitStaleTriggers,
  upgradeJobFitOrderIndexes,
} from "../migrations/fit-triggers";
import { tableHasRows } from "../open-database";

const RECONCILE_LEGACY_VERSION = "1";

export const JOB_STORE_MAINTENANCE_META_SCHEMA = `
CREATE TABLE IF NOT EXISTS job_store_maintenance_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;
`;

/**
 * Runs idempotent legacy-state reconciliation on an existing database, skipping
 * empty tables so normal opens and unit tests stay fast while existing databases
 * reconcile completely. Gated behind a persisted version stamp in
 * `job_store_maintenance_meta` so already-reconciled databases do not re-scan
 * all jobs and applications on every subsequent launch.
 */
export function reconcileLegacyJobStore(db: DatabaseSync): void {
  upgradeListingFitStaleTriggers(db);
  upgradeJobFitOrderIndexes(db);
  const stamped = db
    .prepare(
      "SELECT value FROM job_store_maintenance_meta WHERE key = 'reconcile_legacy_version'",
    )
    .get() as { value: string } | undefined;
  if (stamped?.value === RECONCILE_LEGACY_VERSION) return;

  const hasJobs = tableHasRows(db, "jobs");
  const hasApplications = tableHasRows(db, "applications");
  const hasNeedsYou = tableHasRows(db, "needs_you");
  const hasSendOutcomes = tableHasRows(db, "send_outcomes");
  const hasTracker = tableHasRows(db, "tracker");

  if (hasApplications) db.exec(RECONCILE_APPLICATIONS_SQL);
  if (hasJobs) db.exec(RECONCILE_CLOSED_JOBS_SQL);
  if (hasNeedsYou && tableHasRows(db, "job_sites"))
    db.exec(RECONCILE_SITE_ACCESS_SQL);
  if (hasTracker && hasApplications) db.exec(RECONCILE_TRACKER_NOT_SENT_SQL);
  if (tableHasRows(db, "application_needs_you"))
    db.exec(RECONCILE_APP_NEEDS_YOU_DEDUPE_SQL);
  if (hasJobs) {
    reconcileJobAddresses(db);
    if (hasApplications) reconcileDuplicateJobs(db);
  }
  if (hasApplications) db.exec(RECONCILE_APP_ERRORS_AND_ASSETS_SQL);
  if (hasSendOutcomes) {
    db.exec(RECONCILE_SEND_OUTCOMES_SQL);
    if (hasApplications) db.exec(RECONCILE_UNCERTAIN_WITH_SUBMITTED_SQL);
  }
  if (hasNeedsYou) db.exec(RECONCILE_NEEDS_YOU_SUFFIXES_SQL);
  if (hasJobs && tableHasRows(db, "resumes"))
    db.exec(RECONCILE_STALE_RESUMES_SQL);
  if (hasJobs) {
    db.exec(RECONCILE_LEGACY_SCORER_STALE_FIT_SQL);
    db.exec(
      "UPDATE job_stage_counts SET n = (SELECT COUNT(*) FROM jobs WHERE jobs.stage = job_stage_counts.stage);",
    );
  }
  if (hasTracker) {
    db.exec(
      "UPDATE tracker_counts SET n = (SELECT COUNT(*) FROM tracker WHERE tracker.status = tracker_counts.status AND tracker.archived_at IS NULL);",
    );
  }
  db.prepare(
    "INSERT OR REPLACE INTO job_store_maintenance_meta (key, value) VALUES ('reconcile_legacy_version', ?)",
  ).run(RECONCILE_LEGACY_VERSION);
}
