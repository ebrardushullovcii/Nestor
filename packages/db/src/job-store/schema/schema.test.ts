import { ReplyCheckFindingSchema, type FoundJob } from "@nestor/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApplicationStore } from "../applications/application-store";
import { invalidateEmployerFits } from "../fit/employer-fits";
import { createHomeStore } from "../overview/home";
import { createPreferencesStore } from "../profile/preferences-store";
import { createReplyScheduleStore } from "../tracker/replies/board-schedule";
import { JOB_STORE_SCHEMA } from "./schema";
import { createTrackerStore } from "../tracker/tracker";
import { addMissingColumns } from "./open-database";
import { openJobStore } from "../open-job-store";
import { JOB_STORE_ADDED_COLUMNS } from "./tables/added-columns";

/**
 * Every column a store file people use can have: the layout their files were
 * created with (version 6), plus every table added since. None may go, and a
 * column added to one of these tables must be in JOB_STORE_ADDED_COLUMNS. A
 * new table adds its line here in the same change; a line never changes.
 */
const RELEASED_COLUMNS: Record<string, string> = {
  fit_context: "id fingerprint",
  job_fit_history:
    "id job_id scored_at before_score after_score changed before_json after_json",
  legacy_workspace_imports: "source completed_at counts_json",
  legacy_workspace_jobs: "old_id job_id",
  activity_control: "id paused paused_at reason pause_behavior",
  board_check_boards:
    "host board_url history_url status summary_line last_checked_at next_check_at signed_out_at checking_started_at matched_count changes_count ambiguous_count last_error",
  board_check_schedule:
    "id enabled next_check_at last_checked_at last_failed_at summary",
  reply_check_schedule:
    "id enabled next_check_at last_checked_at last_failed_at",
  application_answer_runs:
    "id application_id task_id origin answered_attempt queued_at started_at cancelled_at dismissed",
  application_attempt_progress: "application_id attempt progress_json",
  application_details:
    "application_id attempt resume_artifact_json execution_json review_json authority_envelope_id profile_digest access_recheck",
  application_facts_revision: "id revision changed_at",
  application_facts_snapshot: "revision profile_json answers_json",
  application_instructions: "application_id conversation_id mode",
  application_needs_you: "application_id attempt field_key task_id",
  answer_approvals: "id profile_id revision value",
  application_origins: "application_id origin",
  application_own_send_reports:
    "id application_id outcome_id reported_at report_json before_json undone_at correction_json",
  application_receipt_checks: "application_id attempt",
  application_mailbox_receipts:
    "application_id attempt result received_at checked_at",
  application_resume_archive: "application_id attempt resume_artifact_json",
  application_sends:
    "application_id send_no call_key attempt job_id sent_at recorded_at capture sent_by company title listing_url fit_score fit_short fit_summary fit_scored_at fit_scorer_version posted_at found_on sent_to resume_level resume_file_name resume_sha256 resume_basis",
  application_standing_sends:
    "application_id send_no attempt sent_at outcome_id",
  applications:
    "id job_id mode state attempt queued_at updated_at submitted_at error submission_outcome_id submission_outcome_json",
  employer_answer_edits: "task_id answer scope updated_at",
  employer_answer_history: "id task_id at answer use",
  forgotten_form_answer_sources: "task_id answer_id withdrawn_at",
  form_answer_undo: "id at items_json",
  form_answers:
    "id answer_key country site_origin prompt prompt_key answer kind label role_families_json proof_entry_ids_json needs_confirmation input options_json updated_at",
  form_answers_text: "prompt answer",
  job_details:
    "job_id description summary seniority employment_type salary_min salary_max salary_currency facts_json fit_json",
  job_keys: "key job_id",
  listing_card_evidence: "url source_id job_id fingerprint record_fingerprint",
  job_move_items: "move_id job_id from_stage from_stage_at from_stage_note",
  job_moves: "id at to_stage",
  job_sightings: "job_id url site source_id source_label apply_url seen_at",
  job_site_undo: "id at items_json",
  job_sites:
    "id label url enabled provider lane health last_searched_at sign_in_state custom_instructions instruction_status validated_instruction_id draft_instruction_id last_debug_run_id last_verified_at stale_reason",
  job_sites_fts: "label url",
  job_stage_counts: "stage n",
  jobs: "id stage stage_at stage_note title company location work_modes salary_text fit_score fit_summary posted_at found_at seen_at found_by source_label source_count url apply_url",
  jobs_text: "title company location",
  needs_you:
    "id kind answer_key country site_origin prompt prompt_key reuse_prompt input options_json opened_at resolved_at answer",
  needs_you_bulk_undo: "id at action items_json",
  needs_you_counts: "kind n",
  needs_you_drafts: "task_id answer remember revision",
  needs_you_text: "prompt",
  resume_pdf_assets: "job_id path approved_at sha256",
  resume_source_refs: "id hash payload_json",
  resume_source_refs_meta: "id migrated reclaim_pending",
  resume_changes:
    "id job_id before_json before_stage after_stage expected_updated_at undone_at",
  profile:
    "id first_name last_name middle_name full_name preferred_display_name headline summary current_location current_city current_region current_country time_zone years_experience email secondary_email phone portfolio_url linkedin_url github_url personal_website_url work_eligibility_requires_visa_sponsorship work_eligibility_willing_to_relocate work_eligibility_willing_to_travel work_eligibility_remote_eligible work_eligibility_notice_period_days work_eligibility_available_start_date work_eligibility_security_clearance work_eligibility_work_authorization_in_own_words professional_summary_short_value_proposition professional_summary_full_summary professional_summary_leadership_summary professional_summary_domain_focus_summary narrative_professional_story narrative_next_chapter_summary narrative_career_transition_summary application_identity_preferred_email application_identity_preferred_phone",
  profile_certifications:
    "seq id name issuer issue_date expiry_date credential_url is_draft",
  profile_edit_draft: "id token value",
  profile_education:
    "seq id school_name degree field_of_study location start_date end_date summary is_draft",
  profile_experiences:
    "seq id company_name company_url title employment_type location start_date end_date summary people_management_scope ownership_scope is_current is_draft",
  profile_goals:
    "id search_selectivity shift_preference minimum_salary_usd target_salary_usd salary_currency approval_mode tailoring_mode compensation_basis compensation_minimum compensation_maximum compensation_interval compensation_currency compensation_currency_status weekly_hours_minimum weekly_hours_maximum",
  profile_history: "id created_at sequence trigger value",
  profile_identity: "id profile_id",
  profile_import_candidates: "id run_id resolution created_at value",
  profile_import_documents: "id run_id source_resume_id created_at value",
  profile_import_runs: "id source_resume_id status started_at value",
  profile_items: "id scope owner field value position",
  profile_links: "seq id label url kind is_draft",
  profile_messages: "id created_at role value",
  profile_projects:
    "seq id name project_type summary role outcome project_url repository_url case_study_url",
  profile_proof_bank: "seq id title claim hero_metric supporting_context",
  profile_proof_bank_provenance_meta: "id migrated",
  profile_resume_source:
    "id source_id file_name uploaded_at storage_path sha256 text_updated_at extraction_status last_analyzed_at analysis_provider_kind analysis_provider_label source_identity_full_name source_identity_email ownership_acknowledged_source_full_name ownership_acknowledged_source_email ownership_acknowledged_at",
  profile_resume_text: "id body",
  profile_revision: "id version",
  profile_settings:
    "id resume_format resume_template_id font_preset appearance_theme collapse_side_menu_with_assistant write_resumes_on_shortlist human_review_required allow_auto_submit_override application_automation_mode salary_disclosure keep_session_alive discovery_only resume_application_mode cover_letter_tone cover_letter_length cover_letter_language cover_letter_sample ai_behavior_profile_assistant_initiative ai_behavior_profile_assistant_reply_style ai_behavior_job_search_selectivity ai_behavior_job_search_remote_counts_as_any_location ai_behavior_applying_cover_letter_policy ai_behavior_applying_written_answer_length application_crm_no_response_automation_enabled application_crm_no_response_automation_after_days",
  prepared_forms: "id value",
  profile_setup:
    "id status current_step completed_at last_resumed_at reviewed_steps",
  profile_setup_reviews: "id position status critical section value",
  profile_spoken_languages:
    "seq id language proficiency notes interview_preference",
  profile_tracker_stages: "id label base_stage color position is_terminal",
  profile_work_permissions:
    "country conditions requires_future_sponsorship position",
  related_listing_cards: "url role_goals_key card_fingerprint",
  resumes:
    "job_id level state updated_at error draft_json previous_json approved_at pdf_path",
  search_sources:
    "id search_id source_id label url state lane phase cards related unrelated seen failed_reads full_reads partial_reads found added hidden message",
  search_source_queue: "search_id source_id target_json full completed",
  search_listing_queue:
    "id search_id source_id url card_json leased completed_as browser_read",
  search_source_navigation: "search_id source_id start_url progress_json",
  search_source_pages: "search_id source_id url links_json",
  searches:
    "id state settings_json started_at finished_at sources_total sources_done found added merged scored error",
  seen_listing_cards: "url role_goals_key card_fingerprint verdict",
  send_authorities: "id status value",
  send_grants: "id preflight_id idempotency_key value",
  send_keys: "id idempotency_key preflight_id value",
  send_markers: "id idempotency_key preflight_id value",
  send_outcomes: "id job_id value",
  send_preflights: "id idempotency_key value",
  site_instructions: "id target_id updated_at value",
  site_quota_cooldowns:
    "origin quote scope reset_hint recorded_at expires_at source_application_id",
  source_needs_you: "source_id task_id requested_url",
  tracker:
    "job_id status status_at status_change_id applied_at next_at next_title",
  tracker_counts: "status n",
  tracker_reply_changes:
    "undo_id job_id status_before status_after outcome automatic",
  tracker_reply_candidates: "message_index job_id",
  tracker_reply_ambiguous:
    "id recorded_at outcome title summary at at_precision at_day due_at place",
  tracker_reply_assigned_undo:
    "undo_id ambiguous_id recorded_at outcome title summary at at_precision at_day due_at place candidates_json",
  tracker_events: "id job_id kind at title body due_at done_at place",
  earlier_applications: "employer_key title applied_on company recorded_at",
  tracker_reply_checks:
    "id status started_at finished_at checked_applications updated_applications added_events updated_events ambiguous_count undo_id availability summary error mailbox_url full_check_started_at",
  tracker_reply_dedupe: "fingerprint job_id event_id kind recorded_at",
  tracker_tags: "tag job_id",
  tracker_undo: "id at items_json",
  tracker_views: "id name filter_json sort",
  daily_run_schedule:
    "id enabled cadence time_local daily_send_cap next_run_at last_run_at active_cycle_id updated_at",
  daily_run_cycles:
    "id trigger status phase started_at finished_at search_id found_count shortlisted_count applied_count sent_count needs_you_count skipped_blocked_employers_count skipped_cap_count error",
  daily_run_shortlist: "job_id cycle_id",
  daily_run_applications: "cycle_id application_id",
  daily_run_preparations: "cycle_id job_id reason detail",
  ai_usage:
    "id request_id attempt created_at purpose provider model reasoning_effort input_tokens cached_input_tokens output_tokens reasoning_tokens estimated_cost_usd search_id site_id job_id application_id status",
  ai_provider_settings:
    "id configured_in_app provider_id base_url api_mode model reasoning_effort stage_overrides_json updated_at",
  job_store_maintenance_meta: "key value",
};

/** Every table but SQLite's own and the full-text indexes' shadow tables. */
function columnsOf(db: DatabaseSync): Map<string, string[]> {
  const tables = db
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )
    .all() as { name: string; sql: string }[];
  const virtual = tables
    .filter(({ sql }) => /^CREATE VIRTUAL TABLE/i.test(sql))
    .map(({ name }) => name);
  const shadow = (name: string) =>
    virtual.some(
      (v) =>
        /^_(config|content|data|docsize|idx)$/.test(name.slice(v.length)) &&
        name.startsWith(v),
    );
  return new Map(
    tables
      .filter(({ name }) => !shadow(name))
      .map(({ name }) => [
        name,
        (
          db.prepare("SELECT name FROM pragma_table_info(?)").all(name) as {
            name: string;
          }[]
        ).map((column) => column.name),
      ]),
  );
}

function foundJob(n: number): FoundJob {
  return {
    title: `Analyst ${n}`,
    company: `Spool ${n}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/jobs/${n}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Example Board",
    sourceJobId: String(n),
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Listing ${n}`,
  };
}

/** One row in each of `tables` that has none, with placeholder values. */
function seedRows(db: DatabaseSync, tables: ReadonlySet<string>) {
  db.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON");
  for (const table of tables) {
    const { n } = db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as {
      n: number;
    };
    if (n > 0) continue;
    const columns = (
      db.prepare("SELECT * FROM pragma_table_info(?)").all(table) as {
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
        pk: number;
      }[]
    ).filter(
      // Key columns too: a WITHOUT ROWID table has no rowid to fill them.
      (column) => (column.notnull && column.dflt_value === null) || column.pk,
    );
    const values = columns.map((column) => {
      // Adding a CHECK column makes SQLite validate the existing row as well.
      if (table === "applications" && column.name === "mode")
        return "confirm_before_submit";
      if (table === "applications" && column.name === "state") return "queued";
      if (table === "tracker" && column.name === "status") return "applied";
      if (table === "tracker_events" && column.name === "kind") return "reply";
      return /INT|REAL|NUM/iu.test(column.type) ? 1 : "seed";
    });
    db.prepare(
      columns.length
        ? `INSERT INTO "${table}" (${columns.map((c) => `"${c.name}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`
        : `INSERT INTO "${table}" DEFAULT VALUES`,
    ).run(...values);
  }
  db.exec("PRAGMA ignore_check_constraints = OFF; PRAGMA foreign_keys = ON");
}

function withFile(run: (file: string) => void) {
  const dir = mkdtempSync(path.join(tmpdir(), "job-store-schema-"));
  try {
    run(path.join(dir, "jobs.sqlite"));
  } finally {
    // A handle a failing test left open keeps Windows from deleting the
    // file; the test's own failure is the one to report.
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Left in the temp folder.
    }
  }
}

