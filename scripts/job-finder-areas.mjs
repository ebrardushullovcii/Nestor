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
