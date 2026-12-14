import { RetrySourceInputSchema } from "./source-access";
import {
  PROFILE_COMMANDS,
  type ProfileCommandOutputs,
} from "./profile-commands";
import { z } from "zod";
import type { AppCommandDefinition } from "./app-commands";
import type { DailyRunReport } from "./daily-run";
import { ApplicationWorkStateSchema } from "./applications";

import {
  JobFilterSchema,
  JobIdSchema,
  JobListQuerySchema,
  JobSearchSettingsSchema,
  JobSearchSourceQuerySchema,
  type JobSearchSourcePage,
  MoveJobsInputSchema,
  RescoreSavedInputSchema,
  SelectedFitIdsSchema,
  SelectedFitPreviewSchema,
  type SelectedFitPreview,
  type JobFitHistoryEntry,
  UndoMoveInputSchema,
  type JobChange,
  type JobDetail,
  type JobListPage,
  type JobFitSummary,
  type JobSearchStatus,
  type JobStage,
  type JobStageCounts,
  type MoveJobsResult,
  type RescoreSavedJobsPreview,
  type RescoreSavedJobsResult,
} from "./jobs";

import {
  AddJobSitesInputSchema,
  BatchJobSourceEntrySchema,
  BatchManageJobSourcesInputSchema,
  type BatchManageJobSourcesResult,
  JobSiteListQuerySchema,
  JobSiteYieldQuerySchema,
  type JobSiteYieldPage,
  JobSiteSchema,
  UpdateJobSiteInputSchema,
  SetJobSitesEnabledInputSchema,
  type AddJobSitesResult,
  type JobSite,
  type JobSiteProfileState,
  type JobSitePage,
} from "./job-sites";

const NoInputSchema = z.object({}).strict();

/**
 * Every Job Finder job command: the screens call them over the preload
 * bridge and the side-chat Assistant calls the same ones as tools, so the
 * descriptions are written for both.
 */