describe("job store schema", () => {
  it("keeps every released column, and lists each column added since", () => {
    withFile((file) => {
      openJobStore(file).close();
      const db = new DatabaseSync(file);
      const current = columnsOf(db);
      db.close();
      const added = new Set(
        JOB_STORE_ADDED_COLUMNS.map(
          ({ table, column }) => `${table}.${column}`,
        ),
      );
      for (const [table, list] of Object.entries(RELEASED_COLUMNS)) {
        const columns = list.split(" ");
        expect(
          current.get(table),
          `table ${table} was removed or renamed`,
        ).toBeDefined();
        for (const column of columns)
          expect(
            current.get(table),
            `${table}.${column} was removed or renamed`,
          ).toContain(column);
      }
      for (const [table, columns] of current) {
        const released = RELEASED_COLUMNS[table]?.split(" ");
        expect(
          released,
          `table ${table} is new: add its line to RELEASED_COLUMNS`,
        ).toBeDefined();
        if (!released) continue;
        for (const column of columns)
          if (!released.includes(column))
            expect(
              added.has(`${table}.${column}`),
              `${table}.${column} is new: add it to JOB_STORE_ADDED_COLUMNS so files that exist get it`,
            ).toBe(true);
      }
      for (const { table, column } of JOB_STORE_ADDED_COLUMNS)
        expect(
          current.get(table),
          `${table}.${column} is listed as added but no fresh store has it`,
        ).toContain(column);
    });
  });

  it("seeds a row in every table, keyed ones included", () => {
    withFile((file) => {
      openJobStore(file).close();
      const db = new DatabaseSync(file);
      const tables = new Set(
        (
          db
            .prepare(
              `SELECT name FROM sqlite_master WHERE type = 'table'
               AND name NOT LIKE 'sqlite%' AND sql NOT LIKE 'CREATE VIRTUAL%'
               AND name NOT IN (SELECT name || suffix FROM sqlite_master,
                 (SELECT '_data' AS suffix UNION SELECT '_idx' UNION SELECT '_content'
                  UNION SELECT '_docsize' UNION SELECT '_config')
                 WHERE sql LIKE 'CREATE VIRTUAL%')`,
            )
            .all() as { name: string }[]
        ).map(({ name }) => name),
      );
      expect(tables).toContain("resume_pdf_assets");
      seedRows(db, tables);
      const empty = [...tables].filter(
        (table) =>
          (
            db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as {
              n: number;
            }
          ).n === 0,
      );
      db.close();
      expect(empty).toEqual([]);
    });
  });

  it("gives every added NOT NULL column a default", () => {
    // SQLite adds a NOT NULL column without a default to an empty table but
    // refuses it on one with rows, which is every table in a real file.
    for (const { table, column, definition } of JOB_STORE_ADDED_COLUMNS)
      if (/\bNOT\s+NULL\b/iu.test(definition))
        expect(
          /\bDEFAULT\b/iu.test(definition),
          `${table}.${column} is NOT NULL without a DEFAULT; files with rows can't add it`,
        ).toBe(true);
  });

  it("opens a version-6 file with rows, keeping them and adding every listed column", () => {
    withFile((file) => {
      const store = openJobStore(file);
      store.saveFoundJobs({ searchId: null, jobs: [foundJob(1), foundJob(2)] });
      store.close();
      // Take the added columns back out, so the file is shaped like one a
      // version-6 build wrote: what the person's file looks like on update.
      const old = new DatabaseSync(file);
      // Every table that gains a column has a row, as a real file would.
      seedRows(old, new Set(JOB_STORE_ADDED_COLUMNS.map(({ table }) => table)));
      for (const { table, column } of JOB_STORE_ADDED_COLUMNS) {
        const users = old
          .prepare(
            "SELECT type, name FROM sqlite_master WHERE type IN ('index', 'trigger') AND (tbl_name = ? OR (type = 'trigger' AND sql LIKE ?)) AND sql LIKE ?",
          )
          .all(table, `%${table}%`, `%${column}%`) as {
          type: string;
          name: string;
        }[];
        for (const { type, name } of users)
          old.exec(`DROP ${type.toUpperCase()} "${name}"`);
        old.exec(`ALTER TABLE "${table}" DROP COLUMN "${column}"`);
      }
      old.exec("PRAGMA user_version = 6");
      old.close();

      // A definition SQLite can't add to a file with rows fails here.
      const reopened = openJobStore(file);
      expect(reopened.stageCounts().found).toBe(2);
      reopened.close();
      const check = new DatabaseSync(file);
      const columns = columnsOf(check);
      check.close();
      for (const { table, column } of JOB_STORE_ADDED_COLUMNS)
        expect(columns.get(table)).toContain(column);
    });
  });

  it("keeps existing Needs you IDs, drafts, search and counts when adding site steps", () => {
    withFile((file) => {
      const old = new DatabaseSync(file);
      // One transaction, so a slow disk syncs once and not per statement.
      old.exec("BEGIN");
      for (const ddl of JOB_STORE_SCHEMA)
        old.exec(
          ddl
            .replace("  page_url TEXT,\n", "")
            .replace("'mfa', 'other'", "'mfa'")
            .replace("('other',0),", ""),
        );
      old.exec("COMMIT");
      old.exec(`
        PRAGMA user_version = 6;
        INSERT INTO needs_you(id,kind,answer_key,country,site_origin,prompt,input,options_json,opened_at)
          VALUES (10,'question','notice','','','Notice period?','text','[]',1),
                 (20,'captcha','deleted','','https://example.test','Challenge','text','[]',1);
        INSERT INTO needs_you_drafts(task_id,answer,remember,revision) VALUES (10,'Two weeks',0,1);
        DELETE FROM needs_you WHERE id=20;
      `);
      old.close();

      const store = openJobStore(file);
      expect(
        store.sql("SELECT task_id,answer FROM needs_you_drafts").get(),
      ).toEqual({ task_id: 10, answer: "Two weeks" });
      expect(
        store
          .sql(
            "SELECT rowid FROM needs_you_text WHERE needs_you_text MATCH 'notice'",
          )
          .get(),
      ).toEqual({ rowid: 10 });
      const added = store
        .sql(
          `INSERT INTO needs_you
        (kind,answer_key,country,site_origin,prompt,input,options_json,opened_at,page_url)
        VALUES ('other','step','','https://example.test','Choose a plan','text','[]',1,'https://example.test/plans')`,
        )
        .run();
      expect(Number(added.lastInsertRowid)).toBe(21);
      expect(
        store
          .sql(
            "SELECT kind,n FROM needs_you_counts WHERE kind IN ('question','other') ORDER BY kind",
          )
          .all(),
      ).toEqual([
        { kind: "other", n: 1 },
        { kind: "question", n: 1 },
      ]);
      expect(store.sql("PRAGMA foreign_key_check").all()).toEqual([]);
      store.close();
    });
  });

  describe("a failed open", () => {
    afterEach(() => vi.restoreAllMocks());

    it("closes its handle when the file is locked", () => {
      withFile((file) => {
        openJobStore(file).close();
        // Called below with the instance it belongs to.
        // eslint-disable-next-line @typescript-eslint/unbound-method
        const exec = DatabaseSync.prototype.exec;
        vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
          this: DatabaseSync,
          sql: string,
        ) {
          if (sql === "BEGIN IMMEDIATE") throw new Error("database is locked");
          return exec.call(this, sql);
        });
        const close = vi.spyOn(DatabaseSync.prototype, "close");
        expect(() => openJobStore(file)).toThrow("database is locked");
        expect(close).toHaveBeenCalledOnce();
      });
    });

    it("opens without attempting to stop a cut-off search", () => {
      withFile((file) => {
        openJobStore(file).close();
        // Called below with the instance it belongs to.
        // eslint-disable-next-line @typescript-eslint/unbound-method
        const prepare = DatabaseSync.prototype.prepare;
        vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(
          function (this: DatabaseSync, sql: string) {
            if (sql.startsWith("UPDATE searches SET state = 'stopped'"))
              throw new Error("database is locked");
            return prepare.call(this, sql);
          },
        );
        const close = vi.spyOn(DatabaseSync.prototype, "close");
        const reopened = openJobStore(file);
        expect(close).not.toHaveBeenCalled();
        reopened.close();
      });
    });
  });

  it("opens an existing board schedule before the first review without losing either setting", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "nestor-schedules-"));
    const file = path.join(folder, "schedule.sqlite");
    try {
      const initial = openJobStore(file);
      try {
        createReplyScheduleStore(initial).setEnabled(true, 450);
        createReplyScheduleStore(initial, "board").setEnabled(true, 600);
        initial.db.exec(`
          UPDATE board_check_schedule SET summary='2 applications checked' WHERE id=1;
          ALTER TABLE board_check_schedule DROP COLUMN reviewed_through;
        `);
      } finally {
        initial.close();
      }
      const reopened = openJobStore(file);
      try {
        expect(createReplyScheduleStore(reopened).read()).toMatchObject({
          enabled: true,
          nextCheckAt: 450,
        });
        expect(
          createReplyScheduleStore(reopened, "board").read(),
        ).toMatchObject({
          enabled: true,
          nextCheckAt: 600,
          boardSummary: "2 applications checked",
          boardChanges: { count: 0, through: 0 },
        });
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("persists per-board check state across reopen and reconciles an interrupted board check", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "nestor-board-state-"));
    const file = path.join(folder, "boards.sqlite");
    try {
      const initial = openJobStore(file);
      try {
        const boards = createReplyScheduleStore(initial, "board");
        boards.setEnabled(true, 1_000);
        boards.recordBoardResult({
          host: "signed-in.example",
          boardUrl: "https://signed-in.example/jobs",
          historyUrl: "https://signed-in.example/applications",
          status: "available",
          summaryLine: "signed-in.example · 2 matched, 0 changes",
          checkedAt: 1_000,
          nextCheckAt: 22_600_000,
          matchedCount: 2,
          changesCount: 0,
        });
        boards.beginBoardCheck(
          "crashed.example",
          "https://crashed.example/jobs",
          1_500,
        );
      } finally {
        initial.close();
      }
      const reopened = openJobStore(file);
      try {
        const boards = createReplyScheduleStore(reopened, "board");
        expect(boards.getBoard("signed-in.example")).toMatchObject({
          historyUrl: "https://signed-in.example/applications",
          status: "available",
          nextCheckAt: 22_600_000,
          checkingStartedAt: null,
        });
        expect(boards.reconcileInterruptedBoards(2_000, 60_000)).toBe(1);
        expect(boards.getBoard("crashed.example")).toMatchObject({
          status: "failed",
          summaryLine: "crashed.example · check failed",
          lastCheckedAt: 2_000,
          nextCheckAt: 62_000,
          checkingStartedAt: null,
        });
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("adds a missing column to a file that exists and keeps its rows", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)");
    db.exec("INSERT INTO notes (body) VALUES ('kept')");
    const columns = [
      {
        table: "notes",
        column: "pinned",
        definition: "INTEGER NOT NULL DEFAULT 0",
      },
      { table: "not_created_yet", column: "x", definition: "TEXT" },
    ];
    addMissingColumns(db, columns);
    addMissingColumns(db, columns);
    expect(db.prepare("SELECT body, pinned FROM notes").all()).toEqual([
      { body: "kept", pinned: 0 },
    ]);
    db.close();
  });
});

it("migrates only exact legacy age notes to automatic ownership", () => {
  withFile((file) => {
    const original = openJobStore(file);
    const saved = original.saveFoundJobs({
      searchId: "old",
      jobs: [foundJob(1), foundJob(2), foundJob(3)],
    });
    original.setStage(saved.added, "hidden");
    original
      .sql("UPDATE jobs SET hide_owner=NULL,stage_note=? WHERE id=?")
      .run(
        "Posted more than 30 days ago; this search kept newer listings. You can show it again.",
        saved.added[0]!,
      );
    original
      .sql("UPDATE jobs SET hide_owner=NULL,stage_note=? WHERE id=?")
      .run(
        "Posted more than 30 days ago; I chose to hide this",
        saved.added[1]!,
      );
    original
      .sql("UPDATE jobs SET hide_owner=NULL,stage_note=? WHERE id=?")
      .run(
        "Closed: this vacancy is no longer accepting applications.",
        saved.added[2]!,
      );
    original.close();
    const reopened = openJobStore(file);
    try {
      expect(reopened.restoreAgeHidden(null)).toBe(1);
      expect(saved.added.map((id) => reopened.getJob(id)?.stage)).toEqual([
        "found",
        "hidden",
        "hidden",
      ]);
      expect(reopened.getJob(saved.added[0]!)?.stageNote).toBeNull();
    } finally {
      reopened.close();
    }
  });
});

it("reclassifies only legacy automated postedWithin-window hides to age_retention while preserving genuine user dismissals and region hides", () => {
  withFile((file) => {
    const original = openJobStore(file);
    const saved = original.saveFoundJobs({
      searchId: "legacy-search",
      jobs: [
        { ...foundJob(1), url: "https://jobs.example.test/open-1" },
        { ...foundJob(2), url: "https://jobs.example.test/open-2" },
        { ...foundJob(3), url: "https://jobs.example.test/region-excluded" },
        {
          ...foundJob(4),
          url: "https://jobs.example.test/user-dismissed-note",
        },
        { ...foundJob(5), url: "https://jobs.example.test/user-moved" },
        {
          ...foundJob(6),
          url: "https://jobs.example.test/closed-posted-within",
        },
        {
          ...foundJob(7),
          url: "https://jobs.example.test/within-window-onsite-excluded",
        },
        {
          ...foundJob(8),
          url: "https://jobs.example.test/app-posting-closed",
        },
      ],
    });
    const [
      legacyA,
      legacyB,
      regionExcluded,
      userNote,
      userMoved,
      closedRow,
      withinWindowExcluded,
      appPostingClosed,
    ] = saved.added;
    // Simulate legacy Batch #13 automated postedWithin hides saved with hide_owner='person'.
    original
      .sql(
        "UPDATE jobs SET stage='hidden', hide_owner='person', stage_note=? WHERE id=?",
      )
      .run(
        "Posted June 03, 2026 — clearly outside the 7-day postedWithin window (today 2026-12-08).",
        legacyA!,
      );
    original
      .sql(
        "UPDATE jobs SET stage='hidden', hide_owner='person', stage_note=? WHERE id=?",
      )
      .run(
        "Posted November 20, 2026 — outside the 7-day postedWithin window (today 2026-12-08).",
        legacyB!,
      );
    // Genuine region/eligibility exclusion saved with hide_owner='person'.
    original
      .sql(
        "UPDATE jobs SET stage='hidden', hide_owner='person', stage_note=? WHERE id=?",
      )
      .run(
        "Remote role limited to one country; candidate lacks authorization there.",
        regionExcluded!,
      );
    // Genuine user dismissal with manual age wording (no postedWithin cutoff).
    original
      .sql(
        "UPDATE jobs SET stage='hidden', hide_owner='person', stage_note=? WHERE id=?",
      )
      .run("Posted more than 30 days ago; I chose to hide this", userNote!);
    // Genuine user Hide via triage moveJobs.
    original.moveJobs({ selection: { ids: [userMoved!] }, to: "hidden" });
    // Closed listing whose text happens to mention postedWithin must never reopen.
    original
      .sql(
        "UPDATE jobs SET stage='hidden', hide_owner='person', stage_note=? WHERE id=?",
      )
      .run("Closed: outside the 7-day postedWithin window.", closedRow!);
    // Non-age exclusion that states the listing was WITHIN the postedWithin window must stay hidden.
    original
      .sql(
        "UPDATE jobs SET stage='hidden', hide_owner='person', stage_note=? WHERE id=?",
      )
      .run(
        "Within the postedWithin window; excluded because the role is on-site only.",
        withinWindowExcluded!,
      );
    // Old postedWithin note whose application recorded posting_closed=1 must never reopen.
    original
      .sql(
        "UPDATE jobs SET stage='hidden', hide_owner='person', stage_note=? WHERE id=?",
      )
      .run(
        "Posted June 03, 2026 — outside the 7-day postedWithin window.",
        appPostingClosed!,
      );
    original
      .sql(
        `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, posting_closed)
         VALUES (?, 'confirm_before_submit', 'stopped', 1, ?, ?, 1)`,
      )
      .run(appPostingClosed!, Date.now(), Date.now());
    original.close();

    const reopened = openJobStore(file);
    try {
      const ownerOf = (id: number) =>
        (
          reopened.sql("SELECT hide_owner FROM jobs WHERE id = ?").get(id) as {
            hide_owner: string | null;
          }
        ).hide_owner;
      expect(ownerOf(legacyA!)).toBe("age_retention");
      expect(ownerOf(legacyB!)).toBe("age_retention");
      expect(ownerOf(regionExcluded!)).toBe("person");
      expect(ownerOf(userNote!)).toBe("person");
      expect(ownerOf(userMoved!)).toBe("person");
      expect(ownerOf(closedRow!)).toBe("person");
      expect(ownerOf(withinWindowExcluded!)).toBe("person");
      expect(ownerOf(appPostingClosed!)).toBe("person");

      // Active live ATS feed resurfaces ONLY the reclassified legacy age-hidden rows.
      const { restoredIds } = reopened.restoreAgeHiddenUrls([
        "https://jobs.example.test/open-1",
        "https://jobs.example.test/open-2",
        "https://jobs.example.test/region-excluded",
        "https://jobs.example.test/user-dismissed-note",
        "https://jobs.example.test/user-moved",
        "https://jobs.example.test/closed-posted-within",
        "https://jobs.example.test/within-window-onsite-excluded",
        "https://jobs.example.test/app-posting-closed",
      ]);
      expect(restoredIds.sort((a, b) => a - b)).toEqual(
        [legacyA!, legacyB!].sort((a, b) => a - b),
      );
      expect(reopened.getJob(legacyA!)?.stage).toBe("found");
      expect(reopened.getJob(legacyB!)?.stage).toBe("found");
      expect(reopened.getJob(regionExcluded!)?.stage).toBe("hidden");
      expect(reopened.getJob(userNote!)?.stage).toBe("hidden");
      expect(reopened.getJob(userMoved!)?.stage).toBe("hidden");
      expect(reopened.getJob(closedRow!)?.stage).toBe("hidden");
      expect(reopened.getJob(withinWindowExcluded!)?.stage).toBe("hidden");
      expect(reopened.getJob(appPostingClosed!)?.stage).toBe("hidden");
    } finally {
      reopened.close();
    }
  });
});

