import { PROFILE_EDIT_DRAFT_SCHEMA } from "../profile/profile-edit-draft";
import { PROFILE_IMPORT_SCHEMA } from "../profile-workspace/profile-import-store";
import { SEARCH_SOURCES_SCHEMA } from "../job-sites/search-sources";
import { SOURCE_ACCESS_SCHEMA } from "../job-sites/source-access";
import { PROFILE_SCHEMA } from "../profile/profile-store";
import { PREFERENCES_SCHEMA } from "../profile/preferences-store";
import { PROFILE_WORKFLOW_SCHEMA } from "../profile-workspace/profile-workspace";
import { SITE_INSTRUCTIONS_SCHEMA } from "../job-sites/site-instructions";
import { REPLY_SCHEDULE_SCHEMA } from "../tracker/reply-schedule";
import { ACTIVITY_CONTROL_SCHEMA } from "../shared/activity-control";

import { SEND_REVIEW_REVISION_SCHEMA } from "../sends/application-send-review";
import { PREPARED_FORMS_SCHEMA } from "../applications/prepared-forms";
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
 * goes missing or a new one isn't listed below.
 */
import type { DatabaseSync } from "node:sqlite";

import { JOB_SITES_SCHEMA } from "../job-sites/job-sites";

import { createStatements } from "../shared/statements";
import {
  migrateTrackerEventsForAssessments,
  migrateTrackerReplyTablesForAssessmentCompleted,
  TRACKER_SCHEMA,
  TRACKER_TABLE,
} from "./tracker-schema";
import { APPLICATION_SCHEMA } from "./application-schema";
import { OWN_SEND_REPORT_SCHEMA } from "./own-send-report-schema";
import { SEEN_CARDS_SCHEMA } from "../jobs/seen-cards";
import { LISTING_CARD_EVIDENCE_SCHEMA } from "../jobs/listing-card-evidence";
import { RESUME_SOURCE_REFS_SCHEMA } from "../documents/resume-source-refs";
import { PROOF_BANK_BACKFILL_SCHEMA } from "./proof-bank-backfill";
import { DAILY_RUN_SCHEMA } from "../daily-run/daily-run";
import { AI_USAGE_SCHEMA } from "../ai/ai-usage";
import { FIT_HISTORY_SCHEMA } from "../fit/fit-history";
export {
  migrateTrackerEventsForAssessments,
  migrateTrackerReplyTablesForAssessmentCompleted,
};

import { AI_PROVIDER_SETTINGS_SCHEMA } from "../ai/ai-provider-settings";

import {
  isNonPostingApplyUrl,
  isSpecificApplyUrl,
  normalizeUrl,
} from "../postings/urls";
import { sameApplyPosting } from "../postings/apply-targets";
import { POSTING_FACTS_INDEX_SCHEMA } from "../jobs/posting-facts";
import { savedRequisitionsConflict } from "../jobs/posting-matches";
import {
  ACTIVE_OR_OPEN_APPLICATION,
  ALWAYS_TERMINAL_FIT_OUTCOME,
} from "../fit/fit-rules";
import { STOPPED_WITHOUT_RECORDED_REASON } from "../status/application-row-sql";
import { SEND_RECORDS_SCHEMA } from "../sends/send-record-schema";
import { SENT_POSTING_INDEX_SCHEMA } from "../sends/send-ledger-revisions";
import { SEND_GUARDS_SCHEMA } from "../applications/send-guard-tables";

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

export interface AddedColumn {
  table: string;
  column: string;
  /** What follows the name in `ALTER TABLE … ADD COLUMN`. */
  definition: string;
}

