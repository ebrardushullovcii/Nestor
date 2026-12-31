import { tools, type ActionInventoryEntry } from "./action-coverage";
import { PROFILE_ACTION_INVENTORY } from "./profile-action-inventory";

/**
 * Every visible Job Finder action and how the assistant reaches it (plan
 * §6.4). An entry maps to tools, or is excluded with a reason. The eval lane
 * holds an outcome test per mapped entry; `action-inventory.test.ts` checks
 * that every named tool exists and every desktop channel is listed.
 */

export const ACTION_INVENTORY: readonly ActionInventoryEntry[] = [
  // Home
  {
    id: "home.summary",
    screen: "Home",
    action: "See where the search stands",
    channels: ["home:summary"],
    coverage: tools("get_workspace_summary"),
  },
  {
    id: "home.pause",
    screen: "Home",
    action: "Pause or resume Job Finder",
    channels: ["activity:feed"],
    coverage: tools("pause_activity"),
  },
  {
    id: "home.search_now",
    screen: "Home",
    action: "Search now",
    channels: ["jobs:run"],
    coverage: tools("start_search"),
  },
  {
    id: "home.check_replies",
    screen: "Home",
    action: "Check mailbox for employer replies",
    channels: ["tracker:run"],
    coverage: tools("check_replies", "get_reply_check_status"),
  },

  ...PROFILE_ACTION_INVENTORY,

  // Find jobs: every row action is a job command (jobs:run).
  {
    id: "discovery.list",
    screen: "Find jobs",
    action: "Browse and filter found, hidden and shortlisted jobs",
    channels: [],
    coverage: tools("list_jobs", "get_job", "read_job_locations"),
  },
  {
    id: "discovery.search",
    screen: "Find jobs",
    action: "Search with a few choices, and follow it",
    channels: [],
    coverage: tools(
      "start_search",
      "search_status",
      "daily_run_report",
      "follow_work",
    ),
  },
  {
    id: "discovery.keep_reading",
    screen: "Find jobs",
    action: "Keep reading sites a Quick search stopped early",
    channels: [],
    coverage: tools("keep_reading"),
  },
  {
    id: "discovery.cancel",
    screen: "Find jobs",
    action: "Stop search",
    channels: [],
    coverage: tools("stop_search"),
  },
  {
    id: "discovery.shortlist",
    screen: "Find jobs",
    action: "Shortlist",
    channels: [],
    coverage: tools("move_jobs"),
  },
  {
    id: "discovery.dismiss",
    screen: "Find jobs",
    action: "Hide",
    channels: [],
    coverage: tools("move_jobs"),
  },
  {
    id: "discovery.restore",
    screen: "Find jobs",
    action: "Show again or move back to Find jobs",
    channels: [],
    coverage: tools("move_jobs"),
  },
  {
    id: "discovery.open_listing",
    screen: "Find jobs",
    action: "Open the listing",
    channels: ["browser:command"],
    coverage: tools("browser_open", "open_in_app"),
  },

  // Shortlisted and resumes
  {
    id: "shortlist.list",
    screen: "Shortlisted",
    action: "See shortlisted jobs and their resume state",
    channels: [],
    coverage: tools("list_jobs"),
  },
  {
    id: "shortlist.remove",
    screen: "Shortlisted",
    action: "Remove from shortlist",
    channels: ["jobs:run"],
    coverage: tools("move_jobs"),
  },
  // Store commands are shared with Shortlisted; their runtime tests exercise them over MCP.
  {
    id: "resume.commands",
    screen: "Shortlisted",
    action: "Read, edit, level, rewrite and approve a resume, with Undo",
    channels: ["resumes:run", "resumes:preview"],
    coverage: tools(
      "list_shortlisted",
      "get_resume",
      "save_resume",
      "edit_resume",
      "set_resume_level",
      "undo_resume_level",
      "undo_resume_change",
      "rewrite_resume",
      "approve_resume",
    ),
  },
  {
    id: "resume.export_pdf",
    screen: "Resume editor",
    action: "Export the saved resume as a PDF",
    channels: ["resumes:run", "resumes:export-pdf"],
    coverage: tools("export_resume_pdf"),
  },

  // Apply's shared store commands; tracker statuses have their own catalog.
  {
    id: "apply.work",
    screen: "Shortlisted / Applications",
    action:
      "Apply to one, selected, page or all shortlisted jobs with ready or on-demand resumes, and read, open or stop work",
    channels: [
      "job-finder:apply-jobs",
      "job-finder:list-applications",
      "job-finder:applications-for-jobs",
      "job-finder:get-application-details",
      "job-finder:open-application",
      "job-finder:open-application-resume",
      "job-finder:reveal-application-resume",
      "job-finder:stop-application",
    ],
    coverage: tools(
      "record_instruction",
      "apply_to_jobs",
      "list_application_work",
      "applications_for_jobs",
      "get_application_details",
      "open_application_resume",
      "reveal_application_resume",
      "open_application",
      "stop_application",
      "follow_work",
    ),
  },
  {
    id: "apply.send",
    screen: "Applications",
    action: "Send a ready form under the person's instruction and send guards",
    channels: ["job-finder:send-application"],
    coverage: tools("record_instruction", "send_application"),
  },

  {
    id: "apply.authority",
    screen: "Settings / Applications",
    action: "Sending permissions and answer approval",
    channels: [
      "job-finder:get-application-authority-readiness",
      "job-finder:approve-current-application-answers",
      "job-finder:list-application-authority-envelopes",
      "job-finder:get-application-authority-envelope",
      "job-finder:create-application-authority-envelope",
      "job-finder:update-application-authority-envelope",
      "job-finder:revoke-application-authority-envelope",
    ],
    coverage: tools(
      "action_get_application_authority_readiness",
      "action_approve_current_application_answers",
      "action_list_application_authority_envelopes",
      "action_get_application_authority_envelope",
      "action_create_application_authority_envelope",
      "action_update_application_authority_envelope",
      "action_revoke_application_authority_envelope",
      "record_instruction",
      "update_instruction",
      "update_apply_settings",
    ),
  },
  {
    id: "apply.uncertain",
    screen: "Applications",
    action: "Resolve an uncertain send after checking the employer site",
    channels: ["job-finder:resolve-submission-outcome"],
    coverage: tools("action_resolve_submission_outcome"),
  },

  // Needs you
  {
    id: "needs_you.list",
    screen: "Needs you",
    action: "See steps waiting",
    channels: [],
    coverage: tools("list_needs_you"),
  },
  {
    id: "needs_you.act",
    screen: "Needs you",
    action: "Answer once, open the page and check completed browser steps",
    channels: ["needs-you:run"],
    coverage: tools(
      "answer_need",
      "open_need",
      "check_need",
      "read_need_questions",
      "suggest_need_answers",
    ),
  },

  // Store commands are shared with Applications; their runtime tests exercise them over MCP.
  {
    id: "needs_you.answers",
    screen: "Needs you",
    action: "Add, read, edit and forget saved form answers",
    channels: ["needs-you:run"],
    coverage: tools(
      "create_form_answer",
      "upsert_form_answer",
      "list_form_answers",
      "get_form_answer",
      "save_form_answer",
      "forget_form_answers",
    ),
  },
  {
    id: "needs_you.employer_answers",
    screen: "Needs you",
    action:
      "See, correct, narrow, widen and withdraw answers kept for one employer, with Undo",
    channels: ["needs-you:triage", "needs-you:run"],
    coverage: tools("list_employer_answers", "change_employer_answer"),
  },
  {
    id: "tracking.commands",
    screen: "Applications",
    action:
      "Status, history, reply checks, tags, saved views, export and per-change Undo",
    channels: ["tracker:run", "tracker:export"],
    coverage: tools(
      "check_replies",
      "get_reply_check_status",
      "list_applications",
      "get_application",
      // No screen of its own: what the export's send columns add up to.
      "get_application_outcomes",
      "set_status",
      "set_archived",
      "add_event",
      "update_event",
      "delete_event",
      "set_tags",
      "save_view",
      "delete_view",
      "export_applications",
      "list_reply_changes",
      "resolve_possible_match",
      "undo_tracker_change",
      "list_tracker_agenda",
      "list_schedule",
    ),
  },

  // Settings
  {
    id: "settings.read",
    screen: "Settings",
    action: "See settings",
    channels: [],
    coverage: tools("read_settings"),
  },
  {
    id: "settings.ai_behavior",
    screen: "Settings",
    action: "AI behavior section",
    channels: ["jobs:run"],
    coverage: tools("update_ai_behavior"),
  },
  {
    id: "settings.applying",
    screen: "Settings",
    action: "Apply mode, template, font, letters",
    channels: ["jobs:run"],
    coverage: tools("update_apply_settings"),
  },
  {
    id: "settings.workspace",
    screen: "Settings",
    action:
      "Keep sessions, search only, collapse the side menu with the assistant, menu bar and Dock icons",
    channels: ["jobs:run"],
    coverage: tools("update_workspace_behavior"),
  },
  {
    id: "settings.theme",
    screen: "Settings",
    action: "Appearance theme and text size",
    channels: ["jobs:run"],
    coverage: tools("set_appearance", "action_zoom"),
  },
  {
    id: "settings.diagnostics",
    screen: "Settings",
    action: "Export diagnostics, reset",
    channels: [
      "job-finder:export-diagnostics",
      "job-finder:reset-workspace",
      "job-finder:get-startup-reset-recovery",
    ],
    coverage: tools(
      "action_export_diagnostics",
      "action_reset_workspace",
      "action_reset_browser",
      "action_get_startup_reset_recovery",
    ),
  },
  {
    id: "settings.clipboard",
    screen: "Anywhere",
    action: "Copy text",
    channels: ["job-finder:write-clipboard-text"],
    coverage: tools("action_write_clipboard_text"),
  },

  // Browser
  {
    id: "browser.work",
    screen: "Browser",
    action:
      "Look, read, click, type, choose, scroll, go back, upload, open popups",
    channels: ["browser:command"],
    coverage: tools(
      "browser_observe",
      "browser_read_text",
      "browser_click",
      "browser_type",
      "browser_select",
      "browser_set_checkbox",
      "browser_press_key",
      "browser_scroll",
      "browser_go_back",
      "browser_wait",
      "browser_navigate",
      "browser_follow_link",
      "browser_open",
      "browser_find",
      "browser_upload",
    ),
  },
  {
    id: "browser.collect",
    screen: "Browser",
    action: "Collect the jobs on a page, save the ones wanted",
    channels: [],
    coverage: tools("collect_page_jobs", "save_page_jobs"),
  },
  {
    id: "browser.apply_here",
    screen: "Browser",
    action: "Apply on this link",
    channels: [],
    coverage: tools("apply_here", "record_instruction", "apply_to_jobs"),
  },
  {
    id: "browser.import_signins",
    screen: "Browser",
    action: "Import cookies from another browser on this device",
    channels: ["browser:list-import-sources", "browser:import-from-browser"],
    coverage: tools(
      "action_browser_list_import_sources",
      "action_browser_import_signins",
    ),
  },
];