describe("legacy state startup reconciliation", () => {
  it("repairs apply URLs on legacy open, skips redundant scans when stamped, and re-runs when the reconcile version changes", () => {
    withFile((file) => {
      const store = openJobStore(file);
      try {
        store.db.exec(`
          INSERT INTO jobs (id, stage, stage_at, title, company, location, found_at, seen_at, source_label, url, apply_url)
          VALUES (1, 'found', 1, 'Analyst', 'Spool', 'Remote', 1, 1, 'Board',
                  ' HTTPS://Board.Example.Test/Login/ ', ' https://board.example.test/LOGin?next=/jobs/1#apply ');
          INSERT INTO job_sightings (job_id, url, site, source_id, source_label, seen_at, apply_url)
          VALUES (1, 'a', 'board', 'board', 'Board', 1, 'auth.example.test/start?redirect_uri=/jobs/1'),
                 (1, 'b', 'board', 'board', 'Board', 1, 'https://board.example.test/jobs/1?next=/login/#/404');
          INSERT INTO job_keys (key, job_id) VALUES
            ('url:board.example.test/login', 1), ('alias:board.example.test/login', 1),
            ('url:board.example.test/404', 1), ('alias:auth.example.test/start?next=/jobs/1', 1),
            ('url:board.example.test/jobs/1', 1), ('alias:board.example.test/login-engineer', 1);
        `);
      } finally {
        store.close();
      }

      for (let pass = 0; pass < 3; pass++) {
        const reopened = openJobStore(file);
        try {
          expect(reopened.sql("SELECT apply_url FROM jobs").all()).toEqual([
            { apply_url: null },
          ]);
          expect(
            reopened
              .sql("SELECT apply_url FROM job_sightings ORDER BY url")
              .all(),
          ).toEqual([
            { apply_url: null },
            {
              apply_url: "https://board.example.test/jobs/1?next=/login/#/404",
            },
          ]);
          expect(
            reopened.sql("SELECT key FROM job_keys ORDER BY key").all(),
          ).toEqual([
            { key: "alias:board.example.test/login" },
            { key: "alias:board.example.test/login-engineer" },
            { key: "url:board.example.test/jobs/1" },
            { key: "url:board.example.test/login" },
          ]);
          // When a future migration bumps/clears the reconcile stamp, a later
          // write is reconciled again and then stays repaired.
          if (pass === 0)
            reopened.db.exec(`
              UPDATE jobs SET apply_url = 'http://board.example.test/jobs/1?not_found=1';
              INSERT INTO job_keys (key, job_id) VALUES ('alias:board.example.test/blog/1', 1);
              UPDATE job_store_maintenance_meta SET value = '0' WHERE key = 'reconcile_legacy_version';
            `);
        } finally {
          reopened.close();
        }
      }
    });
  });

  it("preserves SPA route keys and rebuilds ordinary anchors on startup", () => {
    withFile((file) => {
      const host = "board.example.test";
      const routes = [
        "/#/jobs/123?tab=Details",
        "/#/jobs/456?tab=Details",
        "/#!/roles/a/",
        "/#!/roles/b/",
      ];
      const store = openJobStore(file);
      const { added } = store.saveFoundJobs({
        searchId: null,
        jobs: routes.map((route, index) => ({
          ...foundJob(index + 1),
          url: `https://${host}${route}`,
          sourceJobId: null,
        })),
      });
      expect(added).toHaveLength(routes.length);
      const insertKey = store.sql(
        "INSERT INTO job_keys(key, job_id) VALUES (?, ?)",
      );
      routes.forEach((route, index) =>
        insertKey.run(`alias:${host}${route}`, added[index]!),
      );
      insertKey.run(`url:${host}/jobs/123#section`, added[0]!);
      store.close();

      const reopened = openJobStore(file);
      try {
        const keys = reopened
          .sql(
            "SELECT key, job_id FROM job_keys WHERE key LIKE 'url:%' OR key LIKE 'alias:%'",
          )
          .all();
        expect(keys).toHaveLength(routes.length * 2 + 1);
        expect(keys).toEqual(
          expect.arrayContaining([
            ...routes.flatMap((route, index) =>
              ["url", "alias"].map((prefix) => ({
                key: `${prefix}:${host}${route}`,
                job_id: added[index],
              })),
            ),
            { key: `url:${host}/jobs/123`, job_id: added[0] },
          ]),
        );
        expect(reopened.stageCounts().found).toBe(routes.length);
      } finally {
        reopened.close();
      }
    });
  });

  it("looks once more for receipt emails recorded as missing before checks said which dates they read", () => {
    withFile((file) => {
      const store = openJobStore(file);
      const { added } = store.saveFoundJobs({
        searchId: null,
        jobs: [foundJob(1), foundJob(2), foundJob(3)],
      });
      store.setStage(added, "applied");
      const sentAt = Date.parse("2026-03-02T09:00:00Z");
      const [missed, seen, replied] = added.map(
        (jobId) =>
          (
            store
              .sql(
                `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
                 VALUES (?, 'autonomous_submit', 'submitted', 1, 100, 200, ?) RETURNING id`,
              )
              .get(jobId, sentAt) as { id: number }
          ).id,
      );
      store
        .sql(
          `INSERT INTO tracker (job_id, status, status_at, applied_at)
           SELECT job_id, 'applied', submitted_at, submitted_at FROM applications WHERE true
           ON CONFLICT (job_id) DO UPDATE SET status = 'applied', applied_at = excluded.applied_at`,
        )
        .run();
      const record = store.sql(
        "INSERT INTO application_mailbox_receipts (application_id, attempt, result, checked_at) VALUES (?, 1, ?, 300)",
      );
      record.run(missed!, "no_receipt_observed");
      record.run(seen!, "receipt_observed");
      // An employer's reply shows the application arrived.
      store
        .sql(
          "INSERT INTO tracker_events (job_id, kind, at, title, source) VALUES (?, 'reply', ?, 'Application rejected', 'mailbox')",
        )
        .run(added[2]!, sentAt + 3_600_000);
      store
        .sql(
          "DELETE FROM job_store_maintenance_meta WHERE key = 'mailbox_receipt_dates_read'",
        )
        .run();
      store.close();

      const state = (opened: ReturnType<typeof openJobStore>) =>
        added.map(
          (jobId) =>
            createTrackerStore(opened)
              .eligibleApplicationsForReplyCheck([jobId])
              .map((app) => app.mailboxReceipt)[0],
        );
      const upgraded = openJobStore(file);
      expect(state(upgraded)).toEqual([
        "awaiting",
        "receipt_observed",
        "receipt_observed",
      ]);
      expect(
        createApplicationStore(upgraded).getMailboxReceipt(replied!),
      ).toMatchObject({
        result: "receipt_observed",
        receivedAt: new Date(sentAt + 3_600_000).toISOString(),
      });
      // Mail from before the send is about something else. One dated by day
      // only is stored at midday, and shows no time it does not have.
      const mail = (at: string, precision: string | null) => {
        upgraded
          .sql("DELETE FROM tracker_events WHERE job_id = ? AND kind = 'reply'")
          .run(added[2]!);
        upgraded
          .sql(
            "INSERT INTO tracker_events (job_id, kind, at, at_precision, title, source, reply_source) VALUES (?, 'reply', ?, ?, 'Application rejected', 'mailbox', 'mailbox')",
          )
          .run(added[2]!, Date.parse(at), precision);
        return [
          state(upgraded)[2],
          createApplicationStore(upgraded).getMailboxReceipt(replied!)
            ?.receivedAt,
        ];
      };
      expect(mail("2026-03-01T10:00:00Z", null)).toEqual([
        "awaiting",
        undefined,
      ]);
      expect(mail("2026-03-01T12:00:00Z", "day")).toEqual([
        "awaiting",
        undefined,
      ]);
      expect(mail("2026-03-02T12:00:00Z", "day")).toEqual([
        "receipt_observed",
        null,
      ]);
      expect(mail("2026-03-05T08:00:00Z", "unknown")).toEqual([
        "receipt_observed",
        null,
      ]);
      // A miss recorded since then stands on later opens.
      upgraded
        .sql(
          "INSERT INTO application_mailbox_receipts (application_id, attempt, result, checked_at) VALUES (?, 1, 'no_receipt_observed', 400)",
        )
        .run(missed!);
      upgraded.close();
      const later = openJobStore(file);
      expect(state(later)[0]).toBe("no_receipt_observed");
      later.close();
    });
  });

  it("reconciles legacy declined 'ready' applications to 'stopped' without touching valid ready or submitted rows", () => {
    withFile((file) => {
      const store = openJobStore(file);
      const { added } = store.saveFoundJobs({
        searchId: null,
        jobs: [
          foundJob(1),
          foundJob(2),
          foundJob(3),
          foundJob(4),
          foundJob(5),
          foundJob(6),
        ],
      });
      store.setStage(added.slice(0, 5), "shortlisted");
      store.setStage([added[5]!], "applied");

      const insertApp = store.sql(
        `INSERT INTO applications
           (job_id, mode, state, attempt, queued_at, updated_at, submitted_at, error)
         VALUES (?, ?, ?, 1, 100, 200, ?, ?) RETURNING id`,
      );
      // 1. Legacy declined blank app with no application_details row
      const blankNoDetails = (
        insertApp.get(
          added[0]!,
          "autonomous_submit",
          "ready",
          null,
          "The model finished without sending: Employer requires Canadian residence.",
        ) as { id: number }
      ).id;
      // 2. Legacy declined app with empty review_json
      const blankEmptyReview = (
        insertApp.get(
          added[1]!,
          "autonomous_submit",
          "ready",
          null,
          "The model finished without sending: Did not complete form.",
        ) as { id: number }
      ).id;
      store
        .sql(
          `INSERT INTO application_details
             (application_id, attempt, resume_artifact_json, review_json, profile_digest)
           VALUES (?, 1, '{}', ?, 'digest')`,
        )
        .run(
          blankEmptyReview,
          JSON.stringify({
            siteLabel: "Example",
            pageUrl: "https://board.example.test/jobs/2",
            answers: [],
            attachments: [],
            letter: null,
            intermediateSaved: false,
            waitingOnYou: [],
            preparedAt: "2026-11-01T00:00:00.000Z",
          }),
        );
      // 3. Explicit "Did not apply:" decline even after partial fills
      const explicitDecline = (
        insertApp.get(
          added[2]!,
          "confirm_before_submit",
          "ready",
          null,
          "Did not apply: employer page explicitly requires Canadian residence.",
        ) as { id: number }
      ).id;
      store
        .sql(
          `INSERT INTO application_details
             (application_id, attempt, resume_artifact_json, review_json, profile_digest)
           VALUES (?, 1, '{}', ?, 'digest')`,
        )
        .run(
          explicitDecline,
          JSON.stringify({
            siteLabel: "Example",
            pageUrl: "https://board.example.test/jobs/3",
            answers: [{ label: "Name", value: "Test" }],
            attachments: [],
            letter: null,
            intermediateSaved: false,
            waitingOnYou: [],
            preparedAt: "2026-11-01T00:00:00.000Z",
          }),
        );
      // 4. Valid filled form with "The model finished without sending:" note (must stay ready)
      const validFilledWithNote = (
        insertApp.get(
          added[3]!,
          "autonomous_submit",
          "ready",
          null,
          "The model finished without sending: Filled form",
        ) as { id: number }
      ).id;
      store
        .sql(
          `INSERT INTO application_details
             (application_id, attempt, resume_artifact_json, review_json, profile_digest)
           VALUES (?, 1, '{}', ?, 'digest')`,
        )
        .run(
          validFilledWithNote,
          JSON.stringify({
            siteLabel: "Example",
            pageUrl: "https://board.example.test/jobs/4",
            answers: [{ label: "Full Name", value: "Ada Lovelace" }],
            attachments: [],
            letter: null,
            intermediateSaved: false,
            waitingOnYou: [],
            preparedAt: "2026-11-01T00:00:00.000Z",
          }),
        );
      // 5. Normal confirm_before_submit ready form with no error (must stay ready)
      const validReady = (
        insertApp.get(
          added[4]!,
          "confirm_before_submit",
          "ready",
          null,
          null,
        ) as { id: number }
      ).id;
      // 6. Submitted application (must stay submitted)
      const submitted = (
        insertApp.get(
          added[5]!,
          "autonomous_submit",
          "submitted",
          500,
          null,
        ) as { id: number }
      ).id;
      store.close();

      const reopened = openJobStore(file);
      const stateOf = (id: number) =>
        reopened
          .sql("SELECT state, updated_at FROM applications WHERE id = ?")
          .get(id) as { state: string; updated_at: number };

      expect(stateOf(blankNoDetails).state).toBe("stopped");
      expect(stateOf(blankEmptyReview).state).toBe("stopped");
      expect(stateOf(explicitDecline).state).toBe("stopped");
      expect(stateOf(validFilledWithNote)).toEqual({
        state: "ready",
        updated_at: 200,
      });
      expect(stateOf(validReady)).toEqual({ state: "ready", updated_at: 200 });
      expect(stateOf(submitted)).toEqual({
        state: "submitted",
        updated_at: 200,
      });
      const firstUpdatedAt = stateOf(blankNoDetails).updated_at;
      reopened.close();

      // Re-opening again is a no-op (idempotent).
      const thirdOpen = openJobStore(file);
      try {
        expect(
          (
            thirdOpen
              .sql("SELECT updated_at FROM applications WHERE id = ?")
              .get(blankNoDetails) as { updated_at: number }
          ).updated_at,
        ).toBe(firstUpdatedAt);
      } finally {
        thirdOpen.close();
      }
    });
  });

  it("retires legacy closed-posting shortlisted/resume jobs to hidden closed_listing without touching normal shortlisted jobs", () => {
    withFile((file) => {
      const store = openJobStore(file);
      const { added } = store.saveFoundJobs({
        searchId: null,
        jobs: [foundJob(1), foundJob(2), foundJob(3), foundJob(4)],
      });
      store.setStage([added[0]!, added[2]!], "shortlisted");
      store.setStage([added[1]!], "resume");
      store.setStage([added[3]!], "applied");

      const insertApp = store.sql(
        `INSERT INTO applications
           (job_id, mode, state, attempt, queued_at, updated_at, submitted_at, posting_closed)
         VALUES (?, 'confirm_before_submit', ?, 1, 100, 200, ?, ?)`,
      );
      // Closed posting still in shortlisted
      insertApp.run(added[0]!, "stopped", null, 1);
      // Closed posting still in resume
      insertApp.run(added[1]!, "stopped", null, 1);
      // Active shortlisted job with open application (must stay shortlisted)
      insertApp.run(added[2]!, "ready", null, 0);
      // Submitted job even if posting_closed flag were set (must stay applied)
      insertApp.run(added[3]!, "submitted", 500, 1);
      store.close();

      const reopened = openJobStore(file);
      const rowOf = (id: number) =>
        reopened
          .sql(
            "SELECT stage, hide_owner, stage_note, stage_at FROM jobs WHERE id = ?",
          )
          .get(id) as {
          stage: string;
          hide_owner: string | null;
          stage_note: string | null;
          stage_at: number;
        };

      expect(rowOf(added[0]!)).toMatchObject({
        stage: "hidden",
        hide_owner: "closed_listing",
        stage_note: "Closed: this vacancy is no longer accepting applications.",
      });
      expect(rowOf(added[1]!)).toMatchObject({
        stage: "hidden",
        hide_owner: "closed_listing",
        stage_note: "Closed: this vacancy is no longer accepting applications.",
      });
      expect(rowOf(added[2]!)).toMatchObject({
        stage: "shortlisted",
        hide_owner: null,
      });
      expect(rowOf(added[3]!)).toMatchObject({
        stage: "applied",
        hide_owner: null,
      });
      expect(reopened.stageCounts()).toEqual({
        found: 0,
        hidden: 2,
        shortlisted: 1,
        shortlistedToReview: 0,
        resume: 0,
        applied: 1,
      });
      const retiredStageAt = rowOf(added[0]!).stage_at;
      reopened.close();

      // Re-opening again is idempotent.
      const thirdOpen = openJobStore(file);
      try {
        expect(
          (
            thirdOpen
              .sql("SELECT stage_at FROM jobs WHERE id = ?")
              .get(added[0]!) as { stage_at: number }
          ).stage_at,
        ).toBe(retiredStageAt);
      } finally {
        thirdOpen.close();
      }
    });
  });

  it("reconciles stale/non-auth source-access sign_in tasks and site health while keeping genuine sign_in tasks open", () => {
    withFile((file) => {
      const store = openJobStore(file);
      const insertSite = store.sql(
        `INSERT INTO job_sites (label, url, health, sign_in_state)
         VALUES (?, ?, ?, ?) RETURNING id`,
      );
      const healthySite = (
        insertSite.get(
          "HealthyBoard",
          "https://healthy.example.test/jobs",
          "healthy",
          "not_required",
        ) as { id: number }
      ).id;
      const signedInSite = (
        insertSite.get(
          "SignedInBoard",
          "https://signedin.example.test/jobs",
          "unknown",
          "signed_in",
        ) as { id: number }
      ).id;
      const cloudflareSite = (
        insertSite.get(
          "CloudflareBoard",
          "https://cf.example.test/jobs",
          "needs_sign_in",
          "required",
        ) as { id: number }
      ).id;
      const truncatedSite = (
        insertSite.get(
          "TruncatedBoard",
          "https://trunc.example.test/jobs",
          "needs_sign_in",
          "required",
        ) as { id: number }
      ).id;
      const genuineSignInSite = (
        insertSite.get(
          "RealAuthBoard",
          "https://auth.example.test/jobs",
          "needs_sign_in",
          "required",
        ) as { id: number }
      ).id;

      const insertTask = store.sql(
        `INSERT INTO needs_you
           (kind, answer_key, country, site_origin, prompt, input, options_json, opened_at)
         VALUES ('sign_in', ?, '', ?, ?, 'text', '[]', 100) RETURNING id`,
      );
      const linkSource = store.sql(
        "INSERT INTO source_needs_you (source_id, task_id, requested_url) VALUES (?, ?, ?)",
      );

      const healthyTask = (
        insertTask.get(
          `source-access:${healthySite}`,
          "https://healthy.example.test",
          "HealthyBoard: Please sign in.",
        ) as { id: number }
      ).id;
      linkSource.run(
        healthySite,
        healthyTask,
        "https://healthy.example.test/jobs",
      );

      const signedInTask = (
        insertTask.get(
          `source-access:${signedInSite}`,
          "https://signedin.example.test",
          "SignedInBoard: Please sign in.",
        ) as { id: number }
      ).id;
      linkSource.run(
        signedInSite,
        signedInTask,
        "https://signedin.example.test/jobs",
      );

      const cloudflareTask = (
        insertTask.get(
          `source-access:${cloudflareSite}`,
          "https://cf.example.test",
          "CloudflareBoard: Blocked by Cloudflare challenge.",
        ) as { id: number }
      ).id;
      linkSource.run(
        cloudflareSite,
        cloudflareTask,
        "https://cf.example.test/jobs",
      );

      const truncatedTask = (
        insertTask.get(
          `source-access:${truncatedSite}`,
          "https://trunc.example.test",
          "TruncatedBoard: Stopped early after reading 15 listings from this site.",
        ) as { id: number }
      ).id;
      linkSource.run(
        truncatedSite,
        truncatedTask,
        "https://trunc.example.test/jobs",
      );

      const genuineTask = (
        insertTask.get(
          `source-access:${genuineSignInSite}`,
          "https://auth.example.test",
          "RealAuthBoard: Sign in to view more listings.",
        ) as { id: number }
      ).id;
      linkSource.run(
        genuineSignInSite,
        genuineTask,
        "https://auth.example.test/jobs",
      );

      // Non-source application sign_in task must stay untouched too.
      const appSignInTask = (
        insertTask.get(
          "site-access:greenhouse",
          "https://boards.greenhouse.io",
          "Sign in to continue your application.",
        ) as { id: number }
      ).id;

      // A genuine per-source captcha verification card on a blocked site must survive reopen,
      // while one on an already-healthy site resolves.
      const blockedCaptchaSite = (
        insertSite.get(
          "BlockedCaptchaBoard",
          "https://captcha-blocked.example.test/jobs",
          "blocked",
          "unknown",
        ) as { id: number }
      ).id;
      const healthyCaptchaSite = (
        insertSite.get(
          "HealthyCaptchaBoard",
          "https://captcha-healthy.example.test/jobs",
          "healthy",
          "not_required",
        ) as { id: number }
      ).id;
      const insertCaptchaTask = store.sql(
        `INSERT INTO needs_you
           (kind, answer_key, country, site_origin, prompt, input, options_json, opened_at)
         VALUES ('captcha', ?, '', ?, ?, 'text', '[]', 100) RETURNING id`,
      );
      const blockedCaptchaTask = (
        insertCaptchaTask.get(
          `source-access:${blockedCaptchaSite}`,
          "https://captcha-blocked.example.test",
          "BlockedCaptchaBoard: Cloudflare check still needs you on the open page.",
        ) as { id: number }
      ).id;
      linkSource.run(
        blockedCaptchaSite,
        blockedCaptchaTask,
        "https://captcha-blocked.example.test/jobs",
      );
      const healthyCaptchaTask = (
        insertCaptchaTask.get(
          `source-access:${healthyCaptchaSite}`,
          "https://captcha-healthy.example.test",
          "HealthyCaptchaBoard: Cloudflare check still needs you on the open page.",
        ) as { id: number }
      ).id;
      linkSource.run(
        healthyCaptchaSite,
        healthyCaptchaTask,
        "https://captcha-healthy.example.test/jobs",
      );
      store.close();

      const reopened = openJobStore(file);
      const taskResolvedAt = (id: number) =>
        (
          reopened
            .sql("SELECT resolved_at FROM needs_you WHERE id = ?")
            .get(id) as { resolved_at: number | null }
        ).resolved_at;
      const siteState = (id: number) =>
        reopened
          .sql("SELECT health, sign_in_state FROM job_sites WHERE id = ?")
          .get(id) as { health: string; sign_in_state: string };

      expect(taskResolvedAt(healthyTask)).not.toBeNull();
      expect(taskResolvedAt(signedInTask)).not.toBeNull();
      expect(taskResolvedAt(cloudflareTask)).not.toBeNull();
      expect(taskResolvedAt(truncatedTask)).not.toBeNull();
      expect(taskResolvedAt(genuineTask)).toBeNull();
      expect(taskResolvedAt(appSignInTask)).toBeNull();
      expect(taskResolvedAt(blockedCaptchaTask)).toBeNull();
      expect(taskResolvedAt(healthyCaptchaTask)).not.toBeNull();

      expect(siteState(healthySite)).toEqual({
        health: "healthy",
        sign_in_state: "not_required",
      });
      expect(siteState(signedInSite)).toEqual({
        health: "unknown",
        sign_in_state: "signed_in",
      });
      expect(siteState(cloudflareSite)).toEqual({
        health: "blocked",
        sign_in_state: "unknown",
      });
      expect(siteState(truncatedSite)).toEqual({
        health: "healthy",
        sign_in_state: "unknown",
      });
      expect(siteState(genuineSignInSite)).toEqual({
        health: "needs_sign_in",
        sign_in_state: "required",
      });
      expect(siteState(blockedCaptchaSite)).toEqual({
        health: "blocked",
        sign_in_state: "unknown",
      });
      expect(
        (
          reopened
            .sql("SELECT n FROM needs_you_counts WHERE kind = 'sign_in'")
            .get() as { n: number }
        ).n,
      ).toBe(2);
      expect(
        (
          reopened
            .sql("SELECT n FROM needs_you_counts WHERE kind = 'captcha'")
            .get() as { n: number }
        ).n,
      ).toBe(1);
      const cfResolvedAt = taskResolvedAt(cloudflareTask);
      reopened.close();

      // Re-opening again is idempotent.
      const thirdOpen = openJobStore(file);
      try {
        expect(
          (
            thirdOpen
              .sql("SELECT resolved_at FROM needs_you WHERE id = ?")
              .get(cloudflareTask) as { resolved_at: number | null }
          ).resolved_at,
        ).toBe(cfResolvedAt);
      } finally {
        thirdOpen.close();
      }
    });
  });

  it("reconciles legacy tracker rows (including old CHECK without not_sent, withdrawn/applying never-sent, failed apps), closed-note shortlisted jobs, and duplicate application_needs_you links", () => {
    withFile((file) => {
      const store = openJobStore(file);
      const { added } = store.saveFoundJobs({
        searchId: null,
        jobs: [foundJob(1), foundJob(2), foundJob(3), foundJob(4), foundJob(5)],
      });
      store.setStage(added, "shortlisted");

      const insertApp = store.sql(
        `INSERT INTO applications
           (job_id, mode, state, attempt, queued_at, updated_at, submitted_at, posting_closed)
         VALUES (?, 'autonomous_submit', ?, 1, 100, 250, ?, ?) RETURNING id`,
      );
      // 1. Stopped application whose legacy tracker row was wrongly set to 'withdrawn' with applied_at IS NULL
      insertApp.get(added[0]!, "stopped", null, 0);
      // 2. Closed-posting application whose legacy tracker row was still 'applying'
      insertApp.get(added[1]!, "stopped", null, 1);
      // 3. Active queued application on attempt 2 (must remain tracker.status='applying')
      const activeAppId = (
        insertApp.get(added[2]!, "queued", null, 0) as { id: number }
      ).id;
      store
        .sql("UPDATE applications SET attempt = 2 WHERE id = ?")
        .run(activeAppId);
      // 4. Shortlisted job with closed stage_note and no application row (legacy closed listing like job 1289)
      store
        .sql(
          "UPDATE jobs SET stage_note = 'Closed: position filled.' WHERE id = ?",
        )
        .run(added[3]!);
      // 5. Failed unsent application left in 'applying'
      insertApp.get(added[4]!, "failed", null, 0);

      // Simulate a pre-W189 database: rebuild tracker table WITHOUT 'not_sent' in its CHECK constraint
      // and seed legacy 'withdrawn' / 'applying' statuses.
      store.db.exec(`
        PRAGMA foreign_keys = OFF;
        DROP TABLE tracker;
        CREATE TABLE tracker (
          job_id INTEGER PRIMARY KEY REFERENCES jobs (id) ON DELETE CASCADE,
          status TEXT NOT NULL CHECK (status IN (
            'applying', 'applied', 'replied', 'assessment', 'interview', 'offer',
            'rejected', 'withdrawn', 'no_reply'
          )),
          status_at INTEGER NOT NULL,
          status_change_id TEXT,
          applied_at INTEGER,
          next_at INTEGER,
          next_title TEXT
        );
        DELETE FROM tracker_counts WHERE status = 'not_sent';
        INSERT INTO tracker (job_id, status, status_at, applied_at) VALUES
          (${added[0]!}, 'withdrawn', 250, NULL),
          (${added[1]!}, 'applying', 100, NULL),
          (${added[2]!}, 'applying', 100, NULL),
          (${added[4]!}, 'applying', 100, NULL);
        PRAGMA foreign_keys = ON;
      `);

      // Seed a legacy duplicate (application_id, task_id) pair by dropping the trigger temporarily.
      const taskId = (
        store
          .sql(
            `INSERT INTO needs_you
               (kind, answer_key, country, site_origin, prompt, input, options_json, opened_at)
             VALUES ('question', 'notice', '', 'https://board.example.test', 'Notice period?', 'text', '[]', 100)
             RETURNING id`,
          )
          .get() as { id: number }
      ).id;
      store.sql("DROP TRIGGER application_needs_you_dedupe_insert").run();
      store
        .sql(
          `INSERT INTO application_needs_you (application_id, attempt, field_key, task_id)
           VALUES (?, 1, 'old_field', ?), (?, 2, 'new_field', ?)`,
        )
        .run(activeAppId, taskId, activeAppId, taskId);
      store.close();

      const reopened = openJobStore(file);
      try {
        expect(
          reopened
            .sql("SELECT status FROM tracker WHERE job_id = ?")
            .get(added[0]!),
        ).toEqual({ status: "not_sent" });
        expect(
          reopened
            .sql("SELECT status FROM tracker WHERE job_id = ?")
            .get(added[1]!),
        ).toEqual({ status: "not_sent" });
        expect(
          reopened
            .sql("SELECT status FROM tracker WHERE job_id = ?")
            .get(added[2]!),
        ).toEqual({ status: "applying" });
        expect(
          reopened
            .sql("SELECT status FROM tracker WHERE job_id = ?")
            .get(added[4]!),
        ).toEqual({ status: "not_sent" });
        expect(
          reopened
            .sql(
              "SELECT status, n FROM tracker_counts WHERE status IN ('applying', 'not_sent', 'withdrawn') ORDER BY status",
            )
            .all(),
        ).toEqual([
          { status: "applying", n: 1 },
          { status: "not_sent", n: 3 },
          { status: "withdrawn", n: 0 },
        ]);

        // Closed-note shortlisted job retired into hidden/closed_listing, preserving its Closed: note.
        expect(
          reopened
            .sql("SELECT stage, hide_owner, stage_note FROM jobs WHERE id = ?")
            .get(added[3]!),
        ).toEqual({
          stage: "hidden",
          hide_owner: "closed_listing",
          stage_note: "Closed: position filled.",
        });

        // Duplicate (application_id, task_id) collapsed to the newest attempt while keeping the task open.
        expect(
          reopened
            .sql(
              "SELECT attempt, field_key, task_id FROM application_needs_you WHERE application_id = ?",
            )
            .all(activeAppId),
        ).toEqual([{ attempt: 2, field_key: "new_field", task_id: taskId }]);
        expect(
          reopened
            .sql("SELECT resolved_at FROM needs_you WHERE id = ?")
            .get(taskId),
        ).toEqual({ resolved_at: null });

        // Future inserts with the same (application_id, task_id) stay deduplicated and keep the task open.
        reopened
          .sql("UPDATE applications SET attempt = 3 WHERE id = ?")
          .run(activeAppId);
        reopened
          .sql(
            `INSERT INTO application_needs_you (application_id, attempt, field_key, task_id)
             VALUES (?, 3, 'redrawn_field', ?)`,
          )
          .run(activeAppId, taskId);
        expect(
          reopened
            .sql(
              "SELECT attempt, field_key, task_id FROM application_needs_you WHERE application_id = ?",
            )
            .all(activeAppId),
        ).toEqual([
          { attempt: 3, field_key: "redrawn_field", task_id: taskId },
        ]);
        expect(
          reopened
            .sql("SELECT resolved_at FROM needs_you WHERE id = ?")
            .get(taskId),
        ).toEqual({ resolved_at: null });
      } finally {
        reopened.close();
      }
    });
  });

  it("retires pre-PR-#578 duplicate jobs matching an existing application posting and backfills blank failed application errors idempotently", () => {
    withFile((file) => {
      const store = openJobStore(file);
      const now = Date.now();

      const insertJob = (input: {
        stage: string;
        title: string;
        company: string;
        url: string;
        applyUrl?: string | null;
      }) =>
        (
          store
            .sql(
              `INSERT INTO jobs (stage, stage_at, title, company, location, found_at, seen_at, source_label, url, apply_url)
               VALUES (?, ?, ?, ?, 'Remote', ?, ?, 'Board', ?, ?)
               RETURNING id`,
            )
            .get(
              input.stage,
              now,
              input.title,
              input.company,
              now,
              now,
              input.url,
              input.applyUrl ?? null,
            ) as { id: number }
        ).id;

      // 1. Existing submitted Ashby posting + legacy duplicate in `found` via apply_url with /application & query/fragment
      const appliedAshbyId = insertJob({
        stage: "applied",
        title: "Staff Software Engineer",
        company: "ElevenLabs",
        url: "https://jobs.ashbyhq.com/ElevenLabs/35813150-abcd-1234",
      });
      const dupFoundId = insertJob({
        stage: "found",
        title: "Staff Software Engineer",
        company: "ElevenLabs",
        url: "https://remotive.example.test/remote-jobs/dev/elevenlabs-1",
        applyUrl:
          "https://jobs.ashbyhq.com/elevenlabs/35813150-abcd-1234/application?utm_source=remotive#apply",
      });

      // 2. Existing needs_you posting with /application + legacy duplicate in `resume` without /application
      const needsYouId = insertJob({
        stage: "resume",
        title: "Backend Engineer",
        company: "Checkly",
        url: "https://jobs.ashbyhq.com/checkly/e6924f60-9999/application",
      });
      const dupResumeId = insertJob({
        stage: "resume",
        title: "Backend Engineer",
        company: "Checkly",
        url: "https://jobs.ashbyhq.com/checkly/e6924f60-9999?ref=board",
      });

      // 3. Distinct roles sharing a careers page with different gh_jid query params (must NOT be retired!)
      const ghAppliedId = insertJob({
        stage: "applied",
        title: "Platform Engineer",
        company: "Northwind",
        url: "https://northwind.example.test/careers?gh_jid=111",
        applyUrl: "https://northwind.example.test/careers",
      });
      const ghDistinctFoundId = insertJob({
        stage: "found",
        title: "Frontend Engineer",
        company: "Northwind",
        url: "https://northwind.example.test/careers?gh_jid=222",
        applyUrl: "https://northwind.example.test/careers",
      });

      // 4. Legacy failed applications with NULL, whitespace, and valid errors
      const failedNullJobId = insertJob({
        stage: "resume",
        title: "Infra Engineer",
        company: "Contoso",
        url: "https://contoso.example.test/jobs/infra-1",
      });
      const failedBlankJobId = insertJob({
        stage: "resume",
        title: "Data Engineer",
        company: "Contoso",
        url: "https://contoso.example.test/jobs/data-2",
      });
      const failedRealJobId = insertJob({
        stage: "resume",
        title: "ML Engineer",
        company: "Contoso",
        url: "https://contoso.example.test/jobs/ml-3",
      });

      const insertApp = (
        jobId: number,
        state: string,
        error: string | null,
        submittedAt: number | null = null,
      ) =>
        (
          store
            .sql(
              `INSERT INTO applications (job_id, state, mode, attempt, queued_at, updated_at, submitted_at, error)
               VALUES (?, ?, 'autonomous_submit', 1, ?, ?, ?, ?)
               RETURNING id`,
            )
            .get(jobId, state, now, now, submittedAt, error) as { id: number }
        ).id;

      insertApp(appliedAshbyId, "submitted", null, now);
      insertApp(needsYouId, "needs_you", null);
      insertApp(ghAppliedId, "submitted", null, now);
      const ashbyDuplicate = (
        suffix: string,
        applyUrl = "https://jobs.ashbyhq.com/elevenlabs/35813150-abcd-1234/application?ref=board",
      ) =>
        insertJob({
          stage: "resume",
          title: "Staff Software Engineer",
          company: "ElevenLabs",
          url: `https://otherboard.example.test/jobs/${suffix}`,
          applyUrl,
        });
      const stoppedDuplicateId = ashbyDuplicate("stopped");
      const stoppedAppId = insertApp(
        stoppedDuplicateId,
        "stopped",
        "Stopped by the person.",
      );
      store
        .sql(
          "INSERT INTO resumes (job_id, level, state, updated_at) VALUES (?, 'tailored', 'ready', ?)",
        )
        .run(stoppedDuplicateId, now);
      const failedDuplicateId = ashbyDuplicate("failed");
      insertApp(failedDuplicateId, "failed", "Employer form rejected upload.");
      const pendingDuplicates = ["queued", "submitting", "uncertain"].map(
        (state) => {
          const jobId = ashbyDuplicate(state);
          insertApp(jobId, state, null);
          return jobId;
        },
      );
      const differentPostingId = ashbyDuplicate(
        "case-sensitive",
        "https://jobs.ashbyhq.com/elevenlabs/35813150-ABCD-1234",
      );
      insertApp(differentPostingId, "stopped", "Stopped by the person.");
      const failedNullAppId = insertApp(failedNullJobId, "failed", null);
      const failedBlankAppId = insertApp(failedBlankJobId, "failed", "   ");
      const failedRealAppId = insertApp(
        failedRealJobId,
        "failed",
        "Employer form rejected upload.",
      );
      store.close();

      // First reopen reconciles legacy rows; second reopen verifies idempotency.
      for (const pass of [1, 2]) {
        const reopened = openJobStore(file);
        try {
          for (const dupId of [
            dupFoundId,
            dupResumeId,
            stoppedDuplicateId,
            failedDuplicateId,
          ]) {
            expect(
              reopened
                .sql(
                  "SELECT stage, hide_owner, stage_note FROM jobs WHERE id = ?",
                )
                .get(dupId),
            ).toEqual({
              stage: "hidden",
              hide_owner: "closed_listing",
              stage_note:
                dupId === dupResumeId
                  ? "Duplicate of an existing application posting."
                  : "Duplicate of an existing applied posting.",
            });
          }
          expect(
            reopened
              .sql("SELECT job_id, state, error FROM applications WHERE id = ?")
              .get(stoppedAppId),
          ).toEqual({
            job_id: stoppedDuplicateId,
            state: "stopped",
            error: "Stopped by the person.",
          });
          expect(
            reopened
              .sql("SELECT status FROM tracker WHERE job_id = ?")
              .get(stoppedDuplicateId),
          ).toEqual({ status: "not_sent" });
          expect(
            reopened
              .sql("SELECT level, state FROM resumes WHERE job_id = ?")
              .get(stoppedDuplicateId),
          ).toEqual({ level: "tailored", state: "ready" });
          for (const id of [...pendingDuplicates, differentPostingId]) {
            expect(
              reopened.sql("SELECT stage FROM jobs WHERE id = ?").get(id),
            ).toEqual({ stage: "resume" });
          }

          // Existing applied/needs_you jobs and distinct query-id job stay intact.
          expect(
            reopened
              .sql("SELECT stage FROM jobs WHERE id = ?")
              .get(appliedAshbyId),
          ).toEqual({ stage: "applied" });
          expect(
            reopened.sql("SELECT stage FROM jobs WHERE id = ?").get(needsYouId),
          ).toEqual({ stage: "resume" });
          expect(
            reopened
              .sql("SELECT stage, stage_note FROM jobs WHERE id = ?")
              .get(ghDistinctFoundId),
          ).toEqual({ stage: "found", stage_note: null });

          // job_stage_counts matches actual counts per stage.
          const actualCounts = reopened
            .sql(
              "SELECT stage, COUNT(*) AS n FROM jobs GROUP BY stage ORDER BY stage",
            )
            .all() as { stage: string; n: number }[];
          const storedCounts = reopened
            .sql(
              "SELECT stage, n FROM job_stage_counts WHERE n > 0 ORDER BY stage",
            )
            .all() as { stage: string; n: number }[];
          expect(storedCounts).toEqual(actualCounts);

          // Failed applications with NULL or blank error are backfilled; real error preserved.
          expect(
            reopened
              .sql("SELECT error FROM applications WHERE id = ?")
              .get(failedNullAppId),
          ).toEqual({
            error:
              "Application stopped with an unrecorded error before completion.",
          });
          expect(
            reopened
              .sql("SELECT error FROM applications WHERE id = ?")
              .get(failedBlankAppId),
          ).toEqual({
            error:
              "Application stopped with an unrecorded error before completion.",
          });
          expect(
            reopened
              .sql("SELECT error FROM applications WHERE id = ?")
              .get(failedRealAppId),
          ).toEqual({
            error: "Employer form rejected upload.",
          });
          expect(pass).toBeGreaterThan(0);
        } finally {
          reopened.close();
        }
      }
    });
  });

  it("reconciles W197 legacy hygiene idempotently: junk apply_urls, mixed-case job_keys, duplicate send_outcomes, uncertain-vs-submitted ledger, stopped errors, needs_you suffixes, and stale failed resumes on applied jobs", () => {
    withFile((file) => {
      const store = openJobStore(file);
      const now = Date.now();
      const uuid = "e6924f60-a1b2-4c3d-9e8f-1234567890ab";

      const insertJob = (input: {
        stage: string;
        title: string;
        company: string;
        url: string;
        applyUrl?: string | null;
      }) =>
        (
          store
            .sql(
              `INSERT INTO jobs (stage, stage_at, title, company, location, found_at, seen_at, source_label, url, apply_url)
               VALUES (?, ?, ?, ?, 'Remote', ?, ?, 'Board', ?, ?) RETURNING id`,
            )
            .get(
              input.stage,
              now,
              input.title,
              input.company,
              now,
              now,
              input.url,
              input.applyUrl ?? null,
            ) as { id: number }
        ).id;

      // 1. Junk apply_url + junk job_keys vs valid apply_url + mixed-case job_keys
      const junkJobId = insertJob({
        stage: "found",
        title: "Product Engineer",
        company: "Northwind",
        url: "https://board.example.test/jobs/product-1",
        applyUrl:
          "https://account.board.example.test/v3/signin?continue=/apply",
      });
      const oopsJobId = insertJob({
        stage: "found",
        title: "Design Engineer",
        company: "Northwind",
        url: "https://board.example.test/jobs/design-2",
        applyUrl: "https://board.example.test/oops",
      });
      const validJobId = insertJob({
        stage: "applied",
        title: "Staff Software Engineer",
        company: "ElevenLabs",
        url: `https://jobs.ashbyhq.test/ElevenLabs/${uuid}`,
        applyUrl: `https://jobs.ashbyhq.test/ElevenLabs/${uuid}/application`,
      });
      const shortCaseJobId = insertJob({
        stage: "found",
        title: "QA Engineer",
        company: "Contoso",
        url: "https://board.example.test/jobs/ABC",
      });
      store
        .sql(
          `INSERT OR IGNORE INTO job_keys (key, job_id) VALUES
            ('url:account.board.example.test/v3/signin?continue=/apply', ?),
            ('url:board.example.test/oops', ?),
            ('url:jobs.ashbyhq.test/ElevenLabs/${uuid.toUpperCase()}/application', ?),
            ('url:board.example.test/jobs/ABC', ?)`,
        )
        .run(junkJobId, oopsJobId, validJobId, shortCaseJobId);

      // 2. Uncertain app with confirmed submitted row in send_outcomes (must reconcile -> submitted/applied!)
      const uncertainWithConfirmJobId = insertJob({
        stage: "resume",
        title: "Backend Engineer",
        company: "Stripe",
        url: "https://employer.example.test/jobs/backend-1919",
      });
      const uncertainConfirmAppId = (
        store
          .sql(
            `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, error)
             VALUES (?, 'autonomous_submit', 'uncertain', 1, ?, ?, 'Could not confirm') RETURNING id`,
          )
          .get(uncertainWithConfirmJobId, now, now) as { id: number }
      ).id;
      const confirmedAt = "2026-11-28T10:15:00.000Z";
      const confirmedLaterAt = "2026-11-28T10:17:00.000Z";
      const outcomeEarly = {
        id: "outcome_1919_early",
        preflightId: "preflight_1919",
        idempotencyKey: "key_1919",
        authorityEnvelopeId: "env_1",
        authorityRevision: 1,
        runId: `application_run_${uncertainConfirmAppId}`,
        jobId: String(uncertainWithConfirmJobId),
        resultId: `application_${uncertainConfirmAppId}_attempt_1`,
        applicationRecordId: `application_${uncertainConfirmAppId}`,
        outcome: "submitted",
        attemptedAt: "2026-11-28T10:14:00.000Z",
        verifiedAt: confirmedAt,
        evidence: [
          {
            id: "ev_1",
            kind: "employer_site_state",
            observedAt: confirmedAt,
            destination: {
              origin: "https://employer.example.test",
              safePath: "/jobs/backend-1919/confirmation",
            },
            artifactRefId: null,
            summary: "Application received.",
          },
        ],
        retry: { eligible: false, blockReason: "submission_confirmed" },
      };
      const outcomeDupLater = {
        ...outcomeEarly,
        id: "outcome_1919_dup_later",
        verifiedAt: confirmedLaterAt,
      };
      // Drop dedupe trigger temporarily to simulate pre-fix duplicate submitted rows in send_outcomes.
      store
        .sql("DROP TRIGGER IF EXISTS send_outcomes_dedupe_submitted_insert")
        .run();
      store
        .sql(
          "INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?), (?, ?, ?)",
        )
        .run(
          outcomeEarly.id,
          String(uncertainWithConfirmJobId),
          JSON.stringify(outcomeEarly),
          outcomeDupLater.id,
          String(uncertainWithConfirmJobId),
          JSON.stringify(outcomeDupLater),
        );
      store
        .sql(
          `INSERT INTO send_keys (id, idempotency_key, preflight_id, value)
           VALUES ('sk_1919', 'key_1919', 'preflight_1919', ?)`,
        )
        .run(
          JSON.stringify({
            id: "sk_1919",
            idempotencyKey: "key_1919",
            preflightId: "preflight_1919",
            outcomeId: outcomeDupLater.id,
            outcome: "submitted",
          }),
        );

      // 3. Genuinely unsettled uncertain app (NO submitted row in send_outcomes -> MUST stay uncertain!)
      const genuinelyUncertainJobId = insertJob({
        stage: "resume",
        title: "Security Engineer",
        company: "Cloudflare",
        url: "https://employer.example.test/jobs/sec-1",
      });
      const genuinelyUncertainAppId = (
        store
          .sql(
            `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, error)
             VALUES (?, 'autonomous_submit', 'uncertain', 1, ?, ?, 'Check the site') RETURNING id`,
          )
          .get(genuinelyUncertainJobId, now, now) as { id: number }
      ).id;
      store
        .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
        .run(
          "outcome_sec_uncertain",
          String(genuinelyUncertainJobId),
          JSON.stringify({
            id: "outcome_sec_uncertain",
            preflightId: "preflight_sec",
            idempotencyKey: "key_sec",
            jobId: String(genuinelyUncertainJobId),
            applicationRecordId: `application_${genuinelyUncertainAppId}`,
            outcome: "outcome_uncertain",
            attemptedAt: confirmedAt,
            verifiedAt: null,
            evidence: [],
          }),
        );

      // 4. Explicitly revised uncertain app (send_keys says outcome_uncertain -> MUST stay uncertain!)
      const revisedUncertainJobId = insertJob({
        stage: "shortlisted",
        title: "Data Engineer",
        company: "Databricks",
        url: "https://employer.example.test/jobs/data-revised",
      });
      const revisedUncertainAppId = (
        store
          .sql(
            `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at)
             VALUES (?, 'autonomous_submit', 'uncertain', 1, ?, ?) RETURNING id`,
          )
          .get(revisedUncertainJobId, now, now) as { id: number }
      ).id;
      store
        .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
        .run(
          "outcome_revised_old_sub",
          String(revisedUncertainJobId),
          JSON.stringify({
            ...outcomeEarly,
            id: "outcome_revised_old_sub",
            preflightId: "preflight_revised",
            idempotencyKey: "key_revised",
            jobId: String(revisedUncertainJobId),
            applicationRecordId: `application_${revisedUncertainAppId}`,
          }),
        );
      store
        .sql(
          `INSERT INTO send_keys (id, idempotency_key, preflight_id, value)
           VALUES ('sk_revised', 'key_revised', 'preflight_revised', ?)`,
        )
        .run(
          JSON.stringify({
            id: "sk_revised",
            idempotencyKey: "key_revised",
            preflightId: "preflight_revised",
            outcomeId: "outcome_revised_uncertain",
            outcome: "outcome_uncertain",
          }),
        );

      // 5. Stopped app with NULL error vs needs_you app with NULL error (needs_you MUST keep error = NULL!)
      const stoppedJobId = insertJob({
        stage: "resume",
        title: "Frontend Engineer",
        company: "Linear",
        url: "https://employer.example.test/jobs/fe-1",
      });
      const stoppedAppId = (
        store
          .sql(
            `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, error)
             VALUES (?, 'autonomous_submit', 'stopped', 1, ?, ?, NULL) RETURNING id`,
          )
          .get(stoppedJobId, now, now) as { id: number }
      ).id;
      const needsYouJobId = insertJob({
        stage: "resume",
        title: "Mobile Engineer",
        company: "Linear",
        url: "https://employer.example.test/jobs/mob-1",
      });
      const needsYouAppId = (
        store
          .sql(
            `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, error)
             VALUES (?, 'autonomous_submit', 'needs_you', 1, ?, ?, NULL) RETURNING id`,
          )
          .get(needsYouJobId, now, now) as { id: number }
      ).id;

      // 6. Open needs_you task with trailing " — Select..." and " - Select..." suffixes
      const selectTask1 = (
        store
          .sql(
            `INSERT INTO needs_you (kind, answer_key, country, site_origin, prompt, prompt_key, input, options_json, opened_at)
             VALUES ('question', 'gender_q', '', 'https://employer.example.test', 'Gender — Select...', 'gender select', 'choice', '["Male","Female"]', ?) RETURNING id`,
          )
          .get(now) as { id: number }
      ).id;
      const selectTask2 = (
        store
          .sql(
            `INSERT INTO needs_you (kind, answer_key, country, site_origin, prompt, prompt_key, input, options_json, opened_at)
             VALUES ('question', 'country_q', '', 'https://employer.example.test', 'Country of residence - Select...', 'country of residence select', 'choice', '["US","UK"]', ?) RETURNING id`,
          )
          .get(now) as { id: number }
      ).id;

      // 7. Stale resumes.state = 'failed' on already-applied jobs (one with draft, one empty stub)
      const appliedEmptyFailedResumeJobId = insertJob({
        stage: "applied",
        title: "Systems Engineer",
        company: "Oxide",
        url: "https://employer.example.test/jobs/sys-3412",
      });
      store
        .sql(
          `INSERT INTO resumes (job_id, level, state, updated_at, error, draft_json)
           VALUES (?, 'tailored', 'failed', ?, 'Insufficient credits', '{"id":"draft-1"}'),
                  (?, 'tailored', 'failed', ?, 'Insufficient credits', NULL)`,
        )
        .run(validJobId, now, appliedEmptyFailedResumeJobId, now);

      // 8. Submitted application with resume_artifact_json missing its resume_pdf_assets row
      const pdfSha = "b".repeat(64);
      const validAppId = (
        store
          .sql(
            `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
             VALUES (?, 'autonomous_submit', 'submitted', 1, ?, ?, ?) RETURNING id`,
          )
          .get(validJobId, now, now, now) as { id: number }
      ).id;
      store
        .sql(
          `INSERT INTO application_details (application_id, attempt, resume_artifact_json, profile_digest)
           VALUES (?, 1, ?, 'digest')`,
        )
        .run(
          validAppId,
          JSON.stringify({
            id: "art_1",
            jobId: String(validJobId),
            source: "tailored_export",
            fileName: "resume.pdf",
            filePath: "/data/documents/resumes/generated/resume-valid.pdf",
            sha256: pdfSha,
            approvedAt: null,
          }),
        );

      store.close();

      for (const pass of [1, 2]) {
        const reopened = openJobStore(file);
        try {
          // 1. Junk apply_url cleared, valid url preserved, mixed-case job_keys rebuilt
          expect(
            reopened
              .sql("SELECT url, apply_url FROM jobs WHERE id = ?")
              .get(junkJobId),
          ).toEqual({
            url: "https://board.example.test/jobs/product-1",
            apply_url: null,
          });
          expect(
            reopened
              .sql("SELECT url, apply_url FROM jobs WHERE id = ?")
              .get(oopsJobId),
          ).toEqual({
            url: "https://board.example.test/jobs/design-2",
            apply_url: null,
          });
          expect(
            reopened
              .sql("SELECT key FROM job_keys WHERE job_id IN (?, ?)")
              .all(junkJobId, oopsJobId),
          ).toEqual([]);
          expect(
            reopened
              .sql("SELECT key FROM job_keys WHERE job_id = ?")
              .all(validJobId),
          ).toEqual([{ key: `url:jobs.ashbyhq.test/elevenlabs/${uuid}` }]);
          expect(
            reopened
              .sql("SELECT key FROM job_keys WHERE job_id = ?")
              .all(shortCaseJobId),
          ).toEqual([{ key: "url:board.example.test/jobs/ABC" }]);

          // 2. Duplicate submitted rows collapsed to the earliest verified row & references updated
          expect(
            reopened
              .sql("SELECT id FROM send_outcomes WHERE job_id = ?")
              .all(String(uncertainWithConfirmJobId)),
          ).toEqual([
            {
              id: pass === 1 ? outcomeEarly.id : "outcome_1919_retry_write",
            },
          ]);
          if (pass === 1) {
            expect(
              reopened
                .sql(
                  "SELECT json_extract(value, '$.outcomeId') AS oid FROM send_keys WHERE id = 'sk_1919'",
                )
                .get(),
            ).toEqual({ oid: outcomeEarly.id });

            // Trigger keeps future same-preflight submitted inserts idempotent (1 row)
            reopened
              .sql(
                "INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)",
              )
              .run(
                "outcome_1919_retry_write",
                String(uncertainWithConfirmJobId),
                JSON.stringify({
                  ...outcomeEarly,
                  id: "outcome_1919_retry_write",
                }),
              );
            expect(
              reopened
                .sql("SELECT id FROM send_outcomes WHERE job_id = ?")
                .all(String(uncertainWithConfirmJobId)),
            ).toEqual([{ id: "outcome_1919_retry_write" }]);
          }

          // 3. Uncertain app with confirmed submitted outcome reconciled -> submitted/applied
          expect(
            reopened
              .sql("SELECT state, error FROM applications WHERE id = ?")
              .get(uncertainConfirmAppId),
          ).toEqual({ state: "submitted", error: null });
          expect(
            reopened
              .sql("SELECT stage FROM jobs WHERE id = ?")
              .get(uncertainWithConfirmJobId),
          ).toEqual({ stage: "applied" });
          expect(
            reopened
              .sql("SELECT status FROM tracker WHERE job_id = ?")
              .get(uncertainWithConfirmJobId),
          ).toEqual({ status: "applied" });

          // 4. Genuinely uncertain & explicitly revised uncertain apps untouched!
          expect(
            reopened
              .sql("SELECT state FROM applications WHERE id = ?")
              .get(genuinelyUncertainAppId),
          ).toEqual({ state: "uncertain" });
          expect(
            reopened
              .sql("SELECT state FROM applications WHERE id = ?")
              .get(revisedUncertainAppId),
          ).toEqual({ state: "uncertain" });

          // 5. Stopped blank error backfilled; needs_you error stays NULL!
          expect(
            reopened
              .sql("SELECT error FROM applications WHERE id = ?")
              .get(stoppedAppId),
          ).toEqual({
            error:
              "Stopped before submitting (reason not recorded in earlier build).",
          });
          expect(
            reopened
              .sql("SELECT error FROM applications WHERE id = ?")
              .get(needsYouAppId),
          ).toEqual({ error: null });

          // 6. Open needs_you prompts stripped of " — Select..." / " - Select..."
          expect(
            reopened
              .sql("SELECT prompt, prompt_key FROM needs_you WHERE id = ?")
              .get(selectTask1),
          ).toEqual({ prompt: "Gender", prompt_key: "gender" });
          expect(
            reopened
              .sql("SELECT prompt, prompt_key FROM needs_you WHERE id = ?")
              .get(selectTask2),
          ).toEqual({
            prompt: "Country of residence",
            prompt_key: "country of residence",
          });

          // 7. Stale failed resumes on already-applied jobs cleaned without losing draft data
          expect(
            reopened
              .sql(
                "SELECT state, error, draft_json FROM resumes WHERE job_id = ?",
              )
              .get(validJobId),
          ).toEqual({
            state: "ready",
            error: null,
            draft_json: '{"id":"draft-1"}',
          });
          expect(
            reopened
              .sql("SELECT * FROM resumes WHERE job_id = ?")
              .get(appliedEmptyFailedResumeJobId),
          ).toBeUndefined();

          // 8. Backfilled resume_pdf_assets row for submitted application
          expect(
            reopened
              .sql(
                "SELECT path, sha256 FROM resume_pdf_assets WHERE job_id = ?",
              )
              .get(validJobId),
          ).toEqual({
            path: "/data/documents/resumes/generated/resume-valid.pdf",
            sha256: pdfSha,
          });

          // Parity check for job_stage_counts and tracker_counts
          expect(
            reopened
              .sql(
                "SELECT stage, n FROM job_stage_counts WHERE n > 0 ORDER BY stage",
              )
              .all(),
          ).toEqual(
            reopened
              .sql(
                "SELECT stage, COUNT(*) AS n FROM jobs GROUP BY stage ORDER BY stage",
              )
              .all(),
          );
          expect(
            reopened
              .sql(
                "SELECT status, n FROM tracker_counts WHERE n > 0 ORDER BY status",
              )
              .all(),
          ).toEqual(
            reopened
              .sql(
                "SELECT status, COUNT(*) AS n FROM tracker GROUP BY status ORDER BY status",
              )
              .all(),
          );
          expect(pass).toBeGreaterThan(0);
        } finally {
          reopened.close();
        }
      }
    });
  });

  it("clears legacy fit_stale=3 rows back to 0 idempotently on open while preserving fit_score, fit_summary, fit_json, and fit_stale=1/2/4", () => {
    withFile((file) => {
      const store = openJobStore(file);
      const { added } = store.saveFoundJobs({
        searchId: null,
        jobs: [
          foundJob(1),
          foundJob(2),
          foundJob(3),
          foundJob(4),
          foundJob(5),
          foundJob(6),
        ],
      });
      const [
        legacyFound,
        legacyHidden,
        urgentStale1,
        legacyDeferred2,
        viewDeferred4,
        unscored,
      ] = added as [number, number, number, number, number, number];
      store.setFit([
        {
          id: legacyFound,
          score: 84,
          summary: "Cached found fit",
          reasons: ["Strong match"],
          gaps: [],
        },
        {
          id: legacyHidden,
          score: 41,
          summary: "Cached hidden fit",
          reasons: [],
          gaps: ["Role mismatch"],
        },
        {
          id: urgentStale1,
          score: 77,
          summary: "Queued urgent fit",
          reasons: [],
          gaps: [],
        },
        {
          id: legacyDeferred2,
          score: 30,
          summary: "Legacy deferred fit",
          reasons: [],
          gaps: [],
        },
        {
          id: viewDeferred4,
          score: 72,
          summary: "View deferred fit",
          reasons: [],
          gaps: [],
        },
      ]);
      store.moveJobs({ selection: { ids: [legacyHidden] }, to: "hidden" });
      store
        .sql("UPDATE jobs SET fit_stale = 3 WHERE id IN (?, ?)")
        .run(legacyFound, legacyHidden);
      store.sql("UPDATE jobs SET fit_stale = 1 WHERE id = ?").run(urgentStale1);
      store
        .sql("UPDATE jobs SET fit_stale = 2 WHERE id = ?")
        .run(legacyDeferred2);
      store
        .sql("UPDATE jobs SET fit_stale = 4 WHERE id = ?")
        .run(viewDeferred4);
      store.close();

      for (const pass of [1, 2]) {
        const reopened = openJobStore(file);
        try {
          const rowOf = (id: number) =>
            reopened
              .sql(
                "SELECT fit_score, fit_summary, fit_stale FROM jobs WHERE id = ?",
              )
              .get(id) as {
              fit_score: number;
              fit_summary: string | null;
              fit_stale: number;
            };
          expect(rowOf(legacyFound)).toEqual({
            fit_score: 84,
            fit_summary: "Cached found fit",
            fit_stale: 0,
          });
          expect(reopened.getJob(legacyFound)?.fit).toMatchObject({
            score: 84,
            summary: "Cached found fit",
            reasons: ["Strong match"],
          });
          expect(rowOf(legacyHidden)).toEqual({
            fit_score: 41,
            fit_summary: "Cached hidden fit",
            fit_stale: 0,
          });
          expect(rowOf(urgentStale1)).toMatchObject({
            fit_score: 77,
            fit_stale: 1,
          });
          expect(rowOf(legacyDeferred2)).toMatchObject({
            fit_score: 30,
            fit_stale: 2,
          });
          expect(rowOf(viewDeferred4)).toMatchObject({
            fit_score: 72,
            fit_stale: 4,
          });
          expect(rowOf(unscored)).toMatchObject({
            fit_score: -1,
            fit_stale: 0,
          });
          expect(reopened.unscoredJobIds(20)).toEqual([
            urgentStale1,
            legacyDeferred2,
            unscored,
          ]);
          expect(pass).toBeGreaterThan(0);
        } finally {
          reopened.close();
        }
      }
    });
  });

  it("upgrades the location trigger without expiring existing scores", () => {
    withFile((file) => {
      const initial = openJobStore(file);
      const [id] = initial.saveFoundJobs({
        searchId: null,
        jobs: [foundJob(91)],
      }).added as [number];
      initial.setFit([
        { id, score: 75, summary: "Cached", reasons: [], gaps: [] },
      ]);
      const { sql } = initial.db
        .prepare(
          "SELECT sql FROM sqlite_master WHERE name='listing_card_fit_stale'",
        )
        .get() as { sql: string };
      const original = sql
        .split("\n")
        .filter((line) => !line.includes("employerPosting"))
        .join("\n");
      expect(original).not.toBe(sql);
      initial.db.exec("DROP TRIGGER listing_card_fit_stale");
      initial.db.exec(original);
      initial.close();
      const reopened = openJobStore(file);
      try {
        expect(reopened.getJob(id)).toMatchObject({
          fitStale: false,
          fitScore: 75,
        });
        const posting = {
          title: "Data analyst",
          pageUrl: "https://example.test/listing",
          jobLocations: ["Spain"],
        };
        reopened.db
          .prepare(
            "UPDATE job_details SET facts_json=json_set(facts_json,'$.employerPosting',json(?)) WHERE job_id=?",
          )
          .run(JSON.stringify(posting), id);
        expect(reopened.getJob(id)).toMatchObject({
          fitStale: true,
          fitScore: 75,
        });
      } finally {
        reopened.close();
      }
    });
  });

  it("upgrades existing-DB listing triggers and preserves fit_stale=5 across listing edits, employer invalidation, and location updates", () => {
    withFile((file) => {
      const initial = openJobStore(file);
      const [id] = initial.saveFoundJobs({
        searchId: null,
        jobs: [foundJob(91)],
      }).added as [number];
      initial.setFit([
        {
          id,
          score: 75,
          summary: "Cached",
          short: "Cached",
          reasons: [],
          gaps: [],
        },
      ]);
      // Simulate a pre-M7 database whose listing triggers still set fit_stale=1 unconditionally.
      initial.db.exec(`
        DROP TRIGGER IF EXISTS listing_fit_stale;
        DROP TRIGGER IF EXISTS listing_row_fit_stale;
        CREATE TRIGGER listing_fit_stale AFTER UPDATE OF description ON job_details
        WHEN OLD.description IS NOT NEW.description
        BEGIN UPDATE jobs SET fit_stale=1 WHERE id=NEW.job_id; END;
        CREATE TRIGGER listing_row_fit_stale AFTER UPDATE OF title ON jobs
        WHEN OLD.title IS NOT NEW.title
        BEGIN UPDATE jobs SET fit_stale=1 WHERE id=NEW.id; END;
      `);
      initial.close();

      // Reopening upgrades triggers idempotently on existing DBs.
      const store = openJobStore(file);
      try {
        store.queueSavedJobsRescore("found");
        const staleOf = () =>
          (
            store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(id) as {
              fit_stale: number;
            }
          ).fit_stale;
        expect(staleOf()).toBe(5);

        // Listing detail edit trigger must preserve fit_stale=5.
        store
          .sql("UPDATE job_details SET description = ? WHERE job_id = ?")
          .run("Updated richer description.", id);
        expect(staleOf()).toBe(5);

        // Listing row edit trigger must preserve fit_stale=5.
        store
          .sql("UPDATE jobs SET title = ? WHERE id = ?")
          .run("Updated Senior Engineer", id);
        expect(staleOf()).toBe(5);

        // Employer-history invalidation must preserve fit_stale=5.
        invalidateEmployerFits(store, store.getJob(id)!.company);
        expect(staleOf()).toBe(5);

        // Employer-page location update must preserve fit_stale=5.
        store.recordEmployerPageLocation(id, {
          location: "Berlin, Germany",
          pageUrl: "https://employer.example.test/jobs/91",
          quote: "Location: Berlin, Germany (Hybrid)",
        });
        expect(staleOf()).toBe(5);
      } finally {
        store.close();
      }
    });
  });

  it("upgrades listing triggers to ignore applied/closed_listing rows and clears historical fit_stale on applied rows", () => {
    withFile((file) => {
      const initial = openJobStore(file);
      const [appliedId, closedId, openId] = initial.saveFoundJobs({
        searchId: null,
        jobs: [foundJob(101), foundJob(102), foundJob(103)],
      }).added as [number, number, number];
      initial.setFit([
        {
          id: appliedId,
          score: 88,
          summary: "Applied",
          short: "Applied",
          reasons: [],
          gaps: [],
        },
        {
          id: closedId,
          score: 70,
          summary: "Closed",
          short: "Closed",
          reasons: [],
          gaps: [],
        },
        {
          id: openId,
          score: 75,
          summary: "Open",
          short: "Open",
          reasons: [],
          gaps: [],
        },
      ]);
      initial.setStage([appliedId], "applied");
      initial.closeFoundUrls([initial.getJob(closedId)!.url]);
      // Simulate a pre-fix DB with stuck fit_stale=1 on an applied row and old
      // triggers that lack the stage<>'applied' / hide_owner guard.
      initial.sql("UPDATE jobs SET fit_stale = 1 WHERE id = ?").run(appliedId);
      initial.sql("UPDATE jobs SET fit_stale = 1 WHERE id = ?").run(openId);
      initial.db.exec(`
        DROP TRIGGER IF EXISTS listing_apply_url_fit_stale;
        CREATE TRIGGER listing_apply_url_fit_stale AFTER UPDATE OF apply_url ON jobs
        WHEN OLD.apply_url IS NOT NEW.apply_url
        BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.id; END;
      `);
      initial.close();

      const store = openJobStore(file);
      try {
        const staleOf = (id: number) =>
          (
            store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(id) as {
              fit_stale: number;
            }
          ).fit_stale;
        // Historical stuck fit_stale=1 on applied row is reconciled to 0, while
        // open row's fit_stale=1 stays intact.
        expect(staleOf(appliedId)).toBe(0);
        expect(staleOf(openId)).toBe(1);
        expect(staleOf(closedId)).toBe(0);

        // Post-upgrade updates to apply_url, description, title, and employerPageLocation
        // on applied and closed_listing rows must keep fit_stale = 0.
        store
          .sql("UPDATE jobs SET apply_url = ? WHERE id = ?")
          .run("https://ats.example.test/req/applied-101", appliedId);
        store
          .sql("UPDATE job_details SET description = ? WHERE job_id = ?")
          .run("Post-submit description edit", appliedId);
        store.recordEmployerPageLocation(appliedId, {
          location: "Remote EU",
          pageUrl: "https://ats.example.test/req/applied-101",
          quote: "Remote EU",
        });
        store
          .sql("UPDATE jobs SET apply_url = ? WHERE id = ?")
          .run("https://ats.example.test/req/closed-102", closedId);
        store
          .sql("UPDATE job_details SET description = ? WHERE job_id = ?")
          .run("Closed listing edit", closedId);

        expect(staleOf(appliedId)).toBe(0);
        expect(staleOf(closedId)).toBe(0);
      } finally {
        store.close();
      }
    });
  });

  it("persists maxApplicationsPerEmployerPerWeek default (3) and explicit null (Unlimited) without overwriting null back to 3", () => {
    withFile((file) => {
      const first = openJobStore(file);
      try {
        const prefs = createPreferencesStore(first);
        expect(
          prefs.settings.read().aiBehavior?.applying
            .maxApplicationsPerEmployerPerWeek,
        ).toBe(3);

        prefs.settings.patch({
          fields: {
            "aiBehavior.applying.maxApplicationsPerEmployerPerWeek": 5,
          },
          lists: {},
        });
        expect(
          prefs.settings.read().aiBehavior?.applying
            .maxApplicationsPerEmployerPerWeek,
        ).toBe(5);

        prefs.settings.patch({
          fields: {
            "aiBehavior.applying.maxApplicationsPerEmployerPerWeek": null,
          },
          lists: {},
        });
        expect(
          prefs.settings.read().aiBehavior?.applying
            .maxApplicationsPerEmployerPerWeek,
        ).toBeNull();
      } finally {
        first.close();
      }

      // Reopening from disk keeps explicit null (Unlimited) intact.
      const reopened = openJobStore(file);
      try {
        const prefs = createPreferencesStore(reopened);
        expect(
          prefs.settings.read().aiBehavior?.applying
            .maxApplicationsPerEmployerPerWeek,
        ).toBeNull();
      } finally {
        reopened.close();
      }
    });
  });

  it("persists optional exact speedLimits across reopen and clears back to null cleanly", () => {
    withFile((file) => {
      const first = openJobStore(file);
      try {
        const prefs = createPreferencesStore(first);
        expect(prefs.settings.read().speedLimits).toEqual({
          searchPages: null,
          applyAtOnce: null,
          waitingPages: null,
        });

        prefs.settings.patch({
          fields: {
            "speedLimits.searchPages": 7,
            "speedLimits.applyAtOnce": 12,
            "speedLimits.waitingPages": 0,
          },
          lists: {},
        });
        expect(prefs.settings.read().speedLimits).toEqual({
          searchPages: 7,
          applyAtOnce: 12,
          waitingPages: 0,
        });
      } finally {
        first.close();
      }

      const reopened = openJobStore(file);
      try {
        const prefs = createPreferencesStore(reopened);
        expect(prefs.settings.read().speedLimits).toEqual({
          searchPages: 7,
          applyAtOnce: 12,
          waitingPages: 0,
        });

        prefs.settings.patch({
          fields: {
            "speedLimits.searchPages": null,
            "speedLimits.applyAtOnce": null,
            "speedLimits.waitingPages": null,
          },
          lists: {},
        });
        expect(prefs.settings.read().speedLimits).toEqual({
          searchPages: null,
          applyAtOnce: null,
          waitingPages: null,
        });
      } finally {
        reopened.close();
      }
    });
  });

  it("persists externalBrowser mode with optimistic-concurrency expected check on fresh and NULL-column rows", () => {
    withFile((file) => {
      const first = openJobStore(file);
      try {
        const prefs = createPreferencesStore(first);
        // Simulate an upgraded workspace whose newly added column starts NULL.
        first
          .sql(
            "UPDATE profile_settings SET external_browser_mode = NULL WHERE id = 1",
          )
          .run();
        expect(prefs.settings.read().externalBrowser?.mode).toBe(
          "built_in_only",
        );
        prefs.settings.patch({
          fields: {
            "externalBrowser.mode": "auto_switch_on_issue",
            "externalBrowser.pinnedBrowserId": "chrome-personal",
          },
          expected: {
            "externalBrowser.mode": "built_in_only",
            "externalBrowser.pinnedBrowserId": null,
          },
          lists: {},
        });
        expect(prefs.settings.read().externalBrowser).toMatchObject({
          mode: "auto_switch_on_issue",
          pinnedBrowserId: "chrome-personal",
        });
      } finally {
        first.close();
      }

      const reopened = openJobStore(file);
      try {
        const prefs = createPreferencesStore(reopened);
        expect(prefs.settings.read().externalBrowser).toMatchObject({
          mode: "auto_switch_on_issue",
          pinnedBrowserId: "chrome-personal",
        });
      } finally {
        reopened.close();
      }
    });
  });

  it("upgrades pre-PR-G1 listing triggers to guard shortlisted/resume/applied and open applications and reconciles stuck fit_stale back to 0 on startup", () => {
    withFile((file) => {
      const initial = openJobStore(file);
      const [shortlistedId, resumeId, needsYouFoundId, openFoundId] =
        initial.saveFoundJobs({
          searchId: null,
          jobs: [foundJob(111), foundJob(112), foundJob(113), foundJob(114)],
        }).added as [number, number, number, number];
      initial.setFit([
        { id: shortlistedId, score: 84, summary: "S", reasons: [], gaps: [] },
        { id: resumeId, score: 82, summary: "R", reasons: [], gaps: [] },
        { id: needsYouFoundId, score: 80, summary: "N", reasons: [], gaps: [] },
        { id: openFoundId, score: 78, summary: "F", reasons: [], gaps: [] },
      ]);
      initial.setStage([shortlistedId], "shortlisted");
      initial.setStage([resumeId], "resume");
      const now = Date.now();
      initial
        .sql(
          `INSERT INTO applications (job_id, mode, state, queued_at, updated_at)
           VALUES (?, 'autonomous_submit', 'needs_you', ?, ?)`,
        )
        .run(needsYouFoundId, now, now);

      // Simulate pre-PR-G1 DB: old trigger only checked stage<>'applied', and stuck fit_stale=1 on locked rows.
      initial.sql("UPDATE jobs SET fit_stale = 1").run();
      initial.db.exec(`
        DROP TRIGGER IF EXISTS listing_fit_stale;
        CREATE TRIGGER listing_fit_stale AFTER UPDATE OF description ON job_details
        WHEN OLD.description IS NOT NEW.description
        BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.job_id AND stage<>'applied' AND hide_owner IS NOT 'closed_listing'; END;
      `);
      initial.close();

      const upgraded = openJobStore(file);
      try {
        const staleOf = (id: number) =>
          (
            upgraded.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(id) as {
              fit_stale: number;
            }
          ).fit_stale;
        // Startup reconciliation cleared stuck fit_stale on shortlisted, resume, and open-app found row,
        // while keeping legitimate fit_stale=1 on plain open found row.
        expect(staleOf(shortlistedId)).toBe(0);
        expect(staleOf(resumeId)).toBe(0);
        expect(staleOf(needsYouFoundId)).toBe(0);
        expect(staleOf(openFoundId)).toBe(1);

        // Post-upgrade listing edits must keep locked rows at fit_stale=0.
        for (const lockedId of [shortlistedId, resumeId, needsYouFoundId]) {
          upgraded
            .sql("UPDATE job_details SET description = ? WHERE job_id = ?")
            .run(`Edited description ${lockedId}`, lockedId);
          expect(staleOf(lockedId)).toBe(0);
        }
      } finally {
        upgraded.close();
      }
    });
  });

  it("never restores hidden jobs from timing or cleared URLs alone, even across employers", () => {
    withFile((file) => {
      const store = openJobStore(file);
      const batchTs = Date.parse("2026-12-02T06:34:59.537Z");
      const now = Date.parse("2026-12-13T12:00:00.000Z");
      const sharedUuid = "71b3c435-3520-4eae-b95a-aca9be76739f";
      const insertRawJob = (input: {
        company: string;
        title: string;
        url: string;
        applyUrl?: string | null;
        stage?: string;
        hideOwner?: string | null;
        stageNote?: string | null;
        stageAt?: number;
        foundAt?: number;
      }) => {
        const id = (
          store
            .sql(
              `INSERT INTO jobs (stage, stage_at, hide_owner, stage_note, title, company, location, found_at, seen_at, source_label, url, apply_url)
               VALUES (?, ?, ?, ?, ?, ?, 'Remote', ?, ?, 'Board', ?, ?) RETURNING id`,
            )
            .get(
              input.stage ?? "found",
              input.stageAt ?? now,
              input.hideOwner ?? null,
              input.stageNote ?? null,
              input.title,
              input.company,
              input.foundAt ?? now - 10_000,
              now,
              input.url,
              input.applyUrl ?? null,
            ) as { id: number }
        ).id;
        store
          .sql(
            "INSERT INTO job_details (job_id, description) VALUES (?, 'Desc')",
          )
          .run(id);
        return id;
      };

      // Existing submitted application (agency name + unique UUID) and an active application.
      const appliedAgencyId = insertRawJob({
        company: "TalentAgency Inc.",
        title: "Senior FullStack Developer",
        url: "https://board-a.example.test/jobs/agency-1",
        applyUrl: `https://jobs.ashbyhq.test/talentagency/${sharedUuid}/application`,
        stage: "applied",
      });
      const activeAppJobId = insertRawJob({
        company: "OverlapCo",
        title: "Staff Backend Engineer",
        url: "https://board-a.example.test/jobs/overlap-1",
        applyUrl: "https://job-boards.greenhouse.test/overlapco/jobs/5004969",
        stage: "shortlisted",
      });
      store
        .sql(
          `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
           VALUES (?, 'autonomous_submit', 'submitted', 1, ?, ?, ?),
                  (?, 'autonomous_submit', 'needs_you', 1, ?, ?, NULL)`,
        )
        .run(appliedAgencyId, now, now, now, activeAppJobId, now, now);

      // 1. Multi-employer Dec-2 broken duplicate reconcile batch (junk apply_url already cleared).
      const batchWrongA = insertRawJob({
        company: "Alpha Systems",
        title: "Platform Engineer",
        url: "https://builtin.example.test/job/platform-engineer/101",
        applyUrl: null,
        stage: "hidden",
        hideOwner: "closed_listing",
        stageNote: "Duplicate of an existing application posting.",
        stageAt: batchTs,
      });
      const batchWrongB = insertRawJob({
        company: "Beta Labs",
        title: "Frontend Engineer",
        url: "https://builtin.example.test/job/frontend-engineer/102",
        applyUrl: null,
        stage: "hidden",
        hideOwner: "closed_listing",
        stageNote: "Duplicate of an existing application posting.",
        stageAt: batchTs,
      });
      // Role-overlap in the batch, but provably distinct Greenhouse requisition ID -> preserve stage.
      const batchDistinctReq = insertRawJob({
        company: "OverlapCo",
        title: "Staff Backend Engineer",
        url: "https://builtin.example.test/job/staff-backend/103",
        applyUrl: "https://job-boards.greenhouse.test/overlapco/jobs/4896274",
        stage: "hidden",
        hideOwner: "closed_listing",
        stageNote: "Duplicate of an existing application posting.",
        stageAt: batchTs,
      });
      // Role-overlap in the batch WITHOUT any distinguishing requisition ID -> AMBIGUOUS, must stay hidden.
      const batchAmbiguousRole = insertRawJob({
        company: "OverlapCo",
        title: "Staff Backend Engineer",
        url: "https://builtin.example.test/job/staff-backend/104",
        applyUrl: null,
        stage: "hidden",
        hideOwner: "closed_listing",
        stageNote: "Duplicate of an existing application posting.",
        stageAt: batchTs,
      });
      // In the same batch timestamp, but user had a move recorded -> MUST preserve user move history.
      const batchUserMoved = insertRawJob({
        company: "Gamma Corp",
        title: "Infra Engineer",
        url: "https://builtin.example.test/job/infra/105",
        applyUrl: null,
        stage: "hidden",
        hideOwner: "closed_listing",
        stageNote: "Duplicate of an existing application posting.",
        stageAt: batchTs,
      });
      const moveId = (
        store
          .sql(
            "INSERT INTO job_moves (at, to_stage) VALUES (?, 'shortlisted') RETURNING id",
          )
          .get(batchTs - 1000) as { id: number }
      ).id;
      store
        .sql(
          `INSERT INTO job_move_items (move_id, job_id, from_stage, from_stage_at, from_stage_note, from_hide_owner)
           VALUES (?, ?, 'found', ?, NULL, NULL)`,
        )
        .run(moveId, batchUserMoved, batchTs - 2000);

      // 2. Single row whose junk apply_url is cleared during this open -> the original reason cannot be established.
      const junkJustCleared = insertRawJob({
        company: "Delta Co",
        title: "Systems Engineer",
        url: "https://board-b.example.test/job/systems/201",
        applyUrl: "https://board-b.example.test/job-seekers/onboarding/step_3",
        stage: "hidden",
        hideOwner: "closed_listing",
        stageNote: "Duplicate of an existing application posting.",
        stageAt: batchTs + 50_000,
      });

      // 3. True duplicate via alias client name + identical UUID -> MUST stay hidden.
      const trueAliasDup = insertRawJob({
        company: "ClientBrand",
        title: "Senior Full Stack Developer",
        url: "https://board-b.example.test/job/senior-full-stack-developer-agency",
        applyUrl: `https://jobs.ashbyhq.test/talentagency/${sharedUuid}/application?utm_source=board-b`,
        stage: "hidden",
        hideOwner: "closed_listing",
        stageNote: "Duplicate of an existing applied posting.",
        stageAt: batchTs + 60_000,
      });

      // 4. Isolated single-employer row with NULL apply_url (ambiguous history) -> MUST NOT auto-restore.
      const ambiguousSingle = insertRawJob({
        company: "MysteryCo",
        title: "Data Engineer",
        url: "https://board-c.example.test/job/data/301",
        applyUrl: null,
        stage: "hidden",
        hideOwner: "closed_listing",
        stageNote: "Duplicate of an existing application posting.",
        stageAt: batchTs + 70_000,
      });

      // 5. Person-hidden row -> MUST stay hidden.
      const personHidden = insertRawJob({
        company: "Epsilon Co",
        title: "ML Engineer",
        url: "https://board-c.example.test/job/ml/401",
        applyUrl: null,
        stage: "hidden",
        hideOwner: "person",
        stageNote: "Not interested",
        stageAt: batchTs,
      });
      store.close();

      // Open twice to verify recovery + restart idempotence + storage integrity.
      for (const pass of [1, 2]) {
        const reopened = openJobStore(file);
        try {
          const read = (id: number) =>
            reopened
              .sql(
                "SELECT stage, hide_owner, stage_note, apply_url FROM jobs WHERE id = ?",
              )
              .get(id);

          expect(read(junkJustCleared)).toMatchObject({ apply_url: null });

          for (const preservedHiddenId of [
            batchWrongA,
            batchWrongB,
            batchDistinctReq,
            junkJustCleared,
            batchAmbiguousRole,
            batchUserMoved,
            trueAliasDup,
            ambiguousSingle,
            personHidden,
          ]) {
            expect(
              read(preservedHiddenId),
              `pass ${pass} preserved id ${preservedHiddenId}`,
            ).toMatchObject({ stage: "hidden" });
          }

          const actualCounts = reopened
            .sql(
              "SELECT stage, COUNT(*) AS n FROM jobs GROUP BY stage ORDER BY stage",
            )
            .all();
          const storedCounts = reopened
            .sql(
              "SELECT stage, n FROM job_stage_counts WHERE n > 0 ORDER BY stage",
            )
            .all();
          expect(storedCounts).toEqual(actualCounts);
          expect(reopened.sql("PRAGMA foreign_key_check").all()).toEqual([]);
        } finally {
          reopened.close();
        }
      }
    });
  });

  it("widens legacy jobs.hide_owner CHECK constraint to allow ineligible_listing while preserving rows, FTS, stage counts, and foreign keys", () => {
    withFile((file) => {
      const store = openJobStore(file);
      const [foundId, personHiddenId, shortlistedId] = store.saveFoundJobs({
        searchId: null,
        jobs: [
          {
            title: "Staff Rust Engineer",
            company: "Northstar Labs",
            location: "Remote, US",
            workModes: ["remote"],
            url: "https://jobs.example.test/rust-us",
            applyUrl: null,
            sourceId: "board",
            sourceLabel: "Board",
            sourceJobId: "rust-us",
            postedAt: null,
            salaryText: null,
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            seniority: null,
            employmentType: null,
            summary: null,
            description:
              "Rust systems engineering role, US work authorization required.",
          },
          {
            title: "Frontend Architect",
            company: "Aurora",
            location: "Remote",
            workModes: ["remote"],
            url: "https://jobs.example.test/fe-arch",
            applyUrl: null,
            sourceId: "board",
            sourceLabel: "Board",
            sourceJobId: "fe-arch",
            postedAt: null,
            salaryText: null,
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            seniority: null,
            employmentType: null,
            summary: null,
            description: "Frontend architecture.",
          },
          {
            title: "Platform Engineer",
            company: "Vega",
            location: "Berlin",
            workModes: ["hybrid"],
            url: "https://jobs.example.test/platform-de",
            applyUrl: null,
            sourceId: "board",
            sourceLabel: "Board",
            sourceJobId: "platform-de",
            postedAt: null,
            salaryText: null,
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            seniority: null,
            employmentType: null,
            summary: null,
            description: "Platform engineering in Berlin.",
          },
        ],
      }).added as [number, number, number];
      store.setStage([personHiddenId], "hidden");
      store.setStage([shortlistedId], "shortlisted");
      store
        .sql(
          `INSERT INTO applications (job_id, mode, state, queued_at, updated_at)
           VALUES (?, 'autonomous_submit', 'queued', 100, 100)`,
        )
        .run(shortlistedId);

      // Simulate a pre-migration database whose jobs.hide_owner CHECK omits 'ineligible_listing'.
      store.db.exec(`
        PRAGMA foreign_keys = OFF;
        CREATE TABLE jobs_legacy (
          id INTEGER PRIMARY KEY,
          stage TEXT NOT NULL CHECK (stage IN ('found', 'hidden', 'shortlisted', 'resume', 'applied')),
          stage_at INTEGER NOT NULL,
          stage_note TEXT,
          hide_owner TEXT CHECK (hide_owner IN ('person','age_retention','closed_listing')),
          closed_from_stage TEXT CHECK (closed_from_stage IN ('found','shortlisted','resume')),
          verified_open_at INTEGER,
          title TEXT NOT NULL,
          company TEXT NOT NULL,
          location TEXT NOT NULL,
          work_modes INTEGER NOT NULL DEFAULT 0,
          salary_text TEXT,
          fit_score INTEGER NOT NULL DEFAULT -1,
          fit_summary TEXT,
          fit_short TEXT,
          fit_stale INTEGER NOT NULL DEFAULT 0,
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
        );
        INSERT INTO jobs_legacy SELECT * FROM jobs;
        PRAGMA legacy_alter_table = ON;
        DROP TABLE jobs;
        ALTER TABLE jobs_legacy RENAME TO jobs;
        PRAGMA legacy_alter_table = OFF;
        PRAGMA foreign_keys = ON;
      `);
      expect(() =>
        store.db
          .prepare(
            "UPDATE jobs SET hide_owner = 'ineligible_listing' WHERE id = ?",
          )
          .run(foundId),
      ).toThrow(/CHECK constraint failed/u);
      store.close();

      // Reopen runs migrateJobHideOwners, recreates indexes/triggers, and accepts 'ineligible_listing'.
      for (const pass of [1, 2]) {
        const reopened = openJobStore(file);
        try {
          if (pass === 1) {
            reopened.setFit([
              {
                id: foundId,
                score: 10,
                summary: "US work authorization required.",
                reasons: [],
                gaps: ["US work authorization"],
                eligibility: {
                  assessment: "blocked",
                  explanation:
                    "Requires US work authorization without sponsorship.",
                  quote: "US work authorization required",
                  kind: "country_remote",
                  countries: ["US"],
                },
              },
            ]);
          }
          expect(reopened.getJob(foundId)).toMatchObject({
            stage: "hidden",
            hideOwner: "ineligible_listing",
            stageNote:
              "Not eligible: Requires US work authorization without sponsorship.",
          });
          expect(
            reopened
              .listJobs({ stage: "hidden", text: "Northstar" })
              .rows.map((row) => row.id),
          ).toEqual([foundId]);
          expect(reopened.getJob(personHiddenId)).toMatchObject({
            stage: "hidden",
            hideOwner: "person",
          });
          expect(reopened.getJob(shortlistedId)?.stage).toBe("shortlisted");
          expect(reopened.stageCounts()).toMatchObject({
            found: 0,
            hidden: 2,
            shortlisted: 1,
          });
          expect(reopened.sql("PRAGMA foreign_key_check").all()).toEqual([]);
        } finally {
          reopened.close();
        }
      }
    });
  });

  it("migrates legacy 5-kind tracker_events preserving IDs/sequence, supports assessment triggers, schedule queries, stage counts and mailbox findings", () => {
    withFile((file) => {
      const DAY_MS = 86_400_000;
      const now = Date.now();
      const store = openJobStore(file);
      const [jobA, jobB, jobC, jobD, jobE, jobArchived] = store.saveFoundJobs({
        searchId: null,
        jobs: [
          foundJob(201),
          foundJob(202),
          foundJob(203),
          foundJob(204),
          foundJob(205),
          foundJob(206),
        ],
      }).added as [number, number, number, number, number, number];
      store.setStage([jobA, jobB, jobC, jobD, jobE, jobArchived], "applied");
      for (const id of [jobA, jobB, jobC, jobD, jobE, jobArchived]) {
        store
          .sql(
            `INSERT INTO tracker (job_id, status, status_at, status_source, applied_at)
             VALUES (?, 'applied', ?, 'apply', ?)`,
          )
          .run(id, now - 5 * DAY_MS, now - 5 * DAY_MS);
      }

      // Simulate a legacy DB with the old 5-value tracker_events CHECK constraint
      // and without due_at_precision / previous_due_at / rescheduled_at.
      store.db.exec(`
        PRAGMA foreign_keys = OFF;
        CREATE TABLE tracker_events_legacy (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          job_id INTEGER NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN ('status', 'reply', 'interview', 'reminder', 'note')),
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
          reply_source TEXT CHECK (reply_source IN ('mailbox', 'board'))
        );
        INSERT INTO tracker_events_legacy (id, job_id, kind, at, title, body, source)
        VALUES (10, ${jobA}, 'reply', ${now - 4 * DAY_MS}, 'Initial recruiter reply', 'Hello', 'manual'),
               (20, ${jobA}, 'note', ${now - 3 * DAY_MS}, 'Deleted note', NULL, 'manual');
        DELETE FROM tracker_events_legacy WHERE id = 20;
        PRAGMA legacy_alter_table = ON;
        DROP TABLE tracker_events;
        ALTER TABLE tracker_events_legacy RENAME TO tracker_events;
        PRAGMA legacy_alter_table = OFF;
        DELETE FROM sqlite_sequence WHERE name = 'tracker_events_legacy';
        INSERT OR REPLACE INTO sqlite_sequence (name, seq) VALUES ('tracker_events', 20);
        PRAGMA foreign_keys = ON;
      `);
      expect(() =>
        store.db
          .prepare(
            "INSERT INTO tracker_events (job_id, kind, at, title) VALUES (?, 'assessment', ?, 'Blocked')",
          )
          .run(jobA, now),
      ).toThrow(/CHECK constraint failed/u);
      store.close();

      // Reopen twice to confirm idempotent migration and index recreation.
      openJobStore(file).close();
      const reopened = openJobStore(file);
      try {
        const indexes = (
          reopened
            .sql(
              "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'tracker_events' ORDER BY name",
            )
            .all() as { name: string }[]
        ).map((row) => row.name);
        expect(indexes).toEqual([
          "tracker_agenda",
          "tracker_events_by_job",
          "tracker_events_by_kind",
          "tracker_events_due",
          "tracker_events_open",
        ]);
        expect(reopened.sql("PRAGMA foreign_key_check").all()).toEqual([]);

        const tracker = createTrackerStore(reopened);
        const home = createHomeStore(reopened);

        // Existing row preserved verbatim.
        expect(tracker.events(jobA)).toMatchObject([
          {
            id: 10,
            kind: "reply",
            title: "Initial recruiter reply",
            body: "Hello",
          },
        ]);

        // No open dated events yet -> scheduleThisWeek omitted from stageCounts.
        expect("scheduleThisWeek" in reopened.stageCounts()).toBe(false);

        // Manual assessment event preserves sqlite_sequence (id = 21), stores dueAtPrecision: "day",
        // advances status to assessment, and updates tracker.next_at via triggers.
        const assessmentDueIso = new Date(now + 2 * DAY_MS).toISOString();
        const addedAssessment = tracker.addEvent({
          jobId: jobA,
          kind: "assessment",
          title: "Take-home exercise",
          dueAt: assessmentDueIso,
          dueAtPrecision: "day",
          place: "https://assess.example.test/task",
        });
        expect(addedAssessment).toMatchObject({
          id: 21,
          kind: "assessment",
          dueAt: assessmentDueIso,
          dueAtPrecision: "day",
          place: "https://assess.example.test/task",
        });
        expect(tracker.getRow(jobA)).toMatchObject({
          status: "assessment",
          nextAt: assessmentDueIso,
          nextTitle: "Take-home exercise",
        });

        // Home upcoming includes assessments with dueAtPrecision.
        expect(
          home.summary({ utcOffsetMinutes: 0 }, now).upcoming,
        ).toContainEqual(
          expect.objectContaining({
            jobId: jobA,
            kind: "assessment",
            what: "Take-home exercise",
            dueAtPrecision: "day",
          }),
        );

        // Completing and reopening assessment updates tracker.next_at via tracker_next_update.
        tracker.updateEvent({ id: addedAssessment.id, done: true });
        expect(tracker.getRow(jobA)?.nextAt).toBeNull();
        tracker.updateEvent({ id: addedAssessment.id, done: false });
        expect(tracker.getRow(jobA)?.nextAt).toBe(assessmentDueIso);

        // Deleting assessment clears tracker.next_at via tracker_next_delete and settles status.
        tracker.deleteEvent(addedAssessment.id);
        expect(tracker.getRow(jobA)).toMatchObject({
          status: "applied",
          nextAt: null,
          nextTitle: null,
        });

        // Mailbox assessment finding creates kind: "assessment" (not "reminder").
        const mailboxAssessmentDue = new Date(now + 2 * DAY_MS).toISOString();
        tracker.applyReplyFindings({
          now,
          findings: [
            ReplyCheckFindingSchema.parse({
              jobId: jobA,
              outcome: "assessment",
              title: "CodeSignal assessment",
              dueAt: mailboxAssessmentDue,
              place: "https://codesignal.example.test/abc",
              receivedAt: new Date(now - 3_600_000).toISOString(),
              messageRef: {
                subjectKey: "Coding assessment",
                messageDate: new Date(now - 3_600_000).toISOString(),
              },
            }),
          ],
        });
        const assessmentEvent = tracker
          .events(jobA)
          .find((e) => e.kind === "assessment");
        expect(assessmentEvent).toMatchObject({
          kind: "assessment",
          title: "CodeSignal assessment",
          dueAt: mailboxAssessmentDue,
          place: "https://codesignal.example.test/abc",
          source: "mailbox",
        });
        expect(tracker.getRow(jobA)).toMatchObject({
          status: "assessment",
          nextAt: mailboxAssessmentDue,
          nextTitle: "CodeSignal assessment",
        });

        // Mailbox interview + interview_rescheduled records previousDueAt & rescheduledAt.
        const originalInterviewDue = new Date(now + 3 * DAY_MS).toISOString();
        const movedInterviewDue = new Date(now + 4 * DAY_MS).toISOString();
        const rescheduleReceived = new Date(now - 1_800_000).toISOString();
        tracker.applyReplyFindings({
          now,
          findings: [
            ReplyCheckFindingSchema.parse({
              jobId: jobB,
              outcome: "interview",
              title: "System design interview",
              dueAt: originalInterviewDue,
              place: "https://meet.example.test/1",
              receivedAt: new Date(now - 7_200_000).toISOString(),
              messageRef: {
                subjectKey: "Interview invite",
                messageDate: new Date(now - 7_200_000).toISOString(),
              },
            }),
          ],
        });
        const interviewId = tracker
          .events(jobB)
          .find((e) => e.kind === "interview")!.id;
        tracker.applyReplyFindings({
          now,
          findings: [
            ReplyCheckFindingSchema.parse({
              jobId: jobB,
              outcome: "interview_rescheduled",
              title: "System design interview",
              dueAt: movedInterviewDue,
              place: "https://meet.example.test/2",
              rescheduleEventId: interviewId,
              receivedAt: rescheduleReceived,
              messageRef: {
                subjectKey: "Interview moved",
                messageDate: rescheduleReceived,
              },
            }),
          ],
        });
        const movedInterview = tracker
          .events(jobB)
          .find((e) => e.id === interviewId)!;
        expect(movedInterview).toMatchObject({
          dueAt: movedInterviewDue,
          previousDueAt: originalInterviewDue,
          rescheduledAt: rescheduleReceived,
          place: "https://meet.example.test/2",
        });

        // Past completed reminder & far-future open interview (beyond 60 days) on jobC.
        const pastReminder = tracker.addEvent({
          jobId: jobC,
          kind: "reminder",
          title: "Send thank-you note",
          dueAt: new Date(now - 2 * DAY_MS).toISOString(),
        });
        tracker.updateEvent({ id: pastReminder.id, done: true });
        tracker.addEvent({
          jobId: jobC,
          kind: "interview",
          title: "Final onsite loop",
          dueAt: new Date(now + 90 * DAY_MS).toISOString(),
        });

        // Undated active interview & offer roles (no open dated events).
        tracker.setStatus([jobD], "interview");
        tracker.setStatus([jobE], "offer");

        // Archived application with an open interview must be excluded from schedule and counts.
        tracker.addEvent({
          jobId: jobArchived,
          kind: "interview",
          title: "Archived interview",
          dueAt: new Date(now + DAY_MS).toISOString(),
        });
        reopened
          .sql("UPDATE tracker SET archived_at = ? WHERE job_id = ?")
          .run(now, jobArchived);

        // Verify schedule() across scopes, kind filter, undated list, and stageCounts parity.
        const allSchedule = tracker.schedule({ scope: "all" }, now);
        expect(allSchedule.events.map((item) => item.event.title)).toEqual([
          "Send thank-you note",
          "CodeSignal assessment",
          "System design interview",
          "Final onsite loop",
        ]);
        expect(
          allSchedule.undated.map((item) => ({
            jobId: item.jobId,
            status: item.status,
          })),
        ).toEqual(
          expect.arrayContaining([
            { jobId: jobD, status: "interview" },
            { jobId: jobE, status: "offer" },
          ]),
        );
        expect(allSchedule.undated).toHaveLength(2);
        // Every open entry still ahead counts, the far-future one included:
        // CodeSignal assessment (+2d), System design interview (+4d) and
        // Final onsite loop (+90d). Done and archived ones never do.
        expect(allSchedule.thisWeekCount).toBe(3);
        expect(reopened.stageCounts().scheduleThisWeek).toBe(3);

        expect(
          tracker
            .schedule({ scope: "upcoming" }, now)
            .events.map((item) => item.event.title),
        ).toEqual([
          "CodeSignal assessment",
          "System design interview",
          "Final onsite loop",
        ]);
        expect(
          tracker
            .schedule({ scope: "past" }, now)
            .events.map((item) => item.event.title),
        ).toEqual(["Send thank-you note"]);
        expect(
          tracker
            .schedule({ scope: "all", kind: "assessment" }, now)
            .events.map((item) => item.event.title),
        ).toEqual(["CodeSignal assessment"]);

        // Manual dueAt change clears previousDueAt and rescheduledAt.
        const manualDue = new Date(now + 5 * DAY_MS).toISOString();
        const manuallyMoved = tracker.updateEvent({
          id: interviewId,
          dueAt: manualDue,
        });
        expect(manuallyMoved.dueAt).toBe(manualDue);
        expect(manuallyMoved.previousDueAt).toBeUndefined();
        expect(manuallyMoved.rescheduledAt).toBeUndefined();

        // Passed entries are never counted as upcoming: a reminder and an
        // interview that ended two hours ago stay out, an interview that
        // started 30 minutes ago (likely still going on) and a date-only
        // deadline for today (kept at 23:59:59 local) stay in.
        tracker.addEvent({
          jobId: jobC,
          kind: "reminder",
          title: "Elapsed follow-up",
          dueAt: new Date(now - 2 * 3_600_000).toISOString(),
        });
        tracker.addEvent({
          jobId: jobC,
          kind: "interview",
          title: "Ended screen",
          dueAt: new Date(now - 2 * 3_600_000).toISOString(),
        });
        tracker.addEvent({
          jobId: jobC,
          kind: "interview",
          title: "Running screen",
          dueAt: new Date(now - 30 * 60_000).toISOString(),
        });
        const endOfToday = new Date(now);
        endOfToday.setHours(23, 59, 59, 0);
        tracker.addEvent({
          jobId: jobC,
          kind: "assessment",
          title: "Due-today take-home",
          dueAt: endOfToday.toISOString(),
          dueAtPrecision: "day",
        });
        expect(tracker.schedule({ scope: "upcoming" }, now).thisWeekCount).toBe(
          5,
        );
        expect(reopened.stageCounts().scheduleThisWeek).toBe(5);

        const summary = home.summary({ utcOffsetMinutes: 0 }, now);
        // System design interview (+5d) and the running screen; the ended
        // screen awaits its outcome and Final onsite loop is past 7 days.
        expect(summary.interviewsThisWeek).toBe(2);
        // Upcoming commitments stay strictly chronological (Running screen,
        // Due-today take-home, CodeSignal assessment +2d, System design
        // interview +5d) ahead of already-elapsed items.
        expect(summary.upcoming.slice(0, 4).map((item) => item.what)).toEqual([
          "Running screen",
          "Due-today take-home",
          "CodeSignal assessment",
          "System design interview",
        ]);
        // jobD (interview) and jobE (offer) have nothing dated.
        expect(summary.undatedScheduleCount).toBe(2);
      } finally {
        reopened.close();
      }
    });
  });
});
