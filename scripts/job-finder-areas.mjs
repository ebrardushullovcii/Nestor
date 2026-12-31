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
  applications: ["application-detail", "lists", "replies"],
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
  shortlisted: [
    "list",
    "apply",
    "job",
    "resume",
    "editor",
    "changes",
    "cover-letter",
  ],
  "needs-you": [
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
    "basics",
    "background",
    "preferences",
    "files",
    "resume",
    "sites",
    "setup",
    "editing",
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
  "job-search": [],
  "job-sites": ["applying", "job-search", "matching"],
  // The person: their resume file, their profile, a resume per job.
  "resume-import": [],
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
