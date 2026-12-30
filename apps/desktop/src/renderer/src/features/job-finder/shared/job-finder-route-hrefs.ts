import type { JobStage } from "@nestor/contracts";

// Router-owned route paths for the Job Finder surfaces. Render them through
// react-router <Link to> (or navigate()) so every in-app navigation goes
// through the router and stays guarded by the page controller's dirty-state
// blocker; do not render them as raw "#/..." anchor hrefs.
export const JOB_FINDER_ROUTE_PATHS = {
  profile: "/job-finder/profile",
  profileTargetRoles:
    "/job-finder/profile?section=preferences&focus=target-roles",
  profileWorkModes: "/job-finder/profile?section=preferences&focus=work-modes",
  profileSources: "/job-finder/profile?section=sources&focus=job-sources",
  discovery: "/job-finder/discovery",
  reviewQueue: "/job-finder/review-queue",
  applications: "/job-finder/applications",
  schedule: "/job-finder/schedule",
  /** The person's extra application files: a Profile tab, not a destination. */
  profileFiles: "/job-finder/profile?section=files",
  settings: "/job-finder/settings",
} as const;

/** Resolve links from any source using the job's current stage. */
export function savedJobHref(jobId: number, stage: JobStage): string {
  if (stage === "applied")
    return `${JOB_FINDER_ROUTE_PATHS.applications}?jobId=${jobId}`;
  if (stage === "shortlisted" || stage === "resume")
    return `${JOB_FINDER_ROUTE_PATHS.reviewQueue}?jobId=${jobId}`;
  return `${JOB_FINDER_ROUTE_PATHS.discovery}?job=${jobId}`;
}

/** Keep names with historical IDs so the filter still makes sense after Undo. */
export function sourceReviewHref(
  sites: readonly { id: number | string; label: string }[],
): string {
  const query = new URLSearchParams();
  if (!sites.length) query.append("source", "");
  for (const { id, label } of sites) {
    query.append("source", String(id));
    query.append("sourceLabel", label);
  }
  return `${JOB_FINDER_ROUTE_PATHS.discovery}?${query}`;
}

/** The Settings group that owns AI provider, key and behavior (ADR 0025). */
const SETTINGS_AI_BEHAVIOR_ANCHOR_ID = "settings-ai-behavior";
export const JOB_FINDER_SETTINGS_AI_HREF = `${JOB_FINDER_ROUTE_PATHS.settings}#${SETTINGS_AI_BEHAVIOR_ANCHOR_ID}`;

/** Settings › Resumes: the resume level, beside the template and font. */
export const SETTINGS_RESUME_LEVEL_ANCHOR_ID = "settings-resume-level";
export const JOB_FINDER_SETTINGS_RESUME_LEVEL_HREF = `${JOB_FINDER_ROUTE_PATHS.settings}#${SETTINGS_RESUME_LEVEL_ANCHOR_ID}`;

/** The Settings group that owns how picky a search is (ADR 0025). */
export const SETTINGS_AI_JOB_SEARCH_ANCHOR_ID = "settings-ai-job-search";
