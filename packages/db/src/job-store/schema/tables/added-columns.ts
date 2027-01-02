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
    table: "tracker_reply_checks",
    column: "earlier_mail_read_json",
    definition: "TEXT",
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