/** Columns added to tables after their release, in the order they came. */
export const JOB_STORE_ADDED_COLUMNS: readonly AddedColumn[] = [
  {
    table: "application_receipt_checks",
    column: "interruption",
    definition: "TEXT CHECK(interruption IN ('stopped','failed'))",
  },
  {
    table: "applications",
    column: "posting_closed",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  {
    table: "jobs",
    column: "fit_stale",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  { table: "jobs", column: "last_seen_by", definition: "TEXT" },
  {
    table: "jobs",
    column: "location_fit_pending",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  {
    table: "jobs",
    column: "hide_owner",
    definition:
      "TEXT CHECK (hide_owner IN ('person','age_retention','closed_listing','ineligible_listing'))",
  },
  {
    table: "jobs",
    column: "closed_from_stage",
    definition:
      "TEXT CHECK (closed_from_stage IN ('found','shortlisted','resume'))",
  },
  {
    table: "searches",
    column: "already_saved",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  { table: "job_move_items", column: "from_hide_owner", definition: "TEXT" },
  { table: "resume_changes", column: "before_stage_at", definition: "INTEGER" },
  { table: "resume_changes", column: "after_stage_at", definition: "INTEGER" },
  { table: "resume_changes", column: "after_move_id", definition: "INTEGER" },
  // SQLite cannot widen a CHECK later, so the column names both outcomes
  // now: a saved rule's skip, and the blocked site that the next change records.
  {
    table: "applications",
    column: "disposition",
    definition: "TEXT CHECK (disposition IN ('skipped', 'blocked'))",
  },
  { table: "form_answers", column: "option_fallback_json", definition: "TEXT" },
  { table: "form_answers", column: "fact_key", definition: "TEXT" },
  { table: "needs_you", column: "blocked_url", definition: "TEXT" },
  { table: "needs_you_drafts", column: "workbench_json", definition: "TEXT" },
  { table: "needs_you", column: "page_url", definition: "TEXT" },
  {
    table: "application_needs_you",
    column: "question_context_json",
    definition: "TEXT",
  },
  { table: "needs_you", column: "ask_reason_json", definition: "TEXT" },
  {
    table: "needs_you",
    column: "multiple",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  {
    table: "applications",
    column: "review_refill",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  {
    table: "applications",
    column: "person_send",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  { table: "applications", column: "send_request", definition: "TEXT" },
  {
    table: "applications",
    column: "facts_revision",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  // Empty means Standard (speedLevelOf), as in a file that never had it.
  { table: "profile_settings", column: "speed_level", definition: "TEXT" },
  // Optional exact concurrency overrides; NULL uses the active speed preset.
  {
    table: "profile_settings",
    column: "speed_limits_search_pages",
    definition: "INTEGER",
  },
  {
    table: "profile_settings",
    column: "speed_limits_apply_at_once",
    definition: "INTEGER",
  },
  {
    table: "profile_settings",
    column: "speed_limits_waiting_pages",
    definition: "INTEGER",
  },
  // Unset legacy browser-permission columns default on unless explicitly saved off (0).
  {
    table: "profile_settings",
    column: "ai_behavior_browser_permissions_solve_captchas",
    definition: "INTEGER",
  },
  // A few-word form of fit_summary for narrow rows; empty in older rows.
  { table: "jobs", column: "fit_short", definition: "TEXT" },
  {
    table: "profile_settings",
    column: "ai_behavior_browser_permissions_sign_in",
    definition: "INTEGER",
  },
  {
    table: "profile_settings",
    column: "ai_behavior_browser_permissions_google_sign_in",
    definition: "INTEGER",
  },
  {
    table: "profile_settings",
    column: "ai_behavior_browser_permissions_create_accounts",
    definition: "INTEGER",
  },
  // Why the source's last attempt failed; a resume tries it again.
  { table: "search_source_queue", column: "failure", definition: "TEXT" },
  { table: "search_listing_queue", column: "completed_as", definition: "TEXT" },
  {
    table: "search_listing_queue",
    column: "browser_read",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  { table: "search_sources", column: "full_reads", definition: "INTEGER" },
  { table: "search_sources", column: "partial_reads", definition: "INTEGER" },
  { table: "search_sources", column: "merged", definition: "INTEGER" },
  { table: "fit_context", column: "scoring_fingerprint", definition: "TEXT" },
  // The person's work rule in their own words; empty in older files.
  {
    table: "profile",
    column: "work_eligibility_work_authorization_in_own_words",
    definition: "TEXT",
  },
  // Whether the saved pay is before or after tax; empty means not said.
  {
    table: "profile_goals",
    column: "compensation_tax_basis",
    definition: "TEXT",
  }, // Postal address and date of birth for application forms; empty in older files.
  { table: "profile", column: "street_address", definition: "TEXT" },
  { table: "profile", column: "postal_code", definition: "TEXT" },
  { table: "profile", column: "date_of_birth", definition: "TEXT" },
  // Per-application timestamp when a saved answer matched an open question.
  { table: "applications", column: "answer_recheck_at", definition: "INTEGER" },
  // The facts revision the model last reviewed for a waiting form, and the
  // revision whose review reopened it.
  {
    table: "applications",
    column: "facts_triaged",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  {
    table: "applications",
    column: "answer_recheck_revision",
    definition: "INTEGER",
  },
  // Optional backup phone used when a form's picker omits or mislists the primary calling code; empty in older files.
  { table: "profile", column: "backup_phone", definition: "TEXT" },
  // 1 when shortlist pre-writer verification hit a recoverable read error (bot wall / transient error), keeping the job appliable.
  {
    table: "resumes",
    column: "recoverable_read",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  // NULL for legacy rows, JSON null for a new failure without a posting verdict.
  { table: "resumes", column: "posting_result_json", definition: "TEXT" },
  // 1 when a send overtook a resume that waited to be written again, or an edit passed it by because its job was sent.
  {
    table: "resumes",
    column: "rewrite_if_unsent",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  // Snapshot of the previous terminal verdict/reason preserved when applyJobs or retryPreparation reuses the applications row.
  {
    table: "applications",
    column: "prior_verdict_json",
    definition: "TEXT",
  },
  // Epoch ms when a live open verification confirmed the same posting is open, so startup reconciliation keeps it open.
  {
    table: "jobs",
    column: "verified_open_at",
    definition: "INTEGER",
  },
  // Explicit employer/role provenance for proof-bank records; empty in older files.
  {
    table: "profile_proof_bank",
    column: "experience_id",
    definition: "TEXT",
  },
  {
    table: "profile_proof_bank",
    column: "employer_name",
    definition: "TEXT",
  },
  {
    table: "profile_proof_bank",
    column: "role_title",
    definition: "TEXT",
  },
  // Backfill matcher version; 0 in v1 files that latched migrated = 1 before paraphrased/reordered matching.
  {
    table: "profile_proof_bank_provenance_meta",
    column: "version",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  // Epoch ms when an inactive tracker row was archived out of the active view; NULL while active.
  {
    table: "tracker",
    column: "archived_at",
    definition: "INTEGER",
  },
  // Optional user-owned per-employer 7-day pacing limit (ADR 0079 #6); NULL means unlimited.
  {
    table: "profile_settings",
    column: "ai_behavior_applying_max_applications_per_employer_per_week",
    definition: "INTEGER DEFAULT 3",
  },
  // 1 when queued as part of a bulk/filter wave (vs explicit single-job Apply/Retry).
  {
    table: "applications",
    column: "queued_in_bulk",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  // Optional explicit Daily run minimum fit threshold (0-100); NULL falls back to profile selectivity.
  {
    table: "daily_run_schedule",
    column: "min_fit",
    definition: "INTEGER",
  },
  // Persisted Daily run posting-age window ('week' | 'month' | 'any'); defaults cleanly to 'month'.
  {
    table: "daily_run_schedule",
    column: "posted_within",
    definition:
      "TEXT NOT NULL DEFAULT 'month' CHECK (posted_within IN ('week', 'month', 'any'))",
  },
  // 1 when queued by an unattended wave (Daily run) that surfaces Needs you without raising BrowserPeek.
  {
    table: "applications",
    column: "quiet_needs_you",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  // 1 when queued directly from an untouched Daily run shortlist.
  {
    table: "applications",
    column: "daily_run_owned",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  // 1 when an untouched application was paused before attempting due to a site quota cooldown.
  {
    table: "applications",
    column: "site_quota_paused",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  // Needs you workbench: optional fact links the apply model gives at ask time; empty in older rows.
  { table: "needs_you", column: "answer_scope", definition: "TEXT" },
  { table: "needs_you", column: "question_employer_key", definition: "TEXT" },
  { table: "needs_you", column: "profile_target", definition: "TEXT" },
  { table: "needs_you", column: "fact_key", definition: "TEXT" },
  { table: "needs_you", column: "same_as_task_id", definition: "INTEGER" },
  // Epoch ms when the person parked the item; NULL while it is in the workbench.
  { table: "needs_you", column: "parked_at", definition: "INTEGER" },
  // Standing application answers on Profile; empty in older files.
  {
    table: "profile",
    column: "application_facts_notice_period",
    definition: "TEXT",
  },
  {
    table: "profile",
    column: "application_facts_contract_b2b_preference",
    definition: "TEXT",
  },
  {
    table: "profile",
    column: "application_facts_ai_screening_consent",
    definition: "INTEGER",
  },
  // Provenance metadata for user-requested assistant job-site batches; user-added sites default to 'user'.
  {
    table: "job_sites",
    column: "added_by",
    definition:
      "TEXT NOT NULL DEFAULT 'user' CHECK (added_by IN ('user', 'assistant'))",
  },
  { table: "job_sites", column: "batch_id", definition: "TEXT" },
  { table: "job_sites", column: "added_reason", definition: "TEXT" },
  { table: "job_sites", column: "added_request_summary", definition: "TEXT" },
  { table: "job_sites", column: "site_profile_json", definition: "TEXT" },
  // Employer scope and reset semantics for site_quota_cooldowns.
  {
    table: "site_quota_cooldowns",
    column: "employer_key",
    definition: "TEXT NOT NULL DEFAULT ''",
  },
  { table: "site_quota_cooldowns", column: "employer", definition: "TEXT" },
  {
    table: "site_quota_cooldowns",
    column: "reset_kind",
    definition: "TEXT NOT NULL DEFAULT 'unknown'",
  },
  { table: "site_quota_cooldowns", column: "reset_at", definition: "INTEGER" },
  {
    table: "site_quota_cooldowns",
    column: "window_hours",
    definition: "INTEGER",
  },
  // Explicit opt-in "Let Nestor represent me" setting (NULL -> false in older files) and selected-job eligibility conflict preference (default ask_once).
  {
    table: "profile_settings",
    column: "ai_behavior_applying_represent_me",
    definition: "INTEGER",
  },
  {
    table: "profile_settings",
    column: "ai_behavior_applying_eligibility_conflict_behavior",
    definition: "TEXT DEFAULT 'ask_once'",
  },
  // Optional "My CV history is complete — answer No for unlisted employers" instruction (NULL -> false).
  {
    table: "profile_settings",
    column: "ai_behavior_applying_work_history_complete",
    definition: "INTEGER",
  },
  // 1 when the person confirmed applying to this specific job despite a hard eligibility conflict.
  {
    table: "applications",
    column: "eligibility_conflict_confirmed",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  // Applying permissions snapshot (representMe, preApprovedDeclarations, salaryDisclosure); NULL in older snapshots.
  {
    table: "application_facts_snapshot",
    column: "permissions_json",
    definition: "TEXT",
  },
  // Epoch ms when a model-scheduled receipt check becomes due; NULL means due immediately.
  {
    table: "application_receipt_checks",
    column: "check_at",
    definition: "INTEGER",
  },
  // Reply tracking attribution & manual-edit preservation on tracker rows and events.
  {
    table: "tracker",
    column: "status_source",
    definition:
      "TEXT NOT NULL DEFAULT 'manual' CHECK (status_source IN ('apply', 'manual', 'mailbox'))",
  },
  {
    table: "tracker",
    column: "manual_status_at",
    definition: "INTEGER",
  },
  {
    table: "tracker_events",
    column: "source",
    definition:
      "TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'mailbox'))",
  },
  {
    table: "tracker_events",
    column: "edited_at",
    definition: "INTEGER",
  },
  {
    table: "tracker_events",
    column: "message_fingerprint",
    definition: "TEXT",
  },
  // Mailbox events whose delivery time the mailbox did not show: 'day' when
  // only the calendar day is known, 'unknown' when not even that. NULL: exact.
  {
    table: "tracker_events",
    column: "at_precision",
    definition: "TEXT CHECK (at_precision IN ('day', 'unknown'))",
  },
  // Which automatic check made a reply-tracking change. The original source
  // CHECKs allow only 'mailbox' for automatic changes and SQLite cannot widen
  // a CHECK without rebuilding the table, so automatic rows keep
  // source/status_source 'mailbox' and these name the check: 'board' when a
  // signed-in job board showed it. NULL (older rows) and 'mailbox': mail.
  {
    table: "tracker",
    column: "status_reply_source",
    definition: "TEXT CHECK (status_reply_source IN ('mailbox', 'board'))",
  },
  {
    table: "tracker_events",
    column: "reply_source",
    definition: "TEXT CHECK (reply_source IN ('mailbox', 'board'))",
  },
  {
    table: "tracker_reply_changes",
    column: "source",
    definition:
      "TEXT NOT NULL DEFAULT 'mailbox' CHECK (source IN ('mailbox', 'board'))",
  },
  {
    table: "board_check_schedule",
    column: "reviewed_through",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  { table: "tracker_reply_checks", column: "mailbox_url", definition: "TEXT" },
  {
    table: "tracker_reply_checks",
    column: "full_check_started_at",
    definition: "INTEGER",
  },
  {
    table: "tracker_reply_candidates",
    column: "fingerprint",
    definition: "TEXT",
  },
  {
    table: "tracker_reply_checks",
    column: "reviewed_through",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  {
    table: "tracker_reply_changes",
    column: "assigned",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  // External browser companion mode & pinned profile preference; NULL in older files defaults to built_in_only.
  {
    table: "profile_settings",
    column: "external_browser_mode",
    definition: "TEXT",
  },
  {
    table: "profile_settings",
    column: "external_browser_pinned_browser_id",
    definition: "TEXT",
  },
  {
    table: "profile_settings",
    column: "external_browser_preferred_family",
    definition: "TEXT",
  },
  {
    table: "profile_settings",
    column: "external_browser_preferred_profile_directory",
    definition: "TEXT",
  },
  {
    table: "profile_settings",
    column: "external_browser_preferred_profile_label",
    definition: "TEXT",
  },
  // Optional salary currency conversion during Apply; NULL in older files defaults to true (convert).
  {
    table: "profile_settings",
    column: "convert_salary_currency",
    definition: "INTEGER",
  },
  // Schedule screen: date-only due precision and mailbox reschedule history on tracker_events.
  {
    table: "tracker_events",
    column: "due_at_precision",
    definition: "TEXT CHECK (due_at_precision IN ('day'))",
  },
  {
    table: "tracker_events",
    column: "previous_due_at",
    definition: "INTEGER",
  },
  {
    table: "tracker_events",
    column: "rescheduled_at",
    definition: "INTEGER",
  },
  // Structured status/outcome on interviews and assessments, plus keep_current_status on ambiguous replies.
  {
    table: "tracker_events",
    column: "event_status",
    definition:
      "TEXT CHECK (event_status IN ('open', 'in_progress', 'submitted', 'completed', 'passed', 'failed', 'cancelled'))",
  },
  {
    table: "tracker_reply_ambiguous",
    column: "keep_current_status",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  {
    table: "tracker_reply_assigned_undo",
    column: "keep_current_status",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  // Which send of the application a mailbox result was looked up for.
  {
    table: "application_mailbox_receipts",
    column: "send_no",
    definition: "INTEGER",
  },
  // Nestor's icon in the Mac's menu bar; NULL in older files means on.
  {
    table: "profile_settings",
    column: "show_in_menu_bar",
    definition: "INTEGER",
  },
  {
    table: "profile_settings",
    column: "show_in_dock",
    definition: "INTEGER",
  },
];

const JOBS_TABLE = `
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

const JOBS = `${JOBS_TABLE}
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

const SEARCHES = `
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

/**
 * A shortlisted job's resume. The draft is one JSON document because only the
 * editor reads it; what a list shows or filters on is a column.
 */
const RESUMES = `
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

// Most saved URL keys are ordinary posting links. Only parse possible
// non-postings, using the very same URL rules as discovery and the ledger.
const NON_POSTING_URL_CANDIDATE_RE =
  /oops|404|not[_-]?found|error=|blog|log[_-]?in|sign[_-]?in|sign[_-]?up|log[_-]?out|auth|register|session|step[_-]?\d|applications|applied|userhome|jobtasks|account\.|accounts\.|sso\./iu;

function isReconcileNonPostingUrl(raw: unknown): number {
  if (typeof raw !== "string" || !NON_POSTING_URL_CANDIDATE_RE.test(raw)) {
    return 0;
  }
  const url = raw.trim();
  return Number(
    isNonPostingApplyUrl(url.includes("://") ? url : `https://${url}`),
  );
}

const HEX_32_RE = /^[0-9a-f]{32}$/iu;
const UUID_36_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * Rebuilds a legacy mixed-case or trailing `/application` url:/alias: key to
 * match canonical `normalizeUrl`, returning null when already normalized.
 */
function reconcileNormJobKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const hashIdx = raw.indexOf("#");
  if (hashIdx >= 0) {
    const afterHash = raw[hashIdx + 1];
    if (afterHash === "/" || afterHash === "!") return null;
  }
  const lower = raw.toLowerCase();
  const hasWww = lower.startsWith("url:www.") || lower.startsWith("alias:www.");
  if (
    raw === lower &&
    !hasWww &&
    !lower.includes("/application") &&
    hashIdx < 0 &&
    !raw.endsWith("/")
  ) {
    return null;
  }
  const prefix = raw.startsWith("alias:") ? "alias:" : "url:";
  const rest = raw.slice(prefix.length);
  const restHash = rest.indexOf("#");
  const body = restHash >= 0 ? rest.slice(0, restHash) : rest;
  const qIdx = body.indexOf("?");
  let base = (qIdx >= 0 ? body.slice(0, qIdx) : body)
    .replace(/^www\.(?=[^/])/iu, "")
    .replace(/\/+$/u, "");
  const query = qIdx >= 0 ? body.slice(qIdx) : "";
  if (base.toLowerCase().endsWith("/application")) {
    let slashes = 0;
    for (let i = 0; i < base.length; i += 1) {
      if (base.charCodeAt(i) === 47) slashes += 1;
    }
    if (slashes >= 3) {
      base = base.slice(0, -12).replace(/\/+$/u, "");
    }
  }
  const lastSlash = base.lastIndexOf("/");
  let rebuilt: string;
  if (lastSlash < 0) {
    rebuilt = `${prefix}${base.toLowerCase()}/${query}`;
  } else {
    const head = base.slice(0, lastSlash + 1).toLowerCase();
    const tail = base.slice(lastSlash + 1);
    const normalizedTail =
      (tail.length === 32 && HEX_32_RE.test(tail)) ||
      (tail.length === 36 && UUID_36_RE.test(tail))
        ? tail.toLowerCase()
        : tail;
    rebuilt = `${prefix}${head}${normalizedTail}${query}`;
  }
  return rebuilt !== raw ? rebuilt : null;
}

/** SQL expression stripping trailing " — Select..." / " - Select..." combobox placeholder suffixes. */
function stripSelectSuffixSql(expr: string): string {
  const trimmed = `rtrim(${expr})`;
  const lowered = `lower(${trimmed})`;
  return `rtrim(
    CASE
      WHEN ${lowered} LIKE '% — select...' OR ${lowered} LIKE '% – select...' OR ${lowered} LIKE '% - select...'
        THEN substr(${trimmed}, 1, length(${trimmed}) - 12)
      WHEN ${lowered} LIKE '% — select…' OR ${lowered} LIKE '% – select…' OR ${lowered} LIKE '% - select…'
        THEN substr(${trimmed}, 1, length(${trimmed}) - 10)
      WHEN ${lowered} LIKE '% — select' OR ${lowered} LIKE '% – select' OR ${lowered} LIKE '% - select'
        THEN substr(${trimmed}, 1, length(${trimmed}) - 9)
      ELSE ${trimmed}
    END
  )`;
}

/**
 * A confirmed record a later revision of the same send call superseded (the
 * person or a check reopened it as uncertain, or recorded it not sent) is
 * history, not a duplicate: a later confirmation must never delete it.
 */
function revisedSubmittedRecord(alias: string, exceptId?: string): string {
  return `EXISTS (
    SELECT 1 FROM send_outcomes later
    WHERE later.job_id = ${alias}.job_id
      AND later.rowid > ${alias}.rowid
      ${exceptId ? `AND later.id <> ${exceptId}` : ""}
      AND json_valid(later.value)
      AND json_extract(later.value, '$.outcome') <> 'submitted'
      AND json_extract(later.value, '$.idempotencyKey') = json_extract(${alias}.value, '$.idempotencyKey')
  )`;
}

function sendOutcomesDedupeTrigger(name: string, event: string): string {
  return `DROP TRIGGER IF EXISTS ${name};
CREATE TRIGGER ${name}
AFTER ${event} ON send_outcomes
WHEN json_valid(NEW.value)
  AND json_extract(NEW.value, '$.outcome') = 'submitted'
  AND (
    NULLIF(json_extract(NEW.value, '$.preflightId'), '') IS NOT NULL
    OR NULLIF(json_extract(NEW.value, '$.idempotencyKey'), '') IS NOT NULL
  )
BEGIN
  DELETE FROM send_outcomes
  WHERE id <> NEW.id
    AND job_id = NEW.job_id
    AND json_valid(value)
    AND json_extract(value, '$.outcome') = 'submitted'
    AND (
      (
        NULLIF(json_extract(NEW.value, '$.preflightId'), '') IS NOT NULL
        AND json_extract(value, '$.preflightId') = json_extract(NEW.value, '$.preflightId')
      )
      OR (
        NULLIF(json_extract(NEW.value, '$.idempotencyKey'), '') IS NOT NULL
        AND json_extract(value, '$.idempotencyKey') = json_extract(NEW.value, '$.idempotencyKey')
      )
    )
    AND NOT ${revisedSubmittedRecord("send_outcomes", "NEW.id")};
END;
`;
}

// Recreated on every open so existing databases stop deleting revised history.
const SEND_OUTCOMES_DEDUPE_TRIGGERS =
  sendOutcomesDedupeTrigger("send_outcomes_dedupe_submitted_insert", "INSERT") +
  sendOutcomesDedupeTrigger(
    "send_outcomes_dedupe_submitted_update",
    "UPDATE OF value",
  );

const JOB_STORE_DEDUPE_TRIGGERS = `
CREATE TRIGGER IF NOT EXISTS application_needs_you_dedupe_insert AFTER INSERT ON application_needs_you BEGIN
  DELETE FROM application_needs_you
  WHERE application_id = NEW.application_id
    AND task_id = NEW.task_id
    AND field_key <> NEW.field_key;
END;
CREATE TRIGGER IF NOT EXISTS application_needs_you_dedupe_update AFTER UPDATE OF task_id ON application_needs_you BEGIN
  DELETE FROM application_needs_you
  WHERE application_id = NEW.application_id
    AND task_id = NEW.task_id
    AND field_key <> NEW.field_key;
END;
${SEND_OUTCOMES_DEDUPE_TRIGGERS}`;

/**
 * Idempotent startup reconciliation for pre-fix rows that contradict current
 * invariants. Runs inside `openJobStore`'s `BEGIN IMMEDIATE` transaction after
 * all tables, added columns, and triggers exist, and skips brand-new/empty tables
 * so normal opens stay fast while existing databases reconcile completely.
 */
const RECONCILE_APPLICATIONS_SQL = `
-- 1. Legacy declined applications stuck in 'ready' without sends/filled forms.
UPDATE applications
SET state = 'stopped',
    updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE state = 'ready'
  AND submitted_at IS NULL
  AND submission_outcome_id IS NULL
  AND submission_outcome_json IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM application_attempt_progress p
    WHERE p.application_id = applications.id
      AND p.attempt = applications.attempt
      AND json_valid(p.progress_json)
      AND COALESCE(json_array_length(p.progress_json, '$.sends'), 0) > 0
  )
  AND (
    error LIKE '%Did not apply:%'
    OR (
      error LIKE 'The model finished without sending:%'
      AND NOT EXISTS (
        SELECT 1 FROM application_details d
        WHERE d.application_id = applications.id
          AND d.attempt = applications.attempt
          AND d.review_json IS NOT NULL
          AND json_valid(d.review_json)
          AND (
            COALESCE(json_array_length(d.review_json, '$.answers'), 0) > 0
            OR COALESCE(json_array_length(d.review_json, '$.attachments'), 0) > 0
            OR json_extract(d.review_json, '$.letter') IS NOT NULL
            OR COALESCE(json_extract(d.review_json, '$.intermediateSaved'), 0) != 0
          )
      )
    )
  );
`;

const RECONCILE_CLOSED_JOBS_SQL = `
-- 2. Legacy closed-posting jobs still in shortlisted/resume (via posting_closed,
-- closed stage_note, or closed-posting error without a submitted application).
-- Matches job-store.ts closeFoundUrls convention (stage='hidden', hide_owner='closed_listing').
UPDATE jobs
SET closed_from_stage = CASE
      WHEN stage IN ('found', 'shortlisted', 'resume') THEN stage
      ELSE closed_from_stage
    END,
    stage = 'hidden',
    hide_owner = 'closed_listing',
    stage_at = CAST(unixepoch('subsec') * 1000 AS INTEGER),
    stage_note = CASE
      WHEN stage_note LIKE 'Closed:%' THEN stage_note
      ELSE 'Closed: this vacancy is no longer accepting applications.'
    END
WHERE stage IN ('shortlisted', 'resume')
  AND (hide_owner IS NULL OR hide_owner = 'closed_listing')
  AND NOT EXISTS (
    SELECT 1 FROM applications submitted_app
    WHERE submitted_app.job_id = jobs.id
      AND submitted_app.submitted_at IS NOT NULL
  )
  AND (
    EXISTS (
      SELECT 1 FROM applications a
      WHERE a.job_id = jobs.id
        AND a.submitted_at IS NULL
        AND (jobs.verified_open_at IS NULL OR a.updated_at > jobs.verified_open_at)
        AND (
          a.posting_closed = 1
          OR a.error LIKE 'The posting is closed:%'
        )
    )
    OR stage_note LIKE 'Closed:%'
    OR EXISTS (
      SELECT 1 FROM resumes r
      WHERE r.job_id = jobs.id
        AND r.state = 'failed'
        AND (jobs.verified_open_at IS NULL OR r.updated_at > jobs.verified_open_at)
        AND r.error LIKE '%The posting is closed:%'
    )
  );
`;

const RECONCILE_SITE_ACCESS_SQL = `
-- 3a. Reconcile job_sites wrongly marked 'needs_sign_in' solely from a legacy
-- non-auth Cloudflare/security check ('blocked') or search truncation ('healthy') card.
UPDATE job_sites
SET health = CASE
      WHEN EXISTS (
        SELECT 1 FROM needs_you t
        WHERE t.resolved_at IS NULL
          AND t.kind = 'sign_in'
          AND t.answer_key LIKE 'source-access:%'
          AND (
            t.answer_key = 'source-access:' || job_sites.id
            OR EXISTS (
              SELECT 1 FROM source_needs_you sn
              WHERE sn.task_id = t.id AND sn.source_id = job_sites.id
            )
          )
          AND t.prompt LIKE '%Cloudflare%'
      ) THEN 'blocked'
      ELSE 'healthy'
    END,
    sign_in_state = CASE
      WHEN sign_in_state = 'required' THEN 'unknown'
      ELSE sign_in_state
    END
WHERE health = 'needs_sign_in'
  AND EXISTS (
    SELECT 1 FROM needs_you t
    WHERE t.resolved_at IS NULL
      AND t.kind = 'sign_in'
      AND t.answer_key LIKE 'source-access:%'
      AND (
        t.answer_key = 'source-access:' || job_sites.id
        OR EXISTS (
          SELECT 1 FROM source_needs_you sn
          WHERE sn.task_id = t.id AND sn.source_id = job_sites.id
        )
      )
      AND (
        t.prompt LIKE '%Cloudflare%'
        OR t.prompt LIKE '%Stopped early after reading%'
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM needs_you other
    WHERE other.resolved_at IS NULL
      AND other.kind = 'sign_in'
      AND other.answer_key LIKE 'source-access:%'
      AND (
        other.answer_key = 'source-access:' || job_sites.id
        OR EXISTS (
          SELECT 1 FROM source_needs_you sn2
          WHERE sn2.task_id = other.id AND sn2.source_id = job_sites.id
        )
      )
      AND other.prompt NOT LIKE '%Cloudflare%'
      AND other.prompt NOT LIKE '%Stopped early after reading%'
  );

-- 3b. Resolve stale source-access sign_in cards whose site is already healthy/signed_in
-- or whose prompt describes a search truncation or Cloudflare check rather than sign-in,
-- and resolve stale source-access captcha cards whose site is already healthy.
UPDATE needs_you
SET resolved_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE resolved_at IS NULL
  AND answer_key LIKE 'source-access:%'
  AND (
    (
      kind = 'sign_in'
      AND (
        prompt LIKE '%Stopped early after reading%'
        OR prompt LIKE '%Cloudflare%'
        OR EXISTS (
          SELECT 1 FROM job_sites s
          WHERE (
            needs_you.answer_key = 'source-access:' || s.id
            OR EXISTS (
              SELECT 1 FROM source_needs_you sn
              WHERE sn.task_id = needs_you.id AND sn.source_id = s.id
            )
          )
            AND (s.health = 'healthy' OR s.sign_in_state = 'signed_in')
        )
      )
    )
    OR (
      kind = 'captcha'
      AND EXISTS (
        SELECT 1 FROM job_sites s
        WHERE (
          needs_you.answer_key = 'source-access:' || s.id
          OR EXISTS (
            SELECT 1 FROM source_needs_you sn
            WHERE sn.task_id = needs_you.id AND sn.source_id = s.id
          )
        )
          AND s.health = 'healthy'
      )
    )
  );
`;

const RECONCILE_TRACKER_NOT_SENT_SQL = `
-- 4. Legacy tracker rows for never-sent stopped, failed, closed, or skipped applications
-- (including rows previously moved to 'withdrawn' with applied_at IS NULL or 'failed' left in 'applying').
UPDATE tracker
SET status = 'not_sent',
    status_at = COALESCE(
      (SELECT a.updated_at FROM applications a WHERE a.job_id = tracker.job_id),
      status_at
    )
WHERE status IN ('applying', 'withdrawn')
  AND applied_at IS NULL
  AND EXISTS (
    SELECT 1 FROM applications a
    WHERE a.job_id = tracker.job_id
      AND a.submitted_at IS NULL
      AND (
        (a.state = 'failed' AND a.disposition IS NULL)
        OR a.state = 'stopped'
        OR a.posting_closed = 1
        OR a.disposition = 'skipped'
      )
  );
`;

const RECONCILE_APP_NEEDS_YOU_DEDUPE_SQL = `
-- 5. Deduplicate (application_id, task_id) rows in application_needs_you,
-- keeping the newest attempt (and deterministic field_key tie-break).
DELETE FROM application_needs_you
WHERE EXISTS (
  SELECT 1 FROM application_needs_you newer
  WHERE newer.application_id = application_needs_you.application_id
    AND newer.task_id = application_needs_you.task_id
    AND (
      newer.attempt > application_needs_you.attempt
      OR (
        newer.attempt = application_needs_you.attempt
        AND newer.field_key > application_needs_you.field_key
      )
    )
);
`;

const RECONCILE_JUNK_APPLY_URLS_SQL = `
-- 6a. Clear generic non-posting login/auth/error/blog apply_url values back to NULL
-- and drop their junk url:/alias: job_keys without touching valid job urls.
UPDATE jobs
SET apply_url = NULL
WHERE apply_url IS NOT NULL
  AND is_reconcile_non_posting_url(apply_url) = 1;

UPDATE job_sightings
SET apply_url = NULL
WHERE apply_url IS NOT NULL
  AND is_reconcile_non_posting_url(apply_url) = 1;

DELETE FROM job_keys
WHERE (
    (key >= 'url:' AND key < 'url;')
    OR (key >= 'alias:' AND key < 'alias;')
  )
  AND is_reconcile_non_posting_url(CASE WHEN key LIKE 'alias:%' THEN substr(key, 7) ELSE substr(key, 5) END) = 1
  AND NOT EXISTS (
    SELECT 1 FROM jobs j
    WHERE j.id = job_keys.job_id
      AND lower(trim(CASE
        WHEN lower(trim(j.url)) LIKE 'https://%' THEN substr(trim(j.url), 9)
        WHEN lower(trim(j.url)) LIKE 'http://%' THEN substr(trim(j.url), 8)
        ELSE trim(j.url)
      END, '/')) = lower(trim(
        CASE WHEN job_keys.key LIKE 'alias:%' THEN substr(job_keys.key, 7) ELSE substr(job_keys.key, 5) END,
        '/'
      ))
  );
`;

function reconcileMixedCaseJobKeys(db: DatabaseSync): void {
  const rows = db
    .prepare(
      `SELECT k.key AS old_key, reconcile_norm_job_key(k.key) AS norm_key, k.job_id,
         CASE j.stage
           WHEN 'applied' THEN 5
           WHEN 'resume' THEN 4
           WHEN 'shortlisted' THEN 3
           WHEN 'found' THEN 2
           ELSE CASE WHEN j.hide_owner = 'person' OR j.hide_owner IS NULL THEN 1 ELSE 0 END
         END AS stage_rank
       FROM job_keys k
       JOIN jobs j ON j.id = k.job_id
       WHERE ((k.key >= 'url:' AND k.key < 'url;') OR (k.key >= 'alias:' AND k.key < 'alias;'))
         AND reconcile_norm_job_key(k.key) IS NOT NULL
       ORDER BY stage_rank DESC, k.job_id ASC`,
    )
    .all() as {
    old_key: string;
    norm_key: string;
    job_id: number;
    stage_rank: number;
  }[];
  if (rows.length === 0) return;
  const insert = db.prepare(
    "INSERT OR IGNORE INTO job_keys (key, job_id) VALUES (?, ?)",
  );
  const del = db.prepare("DELETE FROM job_keys WHERE key = ?");
  for (const row of rows) insert.run(row.norm_key, row.job_id);
  for (const row of rows) del.run(row.old_key);
}

const RECONCILE_DUPLICATE_JOBS_SQL = `
-- 6. Retire active duplicates while keeping their application history.
-- A legacy duplicate with no application can also follow an in-flight posting.
-- A shared hide timestamp says nothing about which old duplicates were
-- erroneous. Leave previously hidden jobs and the person's moves intact.
WITH raw_urls(job_id, raw_url, listing) AS (
  SELECT id, url, 1 FROM jobs
  UNION ALL
  SELECT id, apply_url, 0 FROM jobs WHERE apply_url IS NOT NULL
  UNION ALL
  SELECT job_id, url, 1 FROM job_sightings
  UNION ALL
  SELECT job_id, apply_url, 0 FROM job_sightings WHERE apply_url IS NOT NULL
),
posting_keys(job_id, norm_url, listing) AS MATERIALIZED (
  SELECT DISTINCT job_id, job_posting_key(raw_url), listing
  FROM raw_urls
),
duplicates(job_id, already_applied) AS (
  SELECT candidate.job_id, max(existing_app.state = 'submitted')
  FROM applications existing_app
  JOIN posting_keys existing_key ON existing_key.job_id = existing_app.job_id
  JOIN posting_keys candidate ON candidate.norm_url = existing_key.norm_url
  JOIN jobs ON jobs.id = candidate.job_id
  JOIN jobs prior ON prior.id = existing_app.job_id
  WHERE candidate.job_id <> existing_app.job_id
    AND jobs.stage IN ('found', 'shortlisted', 'resume')
    AND ((candidate.listing AND existing_key.listing) OR same_apply_posting(
      jobs.company, jobs.title, jobs.url, prior.company, prior.title, prior.url, candidate.norm_url
    ))
    AND NOT saved_requisitions_conflict(candidate.job_id, existing_app.job_id)
  GROUP BY candidate.job_id
)
UPDATE jobs
SET stage = 'hidden',
    hide_owner = 'closed_listing',
    stage_at = CAST(unixepoch('subsec') * 1000 AS INTEGER),
    stage_note = CASE WHEN duplicates.already_applied
      THEN 'Duplicate of an existing applied posting.'
      ELSE 'Duplicate of an existing application posting.'
    END
FROM duplicates
WHERE jobs.id = duplicates.job_id
  AND NOT EXISTS (
    SELECT 1 FROM applications own_app
    WHERE own_app.job_id = jobs.id
      AND (
        NOT duplicates.already_applied
        OR own_app.state IN ('submitted', 'submitting', 'uncertain', 'running', 'queued', 'ready', 'needs_you')
      )
  );
`;

const RECONCILE_APP_ERRORS_AND_ASSETS_SQL = `
-- 7. Backfill legacy failed and stopped applications that were recorded with a NULL or blank error.
-- Never touch needs_you rows (needs_you keeps error = NULL).
UPDATE applications
SET error = 'Application stopped with an unrecorded error before completion.'
WHERE state = 'failed'
  AND (error IS NULL OR trim(error) = '');

UPDATE applications
SET error = CASE
      WHEN posting_closed = 1 THEN 'Closed: this vacancy is no longer accepting applications.'
      ELSE '${STOPPED_WITHOUT_RECORDED_REASON}'
    END
WHERE state = 'stopped'
  AND (error IS NULL OR trim(error) = '');

-- 9. Backfill resume_pdf_assets rows for submitted applications that recorded a resume artifact.
INSERT OR IGNORE INTO resume_pdf_assets (job_id, path, approved_at, sha256)
SELECT
  a.job_id,
  json_extract(d.resume_artifact_json, '$.filePath'),
  COALESCE(
    CASE
      WHEN NULLIF(trim(json_extract(d.resume_artifact_json, '$.approvedAt')), '') IS NOT NULL
      THEN CAST(unixepoch(json_extract(d.resume_artifact_json, '$.approvedAt'), 'subsec') * 1000 AS INTEGER)
    END,
    r.approved_at,
    a.submitted_at,
    a.updated_at
  ),
  json_extract(d.resume_artifact_json, '$.sha256')
FROM applications a
JOIN application_details d ON d.application_id = a.id
LEFT JOIN resumes r ON r.job_id = a.job_id
WHERE a.state = 'submitted'
  AND COALESCE(
    CASE WHEN json_valid(a.submission_outcome_json)
      THEN json_extract(a.submission_outcome_json, '$.resultId')
    END,
    'application_' || a.id || '_attempt_' || d.attempt
  ) = 'application_' || a.id || '_attempt_' || d.attempt
  AND json_valid(d.resume_artifact_json)
  AND NULLIF(trim(json_extract(d.resume_artifact_json, '$.filePath')), '') IS NOT NULL
  AND NULLIF(trim(json_extract(d.resume_artifact_json, '$.sha256')), '') IS NOT NULL;
`;

const RECONCILE_SEND_OUTCOMES_SQL = `
-- 8a. Deduplicate exact same-preflight duplicate 'submitted' rows in send_outcomes,
-- keeping the earliest/most complete verified row and repointing references first.
WITH ranked_submitted AS (
  SELECT
    id,
    job_id,
    value,
    COALESCE(
      NULLIF(json_extract(value, '$.preflightId'), ''),
      NULLIF(json_extract(value, '$.idempotencyKey'), '')
    ) AS grp_key,
    ROW_NUMBER() OVER (
      PARTITION BY
        job_id,
        COALESCE(
          NULLIF(json_extract(value, '$.preflightId'), ''),
          NULLIF(json_extract(value, '$.idempotencyKey'), '')
        )
      ORDER BY
        CASE WHEN NULLIF(trim(json_extract(value, '$.verifiedAt')), '') IS NOT NULL THEN 0 ELSE 1 END ASC,
        CASE WHEN COALESCE(json_array_length(value, '$.evidence'), 0) > 0 THEN 0 ELSE 1 END ASC,
        COALESCE(json_extract(value, '$.verifiedAt'), json_extract(value, '$.attemptedAt'), '') ASC,
        COALESCE(json_array_length(value, '$.evidence'), 0) DESC,
        id ASC
    ) AS rn
  FROM send_outcomes
  WHERE json_valid(value)
    AND json_extract(value, '$.outcome') = 'submitted'
    AND NOT ${revisedSubmittedRecord("send_outcomes")}
    AND COALESCE(
      NULLIF(json_extract(value, '$.preflightId'), ''),
      NULLIF(json_extract(value, '$.idempotencyKey'), '')
    ) IS NOT NULL
),
losers AS (
  SELECT l.id AS loser_id, w.id AS winner_id, w.value AS winner_value
  FROM ranked_submitted l
  JOIN ranked_submitted w
    ON w.job_id = l.job_id
   AND w.grp_key = l.grp_key
   AND w.rn = 1
  WHERE l.rn > 1
)
UPDATE applications
SET submission_outcome_id = (SELECT winner_id FROM losers WHERE loser_id = applications.submission_outcome_id),
    submission_outcome_json = (SELECT winner_value FROM losers WHERE loser_id = applications.submission_outcome_id)
WHERE submission_outcome_id IN (SELECT loser_id FROM losers)
  AND NOT EXISTS (
    SELECT 1 FROM applications other
    WHERE other.submission_outcome_id = (SELECT winner_id FROM losers WHERE loser_id = applications.submission_outcome_id)
      AND other.id <> applications.id
  );

WITH ranked_submitted AS (
  SELECT
    id,
    job_id,
    value,
    COALESCE(
      NULLIF(json_extract(value, '$.preflightId'), ''),
      NULLIF(json_extract(value, '$.idempotencyKey'), '')
    ) AS grp_key,
    ROW_NUMBER() OVER (
      PARTITION BY
        job_id,
        COALESCE(
          NULLIF(json_extract(value, '$.preflightId'), ''),
          NULLIF(json_extract(value, '$.idempotencyKey'), '')
        )
      ORDER BY
        CASE WHEN NULLIF(trim(json_extract(value, '$.verifiedAt')), '') IS NOT NULL THEN 0 ELSE 1 END ASC,
        CASE WHEN COALESCE(json_array_length(value, '$.evidence'), 0) > 0 THEN 0 ELSE 1 END ASC,
        COALESCE(json_extract(value, '$.verifiedAt'), json_extract(value, '$.attemptedAt'), '') ASC,
        COALESCE(json_array_length(value, '$.evidence'), 0) DESC,
        id ASC
    ) AS rn
  FROM send_outcomes
  WHERE json_valid(value)
    AND json_extract(value, '$.outcome') = 'submitted'
    AND NOT ${revisedSubmittedRecord("send_outcomes")}
    AND COALESCE(
      NULLIF(json_extract(value, '$.preflightId'), ''),
      NULLIF(json_extract(value, '$.idempotencyKey'), '')
    ) IS NOT NULL
),
losers AS (
  SELECT l.id AS loser_id, w.id AS winner_id
  FROM ranked_submitted l
  JOIN ranked_submitted w
    ON w.job_id = l.job_id
   AND w.grp_key = l.grp_key
   AND w.rn = 1
  WHERE l.rn > 1
)
UPDATE send_keys
SET value = json_set(
      value,
      '$.outcomeId',
      (SELECT winner_id FROM losers WHERE loser_id = json_extract(send_keys.value, '$.outcomeId'))
    )
WHERE json_valid(value)
  AND json_extract(value, '$.outcome') = 'submitted'
  AND json_extract(value, '$.outcomeId') IN (SELECT loser_id FROM losers);

WITH ranked_submitted AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY
        job_id,
        COALESCE(
          NULLIF(json_extract(value, '$.preflightId'), ''),
          NULLIF(json_extract(value, '$.idempotencyKey'), '')
        )
      ORDER BY
        CASE WHEN NULLIF(trim(json_extract(value, '$.verifiedAt')), '') IS NOT NULL THEN 0 ELSE 1 END ASC,
        CASE WHEN COALESCE(json_array_length(value, '$.evidence'), 0) > 0 THEN 0 ELSE 1 END ASC,
        COALESCE(json_extract(value, '$.verifiedAt'), json_extract(value, '$.attemptedAt'), '') ASC,
        COALESCE(json_array_length(value, '$.evidence'), 0) DESC,
        id ASC
    ) AS rn
  FROM send_outcomes
  WHERE json_valid(value)
    AND json_extract(value, '$.outcome') = 'submitted'
    AND NOT ${revisedSubmittedRecord("send_outcomes")}
    AND COALESCE(
      NULLIF(json_extract(value, '$.preflightId'), ''),
      NULLIF(json_extract(value, '$.idempotencyKey'), '')
    ) IS NOT NULL
)
DELETE FROM send_outcomes
WHERE id IN (SELECT id FROM ranked_submitted WHERE rn > 1);
`;

const RECONCILE_UNCERTAIN_WITH_SUBMITTED_SQL = `
-- 8c. Reconcile applications stuck in 'uncertain' when send_outcomes already holds
-- a confirmed 'submitted' outcome (and send_keys has not revised that preflight back
-- to outcome_uncertain/not_submitted). Never touches genuinely unsettled uncertain rows.
WITH confirmed_outcomes AS (
  SELECT
    a.id AS app_id,
    so.id AS outcome_id,
    so.value AS outcome_json,
    ROW_NUMBER() OVER (
      PARTITION BY a.id
      ORDER BY
        COALESCE(json_extract(so.value, '$.verifiedAt'), json_extract(so.value, '$.attemptedAt'), '') DESC,
        so.id DESC
    ) AS rn
  FROM applications a
  JOIN send_outcomes so
    ON so.job_id = CAST(a.job_id AS TEXT)
  WHERE a.state = 'uncertain'
    AND json_valid(so.value)
    AND json_extract(so.value, '$.outcome') = 'submitted'
    AND NULLIF(trim(json_extract(so.value, '$.verifiedAt')), '') IS NOT NULL
    AND (
      json_extract(so.value, '$.applicationRecordId') IS NULL
      OR json_extract(so.value, '$.applicationRecordId') = 'application_' || a.id
    )
    AND NOT ${revisedSubmittedRecord("so")}
    AND NOT EXISTS (
      SELECT 1 FROM send_keys sk
      WHERE json_valid(sk.value)
        AND (
          (NULLIF(json_extract(so.value, '$.preflightId'), '') IS NOT NULL AND sk.preflight_id = json_extract(so.value, '$.preflightId'))
          OR (NULLIF(json_extract(so.value, '$.idempotencyKey'), '') IS NOT NULL AND sk.idempotency_key = json_extract(so.value, '$.idempotencyKey'))
        )
        AND json_extract(sk.value, '$.outcome') IN ('outcome_uncertain', 'not_submitted')
    )
),
best_confirmed AS (
  SELECT app_id, outcome_id, outcome_json
  FROM confirmed_outcomes
  WHERE rn = 1
)
UPDATE applications
SET state = 'submitted',
    submitted_at = COALESCE(
      submitted_at,
      CAST(unixepoch(json_extract((SELECT outcome_json FROM best_confirmed WHERE app_id = applications.id), '$.verifiedAt'), 'subsec') * 1000 AS INTEGER),
      CAST(unixepoch(json_extract((SELECT outcome_json FROM best_confirmed WHERE app_id = applications.id), '$.attemptedAt'), 'subsec') * 1000 AS INTEGER),
      updated_at
    ),
    submission_outcome_id = CASE
      WHEN NOT EXISTS (
        SELECT 1 FROM applications other
        WHERE other.submission_outcome_id = (SELECT outcome_id FROM best_confirmed WHERE app_id = applications.id)
          AND other.id <> applications.id
      )
      THEN (SELECT outcome_id FROM best_confirmed WHERE app_id = applications.id)
      ELSE submission_outcome_id
    END,
    submission_outcome_json = (SELECT outcome_json FROM best_confirmed WHERE app_id = applications.id),
    error = NULL,
    updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE id IN (SELECT app_id FROM best_confirmed);

UPDATE tracker
SET status = 'applied',
    applied_at = COALESCE(
      applied_at,
      (SELECT COALESCE(a.submitted_at, a.updated_at) FROM applications a WHERE a.job_id = tracker.job_id AND a.state = 'submitted')
    ),
    status_at = COALESCE(
      (SELECT COALESCE(a.submitted_at, a.updated_at) FROM applications a WHERE a.job_id = tracker.job_id AND a.state = 'submitted'),
      status_at
    )
WHERE status IN ('applying', 'not_sent', 'withdrawn')
  AND applied_at IS NULL
  AND EXISTS (
    SELECT 1 FROM applications a
    WHERE a.job_id = tracker.job_id
      AND a.state = 'submitted'
  );
`;

const RECONCILE_NEEDS_YOU_SUFFIXES_SQL = `
-- 10. Strip trailing " — Select..." / " - Select..." combobox placeholder suffixes
-- from existing open needs_you.prompt rows (and open question_context_json prompts).
UPDATE needs_you
SET prompt = ${stripSelectSuffixSql("prompt")},
    prompt_key = CASE
      WHEN prompt_key LIKE '% select' AND length(prompt_key) > 7
      THEN rtrim(substr(prompt_key, 1, length(prompt_key) - 7))
      ELSE prompt_key
    END
WHERE resolved_at IS NULL
  AND ${stripSelectSuffixSql("prompt")} <> prompt
  AND trim(${stripSelectSuffixSql("prompt")}) <> '';

UPDATE application_needs_you
SET question_context_json = json_set(
      question_context_json,
      '$.prompt',
      ${stripSelectSuffixSql("json_extract(question_context_json, '$.prompt')")}
    )
WHERE question_context_json IS NOT NULL
  AND json_valid(question_context_json)
  AND json_extract(question_context_json, '$.prompt') IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM needs_you t
    WHERE t.id = application_needs_you.task_id
      AND t.resolved_at IS NULL
  )
  AND ${stripSelectSuffixSql("json_extract(question_context_json, '$.prompt')")} <> json_extract(question_context_json, '$.prompt')
  AND trim(${stripSelectSuffixSql("json_extract(question_context_json, '$.prompt')")}) <> '';
`;

const RECONCILE_STALE_RESUMES_SQL = `
-- 11. Clear stale resumes.state = 'failed' rows for jobs that are already stage = 'applied'
-- without losing any saved draft/PDF/approval data.
UPDATE resumes
SET state = 'ready',
    error = NULL,
    posting_result_json = NULL,
    updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE state = 'failed'
  AND EXISTS (
    SELECT 1 FROM jobs j
    WHERE j.id = resumes.job_id
      AND j.stage = 'applied'
  )
  AND (
    draft_json IS NOT NULL
    OR pdf_path IS NOT NULL
    OR approved_at IS NOT NULL
    OR previous_json IS NOT NULL
    OR level = 'original'
  );

DELETE FROM resumes
WHERE state = 'failed'
  AND draft_json IS NULL
  AND pdf_path IS NULL
  AND approved_at IS NULL
  AND previous_json IS NULL
  AND level <> 'original'
  AND EXISTS (
    SELECT 1 FROM jobs j
    WHERE j.id = resumes.job_id
      AND j.stage = 'applied'
  );
`;

const RECONCILE_LEGACY_SCORER_STALE_FIT_SQL = `
-- 12. Clear legacy scorer-stale (fit_stale = 3) rows back to cached (fit_stale = 0),
-- preserving cached fit_score/fit_summary/fit_json and leaving fit_stale = 1, 2, 4 intact.
UPDATE jobs
SET fit_stale = 0
WHERE stage IN ('found', 'hidden', 'shortlisted', 'resume', 'applied')
  AND fit_stale = 3;

-- 13. Clear stuck fit_stale flags on rows past 'found' (shortlisted/resume/applied)
-- or holding an active/open application so mid-lifecycle fit scores never drift.
UPDATE jobs
SET fit_stale = 0
WHERE stage IN ('shortlisted', 'resume', 'applied')
  AND fit_stale <> 0;

UPDATE jobs
SET fit_stale = 0
WHERE id IN (
    SELECT a.job_id FROM applications a
    WHERE a.submitted_at IS NOT NULL
      OR a.state IN ('queued', 'running', 'submitting', 'needs_you', 'ready', 'submitted', 'uncertain')
  )
  AND fit_stale <> 0;
`;

function tableHasRows(db: DatabaseSync, table: string): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get());
}

const LISTING_FIT_STALE_TRIGGERS_SQL = `
DROP TRIGGER IF EXISTS listing_fit_stale;
DROP TRIGGER IF EXISTS listing_row_fit_stale;
DROP TRIGGER IF EXISTS listing_read_fit_stale;
DROP TRIGGER IF EXISTS listing_card_fit_stale;
DROP TRIGGER IF EXISTS listing_apply_url_fit_stale;
DROP TRIGGER IF EXISTS listing_date_fit_stale;
CREATE TRIGGER listing_fit_stale AFTER UPDATE OF description, seniority, employment_type, salary_min, salary_max, salary_currency ON job_details
WHEN OLD.description IS NOT NEW.description OR OLD.seniority IS NOT NEW.seniority OR OLD.employment_type IS NOT NEW.employment_type OR OLD.salary_min IS NOT NEW.salary_min OR OLD.salary_max IS NOT NEW.salary_max OR OLD.salary_currency IS NOT NEW.salary_currency
BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.job_id AND stage NOT IN ('shortlisted','resume','applied') AND hide_owner IS NOT 'closed_listing' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=jobs.id AND (a.submitted_at IS NOT NULL OR a.state IN ('queued','running','submitting','needs_you','ready','submitted','uncertain'))); END;
CREATE TRIGGER listing_row_fit_stale AFTER UPDATE OF title, company, location, work_modes, salary_text ON jobs
WHEN OLD.title IS NOT NEW.title OR OLD.company IS NOT NEW.company OR OLD.location IS NOT NEW.location OR OLD.work_modes IS NOT NEW.work_modes OR OLD.salary_text IS NOT NEW.salary_text
BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.id AND stage NOT IN ('shortlisted','resume','applied') AND hide_owner IS NOT 'closed_listing' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=jobs.id AND (a.submitted_at IS NOT NULL OR a.state IN ('queued','running','submitting','needs_you','ready','submitted','uncertain'))); END;
CREATE TRIGGER listing_read_fit_stale AFTER UPDATE OF facts_json ON job_details
WHEN json_extract(OLD.facts_json, '$.fullListingRead') IS NOT json_extract(NEW.facts_json, '$.fullListingRead')
BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.job_id AND stage NOT IN ('shortlisted','resume','applied') AND hide_owner IS NOT 'closed_listing' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=jobs.id AND (a.submitted_at IS NOT NULL OR a.state IN ('queued','running','submitting','needs_you','ready','submitted','uncertain'))); END;
CREATE TRIGGER listing_card_fit_stale AFTER UPDATE OF facts_json ON job_details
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
CREATE TRIGGER listing_apply_url_fit_stale AFTER UPDATE OF apply_url ON jobs
WHEN OLD.apply_url IS NOT NEW.apply_url
BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.id AND stage NOT IN ('shortlisted','resume','applied') AND hide_owner IS NOT 'closed_listing' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=jobs.id AND (a.submitted_at IS NOT NULL OR a.state IN ('queued','running','submitting','needs_you','ready','submitted','uncertain'))); END;
CREATE TRIGGER listing_date_fit_stale AFTER UPDATE OF posted_at ON jobs
WHEN OLD.posted_at IS NOT NEW.posted_at
BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.id AND stage NOT IN ('shortlisted','resume','applied') AND hide_owner IS NOT 'closed_listing' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=jobs.id AND (a.submitted_at IS NOT NULL OR a.state IN ('queued','running','submitting','needs_you','ready','submitted','uncertain'))); END;
`;

function upgradeListingFitStaleTriggers(db: DatabaseSync): void {
  const outdated = db
    .prepare(
      `SELECT 1 FROM sqlite_master
       WHERE type = 'trigger'
         AND name IN (
           'listing_fit_stale',
           'listing_row_fit_stale',
           'listing_read_fit_stale',
           'listing_card_fit_stale',
           'listing_apply_url_fit_stale',
           'listing_date_fit_stale'
         )
         AND (
           sql NOT LIKE '%fit_stale=5%'
           OR sql NOT LIKE '%stage NOT IN (''shortlisted'',''resume'',''applied'')%'
           OR sql NOT LIKE '%''submitting''%'
           OR sql NOT LIKE '%hide_owner IS NOT ''closed_listing''%'
           OR (name='listing_card_fit_stale' AND (
             sql NOT LIKE '%$.employerPosting%'
             OR sql NOT LIKE '%$.postingDateEvidence.card.text%'
             OR sql NOT LIKE '%$.postingDateEvidence.detail.text%'
             OR sql NOT LIKE '%$.atsAvailabilityEvidence.reason%'
             OR sql NOT LIKE '%$.atsAvailabilityEvidence.requestedUrl%'
             OR sql NOT LIKE '%$.applyLinkRedirectEvidence.requestedUrl%'
             OR sql NOT LIKE '%$.applyLinkRedirectEvidence.differentHost%'
             OR sql NOT LIKE '%$.applyLinkRedirectEvidence.genericOrNonPosting%'
             OR sql NOT LIKE '%$.activeFeedEvidence.sourceId%'
             OR sql NOT LIKE '%$.activeFeedEvidence.absentFromLatestCompleteRead'') = 1%'
             OR sql NOT LIKE '%$.sourcePostingDates%'
           ))
         )
       LIMIT 1`,
    )
    .get();
  if (outdated) db.exec(LISTING_FIT_STALE_TRIGGERS_SQL);
}

const JOB_FIT_ORDER_INDEXES_SQL = `
DROP INDEX IF EXISTS jobs_by_fit;
DROP INDEX IF EXISTS jobs_by_search;
DROP INDEX IF EXISTS jobs_by_mode_fit;
CREATE INDEX jobs_by_fit ON jobs (stage, fit_score DESC, CASE WHEN posted_at > 0 THEN posted_at ELSE found_at END DESC, found_at DESC, id DESC);
CREATE INDEX jobs_by_search ON jobs (found_by, stage, fit_score DESC, CASE WHEN posted_at > 0 THEN posted_at ELSE found_at END DESC, found_at DESC, id DESC);
CREATE INDEX jobs_by_mode_fit ON jobs (stage, work_modes, fit_score DESC, CASE WHEN posted_at > 0 THEN posted_at ELSE found_at END DESC, found_at DESC, id DESC);
`;

function upgradeJobFitOrderIndexes(db: DatabaseSync): void {
  const outdated = db
    .prepare(
      `SELECT 1 FROM sqlite_master
       WHERE type = 'index'
         AND name IN ('jobs_by_fit', 'jobs_by_search', 'jobs_by_mode_fit')
         AND sql NOT LIKE '%CASE WHEN posted_at > 0 THEN posted_at ELSE found_at END%'
       LIMIT 1`,
    )
    .get();
  if (outdated) db.exec(JOB_FIT_ORDER_INDEXES_SQL);
}

const RECONCILE_LEGACY_VERSION = "1";

const JOB_STORE_MAINTENANCE_META_SCHEMA = `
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
    db.function(
      "is_reconcile_non_posting_url",
      { deterministic: true },
      isReconcileNonPostingUrl,
    );
    db.exec(RECONCILE_JUNK_APPLY_URLS_SQL);
    if (tableHasRows(db, "job_keys")) {
      db.function(
        "reconcile_norm_job_key",
        { deterministic: true },
        reconcileNormJobKey,
      );
      reconcileMixedCaseJobKeys(db);
    }
    if (hasApplications) {
      const conflictSql = createStatements(db);
      db.function("job_posting_key", { deterministic: true }, (url) =>
        typeof url === "string" && isSpecificApplyUrl(url)
          ? normalizeUrl(url)
          : null,
      );
      db.function(
        "same_apply_posting",
        { deterministic: true },
        (company, title, url, otherCompany, otherTitle, otherUrl, target) =>
          Number(
            sameApplyPosting(
              {
                company: String(company),
                title: String(title),
                url: String(url),
              },
              {
                company: String(otherCompany),
                title: String(otherTitle),
                url: String(otherUrl),
              },
              String(target),
            ),
          ),
      );
      db.function(
        "saved_requisitions_conflict",
        { deterministic: true },
        (leftId, rightId) =>
          Number(
            savedRequisitionsConflict(
              conflictSql,
              Number(leftId),
              Number(rightId),
            ),
          ),
      );
      db.exec(RECONCILE_DUPLICATE_JOBS_SQL);
    }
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

/**
 * Idempotently widens `tracker.status` CHECK constraint on existing databases
 * to include `'not_sent'`, preserving all rows inside a transaction. Indexes,
 * triggers and `tracker_counts` are recreated/resynced by `JOB_STORE_SCHEMA`.
 */
export function migrateTrackerStatuses(db: DatabaseSync): void {
  const table = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tracker'",
    )
    .get() as { sql: string } | undefined;
  if (!table || table.sql.includes("'not_sent'")) return;
  const ownTransaction = !db.isTransaction;
  if (ownTransaction) {
    db.exec("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE");
  }
  try {
    const existingColumns = new Set(
      (
        db.prepare("SELECT name FROM pragma_table_info('tracker')").all() as {
          name: string;
        }[]
      ).map((col) => col.name),
    );
    const hasArchivedAt = existingColumns.has("archived_at");
    const columns = hasArchivedAt
      ? "job_id, status, status_at, status_change_id, applied_at, next_at, next_title, archived_at"
      : "job_id, status, status_at, status_change_id, applied_at, next_at, next_title";
    db.exec(`
      ${TRACKER_TABLE.replace("IF NOT EXISTS tracker", "tracker_expanded")}
      INSERT INTO tracker_expanded (${columns}) SELECT ${columns} FROM tracker;
      PRAGMA legacy_alter_table = ON;
      DROP TABLE tracker;
      ALTER TABLE tracker_expanded RENAME TO tracker;
      PRAGMA legacy_alter_table = OFF;
    `);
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
 * Idempotently widens `jobs.hide_owner` CHECK constraint on existing databases
 * to include `'ineligible_listing'`, preserving all rows, rowids and child
 * foreign keys inside a transaction. Indexes and triggers on `jobs` are
 * recreated by `JOB_STORE_SCHEMA`.
 */
export function migrateJobHideOwners(db: DatabaseSync): void {
  const table = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'jobs'",
    )
    .get() as { sql: string } | undefined;
  if (!table || table.sql.includes("'ineligible_listing'")) return;
  const ownTransaction = !db.isTransaction;
  if (ownTransaction) {
    db.exec("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE");
  }
  try {
    db.exec(JOBS_TABLE.replace("IF NOT EXISTS jobs", "jobs_expanded"));
    const targetColumns = new Set(
      (
        db
          .prepare("SELECT name FROM pragma_table_info('jobs_expanded')")
          .all() as { name: string }[]
      ).map((col) => col.name),
    );
    const sharedColumns = (
      db.prepare("SELECT name FROM pragma_table_info('jobs')").all() as {
        name: string;
      }[]
    )
      .map((col) => col.name)
      .filter((name) => targetColumns.has(name));
    const columnList = sharedColumns.join(", ");
    db.exec(`
      INSERT INTO jobs_expanded (${columnList}) SELECT ${columnList} FROM jobs;
      PRAGMA legacy_alter_table = ON;
      DROP TABLE jobs;
      ALTER TABLE jobs_expanded RENAME TO jobs;
      PRAGMA legacy_alter_table = OFF;
    `);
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

/** One row per Needs you workbench action: what Undo restores. */
const NEEDS_YOU_BULK_SCHEMA = `CREATE TABLE IF NOT EXISTS needs_you_bulk_undo(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  action TEXT NOT NULL,
  items_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS needs_you_fact_key ON needs_you(fact_key, country) WHERE resolved_at IS NULL AND fact_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS needs_you_parked ON needs_you(id) WHERE resolved_at IS NULL AND parked_at IS NOT NULL;`;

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

const LOCATION_FIT_SCHEMA = `
CREATE TRIGGER IF NOT EXISTS location_fit_return AFTER UPDATE OF stage ON jobs
WHEN NEW.stage = 'found' AND OLD.stage <> 'found' AND NEW.location_fit_pending = 1
BEGIN ${wakeLocationFit("NEW.id")} END;
CREATE TRIGGER IF NOT EXISTS location_fit_application AFTER UPDATE OF state, submitted_at ON applications
WHEN OLD.state IS NOT NEW.state OR OLD.submitted_at IS NOT NEW.submitted_at
BEGIN ${wakeLocationFit("OLD.job_id")} END;
CREATE TRIGGER IF NOT EXISTS location_fit_removed AFTER DELETE ON applications
BEGIN ${wakeLocationFit("OLD.job_id")} END;
`;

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
