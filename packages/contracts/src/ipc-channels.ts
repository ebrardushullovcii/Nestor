// IPC channel names, kept apart from the schemas of what they carry so the
// preload can name its channels without building those schemas. The modules
// the channels belong to re-export them.

export const LAUNCH_CONTEXT_CHANNEL = "launch:context";
export const HOME_SUMMARY_CHANNEL = "home:summary";

export const JOBS_RUN_CHANNEL = "jobs:run";
export const JOBS_SEARCH_PALETTE_CHANNEL = "jobs:search-palette";
export const JOBS_CHANGED_CHANNEL = "jobs:changed";
export const JOBS_SEARCH_STATUS_CHANNEL = "jobs:search-status";
/** A window asks once to hear changes and search progress. */
export const JOBS_SUBSCRIBE_CHANNEL = "jobs:subscribe";

export const RESUMES_RUN_CHANNEL = "resumes:run";
export const RESUMES_PREVIEW_CHANNEL = "resumes:preview";
export const RESUMES_EXPORT_PDF_CHANNEL = "resumes:export-pdf";

export const NEEDS_YOU_RUN_CHANNEL = "needs-you:run";
export const NEEDS_YOU_AI_ACCOUNT_CHANNEL = "needs-you:ai-account";
export const NEEDS_YOU_TRIAGE_CHANNEL = "needs-you:triage";

export const TRACKER_RUN_CHANNEL = "tracker:run";
export const TRACKER_EXPORT_CHANNEL = "tracker:export";
export const TRACKER_BOARD_SCHEDULE_CHANNEL = "tracker:board-schedule";
export const TRACKER_REPLY_SCHEDULE_CHANNEL = "tracker:reply-schedule";

export const DAILY_RUN_GET_CHANNEL = "daily-run:get";
export const DAILY_RUN_UPDATE_CHANNEL = "daily-run:update";
export const DAILY_RUN_ACTION_CHANNEL = "daily-run:action";
export const DAILY_RUN_SUBSCRIBE_CHANNEL = "daily-run:subscribe";
export const DAILY_RUN_CHANGED_CHANNEL = "daily-run:changed";

export const AI_SETTINGS_GET_CHANNEL = "ai:get-settings";
export const AI_SETTINGS_UPDATE_CHANNEL = "ai:update-settings";
export const AI_SETTINGS_SAVE_KEY_CHANNEL = "ai:save-api-key";
export const AI_SETTINGS_CLEAR_KEY_CHANNEL = "ai:clear-api-key";
export const AI_SETTINGS_TEST_CONNECTION_CHANNEL = "ai:test-connection";
export const AI_USAGE_SUMMARY_CHANNEL = "ai:usage-summary";
export const AI_USAGE_SEARCH_CHANNEL = "ai:usage-search";
export const AI_SITE_YIELD_METRICS_CHANNEL = "ai:site-yield-metrics";
