import type { JobStage, PaletteJobMatch } from "@nestor/contracts";
import { STAGE_LABEL } from "@renderer/features/job-lists/job-format";
import type { JobFinderGlobalSearchEntry } from "./job-finder-global-search";
import { JOB_FINDER_ROUTE_PATHS, savedJobHref } from "./job-finder-route-hrefs";

/**
 * Every screen, so "set" then Enter opens Settings. The extra words are what
 * a person might type for it.
 */
function screen(
  id: string,
  title: string,
  subtitle: string,
  href: string,
  words: readonly string[],
): JobFinderGlobalSearchEntry {
  return {
    href,
    id: `screen:${id}`,
    kind: "screen",
    metadata: words,
    subtitle,
    title,
  };
}

export const SCREEN_ENTRIES: readonly JobFinderGlobalSearchEntry[] = [
  screen("home", "Home", "Your next step", "/job-finder/home", ["start"]),
  screen(
    "profile",
    "Profile",
    "Experience and documents",
    JOB_FINDER_ROUTE_PATHS.profile,
    ["resume", "experience"],
  ),
  screen(
    "job-sources",
    "Job sites",
    "Profile",
    JOB_FINDER_ROUTE_PATHS.profileSources,
    ["sources", "boards", "feeds"],
  ),
  screen(
    "discovery",
    "Find jobs",
    "Search and triage",
    JOB_FINDER_ROUTE_PATHS.discovery,
    ["discover", "search now"],
  ),
  screen(
    "review-queue",
    "Shortlisted",
    "Resumes and applying",
    JOB_FINDER_ROUTE_PATHS.reviewQueue,
    ["review", "approve"],
  ),
  screen(
    "applications",
    "Applications",
    "Where each application stands",
    JOB_FINDER_ROUTE_PATHS.applications,
    ["tracker", "interviews"],
  ),
  screen(
    "schedule",
    "Schedule",
    "Interviews, assignments and follow-ups",
    JOB_FINDER_ROUTE_PATHS.schedule,
    ["calendar", "assessments", "reminders", "deadlines", "follow ups"],
  ),
  screen(
    "settings",
    "Settings",
    "Applying, AI, appearance",
    JOB_FINDER_ROUTE_PATHS.settings,
    ["preferences", "options"],
  ),
  screen(
    "settings-applying",
    "Applying settings",
    "Settings",
    `${JOB_FINDER_ROUTE_PATHS.settings}#settings-application-authority`,
    ["send for me", "fill in"],
  ),
];

/** Every stage, in the order a person most likely means. */
const SEARCHED_STAGES: readonly JobStage[] = [
  "found",
  "shortlisted",
  "resume",
  "applied",
  "hidden",
];

/**
 * How each application state reads in search, so a stopped, failed, closed
 * or unconfirmed application never reads as its resume's "Approved".
 */
const APPLICATION_STATE_LABEL: Readonly<
  Record<NonNullable<PaletteJobMatch["applicationState"]>, string>
> = {
  queued: "Applying",
  running: "Applying",
  needs_you: "Needs you",
  ready: "Ready to send",
  submitting: "Sending",
  uncertain: "Sent? Check the site",
  checking_receipt: "Checking receipt",
  stopped: "Stopped",
  failed: "Stopped",
  closed: "Closed",
};

/**
 * The saved jobs whose title, company or place match `query`, read from the
 * job store a few per stage, best fit first. Applied jobs are applications.
 * A stage that can't be read leaves the rest and marks the search incomplete.
 */
export async function searchSavedJobs(
  query: string,
  perStage = 8,
): Promise<{
  entries: readonly JobFinderGlobalSearchEntry[];
  incomplete: boolean;
  failed: boolean;
  /** A stage filled its `perStage` rows, so it may hold more matches. */
  limited: boolean;
}> {
  // Blank queries skip the store; punctuation-only queries match literally.
  if (!query.trim())
    return { entries: [], incomplete: false, failed: false, limited: false };
  // Fast single-IPC path: one materialized FTS5 lookup in SQLite covering all
  // stages and active application states in one round-trip.
  if (typeof window.nestor?.jobs?.searchPalette === "function") {
    try {
      const rows = await window.nestor.jobs.searchPalette({
        text: query,
        perStage,
      });
      const entries: JobFinderGlobalSearchEntry[] = rows.map((row) => ({
        href: savedJobHref(row.id, row.stage),
        id: `job:${row.id}`,
        kind: row.stage === "applied" ? "application" : "job",
        metadata: [],
        subtitle: [
          row.company,
          row.location,
          (row.applicationState
            ? APPLICATION_STATE_LABEL[row.applicationState]
            : undefined) ?? STAGE_LABEL[row.stage],
        ]
          .filter(Boolean)
          .join(" · "),
        title: row.title,
      }));
      const perStageRows = new Map<string, number>();
      for (const row of rows)
        perStageRows.set(row.stage, (perStageRows.get(row.stage) ?? 0) + 1);
      return {
        entries,
        incomplete: false,
        failed: false,
        limited: [...perStageRows.values()].some((count) => count >= perStage),
      };
    } catch {
      return { entries: [], incomplete: true, failed: true, limited: false };
    }
  }
  const pages = await Promise.allSettled(
    SEARCHED_STAGES.map((stage) =>
      window.nestor.jobs.run("list_jobs", {
        stage,
        text: query,
        sort: "best_fit",
        limit: perStage,
      }),
    ),
  );
  // An approved job with an application reads as that application stands
  // ("Needs you", "Ready to send", "Applying", "Stopped", "Sent? Check the
  // site"), not as its resume's readiness ("Approved"), so search agrees
  // with Applications.
  const approved = pages.some(
    (page) =>
      page.status === "fulfilled" &&
      page.value.rows.some((row) => row.stage === "resume"),
  );
  const applicationState = new Map<number, string>();
  if (approved) {
    const states = (
      [
        "queued",
        "running",
        "needs_you",
        "ready",
        "submitting",
        "uncertain",
        "stopped",
        "failed",
        "closed",
      ] as const
    ).map((state) => [state, APPLICATION_STATE_LABEL[state]] as const);
    const read = await Promise.all(
      states.map(([state, label]) =>
        window.nestor.jobFinder
          .listApplications({ state, limit: 50 })
          .then((page) => page.rows.map((row) => [row.jobId, label] as const))
          .catch(() => []),
      ),
    );
    for (const [jobId, label] of read.flat())
      applicationState.set(jobId, label);
  }
  const entries = pages.flatMap((page) =>
    page.status === "fulfilled"
      ? page.value.rows.map((row) => ({
          href: savedJobHref(row.id, row.stage),
          id: `job:${row.id}`,
          kind:
            row.stage === "applied"
              ? ("application" as const)
              : ("job" as const),
          metadata: [],
          subtitle: [
            row.company,
            row.location,
            applicationState.get(row.id) ?? STAGE_LABEL[row.stage],
          ]
            .filter(Boolean)
            .join(" · "),
          title: row.title,
        }))
      : [],
  );
  const rejected = pages.filter((page) => page.status === "rejected").length;
  return {
    entries,
    incomplete: rejected > 0,
    failed: rejected === pages.length,
    limited: pages.some(
      (page) =>
        page.status === "fulfilled" && page.value.rows.length >= perStage,
    ),
  };
}
