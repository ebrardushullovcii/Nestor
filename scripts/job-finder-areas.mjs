/**
 * Job Finder's folders in the renderer (docs/ARCHITECTURE.md, "Renderer
 * features") and the other folders each may use. Every folder may use
 * `shared`. Nothing here may be reached in a circle, and no screen reaches
 * into another screen: what two of them need goes to `shared`, `lists` or
 * `application-detail`.
 */
export const JOB_FINDER_AREAS = {
  // What every screen builds on.
  shared: [],
  lists: [],
  "application-detail": ["lists"],
  replies: ["application-detail"],
  "job-sites": ["lists"],
  // Screens.
  home: ["application-detail", "lists", "replies"],
  "find-jobs": ["job-sites", "lists"],
  shortlisted: ["application-detail", "lists"],
  applications: [
    "admission",
    "attempts",
    "posting-review",
    "results",
    "send-evidence",
    "application-detail",
    "lists",
    "replies",
  ],
  "needs-you": ["application-detail", "lists"],
  schedule: ["application-detail", "lists"],
  settings: ["lists"],
  profile: ["job-sites", "lists", "needs-you", "settings"],
  setup: ["job-sites", "lists", "profile", "settings"],
  // Around the screens.
  assistant: ["job-sites", "needs-you"],
  browser: ["application-detail", "job-sites"],
  activity: ["application-detail"],
  search: ["lists"],
  shell: ["activity", "assistant", "browser", "search"],
};

/**
 * The biggest screens keep the screen itself at the top of their folder and
 * the rest in these smaller folders, by what the person is doing.
 */
export const JOB_FINDER_AREA_PARTS = {
  schedule: ["agenda", "editing"],
  home: ["queue", "progress"],
  browser: ["account", "controls"],
  applications: ["board", "list"],
  setup: ["import-review", "step-editor", "drafts"],
  "job-sites": ["openings", "accounts", "leads", "details", "site-list"],
  lists: ["rows", "windowing", "detail", "selection", "status"],
  assistant: ["sources", "answers", "conversation", "composer", "parts"],
  settings: ["ai", "browser", "applying", "workflow", "sections"],
  "find-jobs": ["daily", "detail", "search", "fit", "results"],
  shared: ["fields", "notices", "layout", "resume", "navigation", "tools"],
  "application-detail": [
    "actions",
    "record",
    "timeline",
    "handoff",
    "documents",
    "tracking",
  ],
  shortlisted: [
    "editor/entries",
    "editor/persistence",
    "apply/batch",
    "apply/approval",
    "apply/employer",
    "changes/diff",
    "changes/review",
    "resume/loading",
    "resume/controls",
    "resume/notices",
    "list",
    "apply",
    "job",
    "resume",
    "editor",
    "changes",
    "cover-letter",
  ],
  "needs-you": [
    "list/rows",
    "list/detail",
    "workbench/cards",
    "workbench/selection",
    "answers/shared-answers",
    "answers/role-answers",
    "answers/fields",
    "list",
    "workbench",
    "answers",
    "task",
    "browser-steps",
    "sends",
    "progress",
    "profile-answers",
  ],
  profile: [
    "setup/review",
    "resume/suggestions",
    "background/records",
    "background/proof",
    "editing/drafts",
    "editing/review",
    "editing/fields",
    "basics",
    "background",
    "preferences",
    "files",
    "resume",
    "sites",
    "setup",
    "editing",
    "workspace",
  ],
};

/**
 * The package behind the screens (packages/job-finder/src), by job. The same
 * rules: every folder may use `shared`, and nothing may be reached in a circle.
 */
export const JOB_FINDER_CORE_AREAS = {
  // What every job builds on.
  shared: [],
  // Finding jobs and judging them.
  matching: [],
  "job-search": ["fit-recovery", "inventory"],
  "job-sites": ["applying", "job-search", "matching"],
  // The person: their resume file, their profile, a resume per job.
  "resume-import": ["record-identity"],
  profile: ["job-sites", "resume-import"],
  resumes: ["job-search", "resume-import"],
  // Applying and what comes back.
  applying: ["resumes"],
  applications: ["applying", "job-search", "job-sites", "resumes"],
  replies: ["applying"],
  "daily-run": ["job-search", "resumes"],
  // The assistant works with all of them.
  assistant: ["applications", "job-sites", "matching", "profile", "resumes"],
};

/**
 * The folders of the saved data (`packages/db/src/job-store`). Every folder
 * may use `shared`; each only uses folders above it in this list, except
 * `schema`, which opens and migrates the file for all of them.
 */