export const JOB_COMMANDS = {
  ...PROFILE_COMMANDS,
  list_jobs: {
    effect: "read",
    description:
      "One page of jobs in one stage (found = Find jobs inbox, hidden, shortlisted, resume = ready to apply, applied), with filters, sort, total and stage counts. searchId matches jobs first saved in that search. posted filters the published date by since (inclusive) or before (exclusive), both UTC timestamps, or undated for missing dates. New finds can be older openings. In Found, review=all searches across fit levels, including full descriptions and previous fit explanations. Use changes for revised judgments, new_good for jobs crossing into Good fit, or unconfirmed for jobs whose latest saved fit leaves eligibility unclear, even at a high score. Pass nextCursor back for the next page.",
    input: JobListQuerySchema,
  },
  count_jobs: {
    effect: "read",
    description:
      "Exactly how many jobs match a filter, including saved review. Ordinary filtered list_jobs pages stop counting at 1,000. Use this before a bulk move of every match.",
    input: JobFilterSchema,
  },
  fit_summary: {
    effect: "read",
    description:
      "Reasons found jobs fall below a fit floor. Read only for an empty filtered list.",
    input: z.object({ minFit: z.number().int().min(0).max(100) }).strict(),
  },
  prioritize_fit: {
    effect: "local_write",
    description:
      "Prioritize fit checks for the jobs shown or open in Find jobs, including jobs with an earlier score.",
    input: z.object({ ids: z.array(JobIdSchema).max(200) }).strict(),
  },
  get_job: {
    effect: "read",
    description:
      "One job in full: listing text, salary, every site that lists it, and its fit score with reasons and gaps.",
    input: z.object({ id: JobIdSchema }).strict(),
  },
  stage_counts: {
    effect: "read",
    description: "How many jobs are in each stage.",
    input: NoInputSchema,
  },
  move_jobs: {
    effect: "local_write",
    description:
      "Shortlist, hide or move back to Find jobs: some jobs by id, or every job a filter matches except some. Only jobs in found, hidden or shortlisted move, plus approved jobs moving back to Find jobs, which takes their approval away until undo_move. Returns a moveId for undo_move.",
    input: MoveJobsInputSchema,
  },
  undo_move: {
    effect: "local_write",
    description:
      "Puts the jobs of one move back where each was, unless something moved them since.",
    input: UndoMoveInputSchema,
  },
  list_sites: {
    effect: "read",
    description:
      "One indexed page of the person's job sites, with text and enabled/disabled/attention filters, matching counts and a next cursor. Use filter=enabled for search selection; pass sites:{ids:[...]} to start_search, or sites:{all:true,except:[...]} for all except a few.",
    input: JobSiteListQuerySchema,
  },
  saved_jobs_by_url: {
    effect: "read",
    description:
      "Look up posting URLs across saved jobs from every source. Returns matching URLs and job IDs, including known URL aliases. A missing match can still be the same vacancy at another address.",
    input: z.object({ urls: z.array(JobSiteSchema.shape.url) }).strict(),
  },
  list_source_leads: {
    effect: "read",
    description:
      "Unsaved employer boards from past jobs, excluding disabled sites. Historical evidence only. No current openings verified. Search text across boards, employers and past roles. Ranked by goodFits (saved scores ≥65), then distinct jobs. Pass nextCursor as cursor with the same text.",
    input: JobSiteListQuerySchema.pick({
      text: true,
      cursor: true,
      limit: true,
    }),
  },
  preview_source_lead: {
    effect: "read",
    rendererOnly: true,
    description:
      "Preview published openings on one job site without saving it.",
    input: BatchJobSourceEntrySchema.pick({ url: true }),
  },
  save_source_openings: {
    effect: "local_write",
    description:
      "Save requested openings to Found by board url and exact openingUrls from published rows, inventory cards or posting links. Reads missing details on selected listings only. Reports missing and failed reads separately and preserves existing stages. No site addition, search or application.",
    input: JobSiteSchema.pick({ url: true })
      .extend({ openingUrls: z.array(JobSiteSchema.shape.url).min(1) })
      .strict(),
  },
  list_site_yield: {
    effect: "read",
    description:
      "Compare Profile job sites over windowDays (default 30), including disabled and zero-result sites. Filter by siteIds, text or status, sort by fit65_desc, spend_desc or label. Pass nextCursor as cursor with the same filters. jobsFound counts distinct jobs first saved in the window across all stages, including personal dismissals and excluding known closed listings. fit65Found uses their current saved scores ≥65. Applications count attempted or non-queued records by submission or latest activity in the window, including older jobs. Each site with a sighting gets credit, so totals overlap; jobsOnlyHere and fit65OnlyHere count the jobs no other site listed, the openings that site alone added. Use list_jobs with string sourceIds and get_job to inspect examples.",
    input: JobSiteYieldQuerySchema,
  },
  get_site: {
    effect: "read",
    description:
      "One job site with its address, preferences, health, saved guidance and the latest account and candidate profile report.",
    input: z.object({ id: JobSiteSchema.shape.id }).strict(),
  },
  setup_site_profile: {
    effect: "external",
    description:
      "Set up or update the person's candidate profile on a saved job site using their browser settings, saved facts and original resume. Can sign in or create a website account when requested. Starts work in the browser. Read get_site for the result. This does not apply to a job.",
    input: z.object({ id: JobSiteSchema.shape.id }).strict(),
  },
  stop_site_profile: {
    effect: "external",
    description: "Stop an active job-site profile setup. Changes already saved on the site remain.",
    input: z.object({ id: JobSiteSchema.shape.id }).strict(),
  },
  open_site_profile: {
    effect: "external",
    description: "Open the job site's account or profile page for the person to sign in or review it.",
    input: z.object({ id: JobSiteSchema.shape.id }).strict(),
  },
  review_site_profile: {
    effect: "local_write",
    description: "Mark the specified site profile report reviewed when the person says they reviewed it.",
    input: z.object({ id: JobSiteSchema.shape.id, reportedAt: z.string().datetime() }).strict(),
  },
  add_sites: {
    effect: "local_write",
    description:
      "Adds job-site URLs from pasted text and turns them on. Reports duplicates and invalid entries without changing existing sites.",
    input: AddJobSitesInputSchema,
  },
  match_recommended_sites: {
    effect: "read",
    rendererOnly: true,
    description:
      "Check saved and disabled sites for the recommendations on a card.",
    input: z
      .object({
        urls: z.array(BatchJobSourceEntrySchema.shape.url),
        examples: z.array(JobSiteSchema.shape.url.nullable()).optional(),
      })
      .strict(),
  },
  add_recommended_sites: {
    effect: "local_write",
    rendererOnly: true,
    description: "Save job sites selected from a recommendation or prior jobs.",
    input: z
      .object({
        sources: z.array(BatchJobSourceEntrySchema).min(1),
        fromSavedJobs: z.literal(true).optional(),
        requestSummary: BatchManageJobSourcesInputSchema.shape.requestSummary,
      })
      .strict(),
  },
  update_site: {
    effect: "local_write",
    description:
      "Updates only one site's name, address, enabled state or custom instructions.",
    input: UpdateJobSiteInputSchema,
  },
  remove_site: {
    effect: "local_write",
    description:
      "Removes one job site from the person's list. Saved jobs remain.",
    input: z.object({ id: JobSiteSchema.shape.id }).strict(),
  },
  undo_site_change: {
    effect: "local_write",
    description:
      "Undoes one site change, keeping later edits and saved jobs. Returns changed and skipped counts.",
    input: z.object({ undoId: z.number().int().positive() }).strict(),
  },
  set_sites_enabled: {
    effect: "local_write",
    description:
      "Turns the selected sites on or off, including an entire filtered list except excluded ids. Writes only sites whose enabled state changes.",
    input: SetJobSitesEnabledInputSchema,
  },
  start_search: {
    effect: "external",
    description:
      "Starts a background search of the person's job sites. depth: quick look or thorough; picky: open, balanced or strict; postedWithin: week, month or any; note: anything specific. Jobs appear in found as they are found. Returns at once.",
    input: JobSearchSettingsSchema,
  },
  retry_source: {
    effect: "external",
    description:
      "Retries just one job site after you open it and finish sign-in or verification. Leaves its Needs you item open until the site can actually be read; other sites keep running.",
    input: RetrySourceInputSchema,
  },
  keep_reading: {
    effect: "external",
    description:
      "Reads on where a Quick search stopped early: one job site by id, or with no id every site the last search left with more listings. Those sites get a full read; other sites and the next search's choices are unchanged. Returns at once.",
    input: z.object({ id: z.number().int().positive().optional() }).strict(),
  },
  stop_search: {
    effect: "local_write",
    description: "Stops the running search. Jobs already found stay.",
    input: NoInputSchema,
  },
  retry_fit: {
    effect: "external",
    description:
      "Retries unfinished fit scoring using saved full listings, without reading job sites again. Keeps completed scores and returns at once. Stop search also stops this work.",
    input: NoInputSchema,
  },
  rescore_saved_preview: {
    effect: "read",
    description:
      "Counts non-closed saved jobs in the chosen scope (missing_and_stale, found, or found_and_hidden) and estimates fit batches, token usage, list cost, and OpenCode Go allowance before starting an explicit re-score.",
    input: RescoreSavedInputSchema,
  },
  fit_history: {
    effect: "read",
    description:
      "Previous and new fit judgments for one saved job, most recent first.",
    input: z.object({ id: JobIdSchema }).strict(),
  },
  rescore_selected_preview: {
    effect: "read",
    description:
      "Count open Found jobs selected by ID or filter and exclusions. Returns their frozen IDs and the estimated cost of scoring them again.",
    input: SelectedFitPreviewSchema,
  },
  rescore_selected_jobs: {
    effect: "external",
    description:
      "Request fresh fit judgments for exactly the IDs from rescore_selected_preview that are still open in Found.",
    input: SelectedFitIdsSchema,
  },
  rescore_saved_jobs: {
    effect: "external",
    description:
      "Queues non-closed saved jobs in the chosen scope (missing_and_stale, found, or found_and_hidden) for fit scoring while keeping existing rankings visible until each new judgment arrives. Never includes applied or closed listings. Returns queued count and current status.",
    input: RescoreSavedInputSchema,
  },
  daily_run_report: {
    effect: "read",
    description:
      "Read Daily runs via previousCycleId/nextCycleId. search.added counts new jobs, shortlists can include older ones. preparation (preparationOffset) explains jobs before Apply, missing lacks details. appliedCount means queued. needsYouCount included blocked and uncertain. Page applications via offset. current shows latest outcomes. current.submitted includes cycle.sentCount, confirmedAfterRun (sent during, confirmed later) and sentAfterRun (sent later). Count sends on the send day. attention counts distinct open tasks across pages, shared across forms. Parked means only parked steps. Use cycle.searchId with list_search_sources.",
    input: z
      .object({
        cycleId: z.string().min(1).optional(),
        preparationOffset: z.number().int().nonnegative().optional(),
        state: ApplicationWorkStateSchema.or(z.literal("parked")).optional(),
        offset: z.number().int().nonnegative().default(0),
        limit: z.number().int().positive().default(25),
      })
      .strict(),
  },
  list_search_sources: {
    effect: "read",
    description:
      "Read one search's per-site results. Pass the attached searchId or omit for latest. overview aggregates every matching site before outcome filtering and pagination. outcome added or no_additions splits sites by new jobs. unfinished (partial, failed, stopped) can overlap both. A site with no additions can still have known listings or unfinished coverage. Pass nextCursor as after.",
    input: JobSearchSourceQuerySchema,
  },
  search_status: {
    effect: "read",
    description:
      "The running or last search: its choices, counts and per-site progress.",
    input: NoInputSchema,
  },
} as const satisfies Record<string, AppCommandDefinition>;

