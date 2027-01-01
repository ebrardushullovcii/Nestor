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
 * goes missing or a new one isn't in `JOB_STORE_ADDED_COLUMNS`.
 */
import { PROFILE_EDIT_DRAFT_SCHEMA } from "../profile/profile-edit-draft";
import { PROFILE_IMPORT_SCHEMA } from "../profile-workspace/profile-import-store";
import { SOURCE_ACCESS_SCHEMA } from "../job-sites/search/source-access";
import { PROFILE_SCHEMA } from "../profile/profile-store";
import { PREFERENCES_SCHEMA } from "../profile/preferences-store";
import { PROFILE_WORKFLOW_SCHEMA } from "../profile-workspace/profile-workspace";
import { SITE_INSTRUCTIONS_SCHEMA } from "../job-sites/profiles/site-instructions";
import { ACTIVITY_CONTROL_SCHEMA } from "../shared/activity-control";
import { SEND_GUARDS_SCHEMA } from "../applications/send-guards/send-guard-tables";
import { SENT_POSTING_INDEX_SCHEMA } from "../sends/ledger/send-ledger-revisions";
import { SEND_REVIEW_REVISION_SCHEMA } from "../sends/records/application-send-review";
import { PREPARED_FORMS_SCHEMA } from "../applications/preparation/prepared-forms";
import { TRACKER_SCHEMA } from "./tables/tracker-schema";
import { APPLICATION_SCHEMA } from "./tables/application-schema";
import { OWN_SEND_REPORT_SCHEMA } from "./tables/own-send-report-schema";
import { SEEN_CARDS_SCHEMA } from "../jobs/found/seen-cards";
import { LISTING_CARD_EVIDENCE_SCHEMA } from "../jobs/found/listing-card-evidence";
import { PROOF_BANK_BACKFILL_SCHEMA } from "./migrations/proof-bank-backfill";
import { AI_USAGE_SCHEMA } from "../ai/ai-usage";
import { FIT_HISTORY_SCHEMA } from "../fit/fit-history";
import { AI_PROVIDER_SETTINGS_SCHEMA } from "../ai/ai-provider-settings";
import { SEND_RECORDS_SCHEMA } from "../sends/records/send-record-schema";
import { POSTING_FACTS_INDEX_SCHEMA } from "../jobs/duplicates/posting-facts";
import { JOBS, SEARCHES, LOCATION_FIT_SCHEMA } from "./tables/jobs-schema";
import { RESUMES } from "./tables/resumes-schema";
import { JOB_STORE_DEDUPE_TRIGGERS } from "./migrations/dedupe-triggers";
import { JOB_STORE_MAINTENANCE_META_SCHEMA } from "./reconciliation/reconcile";
import { REPLY_SCHEDULE_SCHEMA } from "../tracker/replies/board-schedule-rows";
import { DAILY_RUN_SCHEMA } from "../daily-run/schema";
import { JOB_SITES_SCHEMA } from "../job-sites/profiles/site-schema";
import { SEARCH_SOURCES_SCHEMA } from "../job-sites/search/source-schema";

/**
 * The layout the store keeps from. A file from before it (an earlier
 * development layout) is retained separately; from this version on, its rows
 * are upgraded in place.
 */
export const JOB_STORE_KEPT_FROM_VERSION = 6;

// Import receipts survive Reset everything, so retained old files never
// resurrect data the person intentionally cleared.
const LEGACY_WORKSPACE_SCHEMA = `
CREATE TABLE IF NOT EXISTS legacy_workspace_imports(source TEXT PRIMARY KEY,completed_at TEXT NOT NULL,counts_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS legacy_workspace_jobs(old_id TEXT PRIMARY KEY,job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE);
`;

/** One row per Needs you workbench action: what Undo restores. */
const NEEDS_YOU_BULK_SCHEMA = `CREATE TABLE IF NOT EXISTS needs_you_bulk_undo(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  action TEXT NOT NULL,
  items_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS needs_you_fact_key ON needs_you(fact_key, country) WHERE resolved_at IS NULL AND fact_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS needs_you_parked ON needs_you(id) WHERE resolved_at IS NULL AND parked_at IS NOT NULL;`;

export const JOB_STORE_SCHEMA: readonly string[] = [
  JOBS,
  FIT_HISTORY_SCHEMA,
  SEARCHES,
  RESUMES,
  APPLICATION_SCHEMA,
  SEND_RECORDS_SCHEMA,
  OWN_SEND_REPORT_SCHEMA,
  SEEN_CARDS_SCHEMA,
  LISTING_CARD_EVIDENCE_SCHEMA,
  TRACKER_SCHEMA,
  LOCATION_FIT_SCHEMA,
  JOB_SITES_SCHEMA,
  SOURCE_ACCESS_SCHEMA,
  SEARCH_SOURCES_SCHEMA,
  PROFILE_SCHEMA,
  PROOF_BANK_BACKFILL_SCHEMA,
  PREFERENCES_SCHEMA,
  PROFILE_WORKFLOW_SCHEMA,
  PROFILE_EDIT_DRAFT_SCHEMA,
  PROFILE_IMPORT_SCHEMA,
  SITE_INSTRUCTIONS_SCHEMA,
  ACTIVITY_CONTROL_SCHEMA,
  REPLY_SCHEDULE_SCHEMA,
  SEND_GUARDS_SCHEMA,
  PREPARED_FORMS_SCHEMA,
  DAILY_RUN_SCHEMA,
  AI_USAGE_SCHEMA,
  AI_PROVIDER_SETTINGS_SCHEMA,
  JOB_STORE_MAINTENANCE_META_SCHEMA,
  NEEDS_YOU_BULK_SCHEMA,
  LEGACY_WORKSPACE_SCHEMA,
  JOB_STORE_DEDUPE_TRIGGERS,
  SENT_POSTING_INDEX_SCHEMA,
  SEND_REVIEW_REVISION_SCHEMA,
  POSTING_FACTS_INDEX_SCHEMA,
];