export const JOB_STORE_AREAS = {
  // What every folder builds on.
  shared: [],
  documents: [],
  // Telling postings, employers and addresses apart; what was sent to them.
  postings: [],
  sends: ["postings"],
  status: ["sends"],
  fit: ["sends"],
  // The saved jobs and where they are looked for.
  jobs: ["fit", "postings", "sends", "status"],
  "job-sites": [],
  // The person: their profile, a resume per job, what only they can answer.
  resumes: ["documents", "fit", "jobs", "status"],
  profile: ["documents"],
  "needs-you": ["fit", "job-sites", "postings", "profile", "status"],
  "profile-workspace": ["documents", "needs-you", "profile"],
  // Applying and what comes back.
  tracker: ["fit", "job-sites", "jobs", "sends", "status"],
  applications: [
    "documents",
    "fit",
    "jobs",
    "needs-you",
    "postings",
    "profile",
    "resumes",
    "sends",
    "status",
    "tracker",
  ],
  "daily-run": ["fit", "resumes", "sends"],
  ai: [],
  overview: ["jobs", "needs-you", "resumes", "status", "tracker"],
  schema: [
    "ai",
    "applications",
    "daily-run",
    "documents",
    "fit",
    "job-sites",
    "jobs",
    "needs-you",
    "postings",
    "profile",
    "profile-workspace",
    "sends",
    "status",
    "tracker",
  ],
};

/**
 * Driving a web page (`packages/browser-runtime/src`), from the page's plain
 * facts at the top to the two browsers that use everything below them.
 */
export const BROWSER_RUNTIME_AREAS = {
  // What every folder builds on.
  shared: [],
  pacing: [],
  // Reading a page, its requests, its controls and its file fields.
  page: ["pacing"],
  "prepare-only": [],
  requests: ["page", "prepare-only"],
  controls: ["pacing", "page"],
  attachments: ["controls", "page", "requests"],
  // Working on an application's page.
  "task-tabs": ["page"],
  accounts: ["prepare-only", "task-tabs"],
  "page-mechanics": [
    "accounts",
    "attachments",
    "controls",
    "pacing",
    "page",
    "prepare-only",
    "requests",
  ],
  "apply-page": [
    "accounts",
    "attachments",
    "page",
    "page-mechanics",
    "prepare-only",
    "requests",
    "task-tabs",
  ],
  "prepared-form": ["pacing", "page", "prepare-only"],
  sending: [
    "apply-page",
    "controls",
    "pacing",
    "page",
    "page-mechanics",
    "requests",
    "task-tabs",
  ],
  // The browsers: Nestor's own, the person's own, and a made-up one.
  runtime: [
    "accounts",
    "apply-page",
    "pacing",
    "page",
    "page-mechanics",
    "prepare-only",
    "prepared-form",
    "sending",
    "task-tabs",
  ],
  companion: [
    "controls",
    "page",
    "page-mechanics",
    "requests",
    "runtime",
    "sending",
  ],
  catalog: ["page"],
};

/** The app's browser window (`apps/desktop/src/main/services/browser`). */
export const DESKTOP_BROWSER_AREAS = {
  identity: [],
  "cdp-bridge": [],
  passwords: [],
  embedded: ["cdp-bridge", "identity", "passwords"],
  activity: ["embedded", "embedded-browser"],
  "profile-import": ["embedded-browser", "passwords"],
  companion: [],
};

/**
 * The AI at work in a browser (`packages/browser-agent/src`): reading a page,
 * the tools the model gets for it, and the jobs it does with them.
 */
export const BROWSER_AGENT_AREAS = {
  // What a page looks like, and the model's side of a conversation.
  page: [],
  agent: ["page"],
  "page-tools": ["page"],
  // The jobs: learning a site, finding jobs, applying, reading replies.
  "site-profile": ["agent", "page", "page-tools"],
  search: ["agent", "page", "page-tools"],
  apply: ["agent", "page", "page-tools", "site-profile"],
  replies: ["agent", "page", "page-tools"],
};

/** Smaller folders within the package behind the screens. */
export const JOB_FINDER_CORE_PARTS = {
  resumes: [
    "comparison",
    "content",
    "documents",
    "editing",
    "review",
    "writing",
  ],
  "resume-import": [
    "record-identity",
    "adjudication",
    "applying",
    "benchmark",
    "field-evidence",
    "reading",
    "saved-profile",
    "workflow",
  ],
  profile: ["editing", "settings", "setup-review"],
  "job-sites": [
    "debugging",
    "instructions",
    "openings",
    "probing",
    "public-feeds",
    "route-evidence",
  ],
  "job-search": [
    "fit-recovery",
    "inventory",
    "discovery",
    "fit-queue",
    "known-postings",
    "posting-reads",
    "run",
  ],
  "daily-run": ["cycle", "lifecycle", "resume-wave", "search"],
  assistant: [
    "actions",
    "run-progress",
    "scripted-model",
    "session-state",
    "tools/browser",
    "tools/job-sources",
    "tools/profile",
    "tools/workspace",
    "turns",
  ],
  applying: ["documents", "preparation", "review", "sending"],
  applications: [
    "admission",
    "attempts",
    "posting-review",
    "results",
    "send-evidence",
    "page-handoffs",
    "preparation",
    "queue",
    "receipts",
    "run",
    "send-records",
  ],
};
