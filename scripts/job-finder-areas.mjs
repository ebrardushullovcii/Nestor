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