export interface SiteChange {
  undoId: number | null;
  undoCount: number;
}

export type JobCommandName = keyof typeof JOB_COMMANDS;

export type JobCommandInput<K extends JobCommandName> = z.input<
  (typeof JOB_COMMANDS)[K]["input"]
>;

export interface JobCommandOutputs extends ProfileCommandOutputs {
  list_jobs: JobListPage;
  count_jobs: { total: number };
  fit_summary: JobFitSummary;
  prioritize_fit: null;
  get_job: JobDetail | null;
  stage_counts: JobStageCounts;
  move_jobs: MoveJobsResult;
  undo_move: MoveJobsResult;
  list_sites: JobSitePage;
  saved_jobs_by_url: { url: string; id: number }[];
  list_source_leads: {
    total: number;
    nextCursor: string | null;
    rows: {
      url: string;
      label: string;
      jobs: number;
      goodFits: number;
      example: {
        jobId: number;
        title: string;
        location: string | null;
        fitScore: number | null;
      };
    }[];
  };
  preview_source_lead: {
    checkedAt: string;
    evidence: "feed" | "page" | null;
    warning: string | null;
    /** Observed records. Only a known empty list has count zero. */
    count: number | null;
    openings: {
      title: string;
      location: string | null;
      url: string | null;
      postedAt: string | null;
      savedJobId: number | null;
      /** An observed card or posting link, separate from the published count. */
      unverified?: boolean;
    }[];
  };
  save_source_openings: {
    saved: { url: string; id: number; stage: JobStage; added: boolean }[];
    missing: string[];
    failed?: { url: string; reason: string }[];
  };
  list_site_yield: JobSiteYieldPage;
  get_site: JobSite | null;
  setup_site_profile: JobSiteProfileState;
  stop_site_profile: boolean;
  open_site_profile: boolean;
  review_site_profile: boolean;
  add_sites: AddJobSitesResult & SiteChange;
  match_recommended_sites: {
    url: string;
    identity: string;
    saved: Pick<JobSite, "id" | "label" | "enabled"> | null;
    savedOpening?: { url: string; id: number };
  }[];
  add_recommended_sites: BatchManageJobSourcesResult & SiteChange;
  update_site: (JobSite & SiteChange) | null;
  remove_site: { removed: boolean } & SiteChange;
  set_sites_enabled: { changed: number } & SiteChange;
  undo_site_change: { changed: number; skipped: number };
  start_search: JobSearchStatus;
  retry_source: JobSearchStatus;
  keep_reading: JobSearchStatus;
  stop_search: JobSearchStatus;
  retry_fit: JobSearchStatus;
  rescore_saved_preview: RescoreSavedJobsPreview;
  fit_history: JobFitHistoryEntry[];
  rescore_selected_preview: SelectedFitPreview;
  rescore_selected_jobs: RescoreSavedJobsResult;
  rescore_saved_jobs: RescoreSavedJobsResult;
  search_status: JobSearchStatus;
  daily_run_report: DailyRunReport | null;
  list_search_sources: JobSearchSourcePage;
}

export type JobCommandOutput<K extends JobCommandName> = JobCommandOutputs[K];

export {
  JOBS_CHANGED_CHANNEL,
  JOBS_RUN_CHANNEL,
  JOBS_SEARCH_PALETTE_CHANNEL,
  JOBS_SEARCH_STATUS_CHANNEL,
  JOBS_SUBSCRIBE_CHANNEL,
} from "./ipc-channels";

/** One lightweight saved-job match returned to the workspace search palette. */
export interface PaletteJobMatch {
  id: number;
  stage: JobStage;
  title: string;
  company: string;
  location: string;
  /** Active application state for `resume`-stage rows (`queued` | `running` | `needs_you` | `ready`), if any. */
  applicationState: "queued" | "running" | "needs_you" | "ready" | null;
}

/** The renderer's typed bridge to the job commands. */
export interface DesktopJobsBridge {
  run<K extends JobCommandName>(
    name: K,
    input: JobCommandInput<K>,
  ): Promise<JobCommandOutput<K>>;
  searchPalette?(input: {
    text: string;
    perStage?: number;
  }): Promise<PaletteJobMatch[]>;
  onChange(listener: (change: JobChange) => void): () => void;
  onSearchStatus(listener: (status: JobSearchStatus) => void): () => void;
}
