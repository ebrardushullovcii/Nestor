import { JobSiteSelectionSchema } from "./job-sites";
import { z } from "zod";
import { IsoDateTimeSchema, WorkModeSchema, type WorkMode } from "./base";
import { JOB_FIT_BANDS } from "./plain-values";

/** The short fit reason's length the fit model aims for, in characters: a narrow row's room. Longer ones are kept; the row fits them. */
export const FIT_SHORT_MAX = 32;

/**
 * Where a job is in the person's hunt. Every job has exactly one stage, kept
 * in one indexed column, so each screen lists and counts its own stage:
 *
 * - `found`: a search found it and nobody has decided yet (Find jobs)
 * - `hidden`: the person hid it, or retention/closure/eligibility did;
 *   age-owned hides return automatically when the date range includes them,
 *   and eligibility-owned hides return automatically when a later rescore
 *   clears the block
 * - `shortlisted`: picked; its resume is being written or reviewed
 * - `resume`: its resume is approved and Apply can take it
 * - `applied`: the application went out (Applications)
 */
export const jobStageValues = [
  "found",
  "hidden",
  "shortlisted",
  "resume",
  "applied",
] as const;
export const JobStageSchema = z.enum(jobStageValues);
export type JobStage = z.infer<typeof JobStageSchema>;

/** The stages a person moves jobs between while triaging Find jobs. */
export const triageStageValues = ["found", "hidden", "shortlisted"] as const;
export const TriageStageSchema = z.enum(triageStageValues);
export type TriageStage = z.infer<typeof TriageStageSchema>;

/** Who placed a job in `hidden`. */
export const jobHideOwnerValues = [
  "person",
  "age_retention",
  "closed_listing",
  "ineligible_listing",
] as const;
export const JobHideOwnerSchema = z.enum(jobHideOwnerValues);
export type JobHideOwner = z.infer<typeof JobHideOwnerSchema>;

export const JobStageCountsSchema = z.object({
  found: z.number().int().nonnegative(),
  hidden: z.number().int().nonnegative(),
  shortlisted: z.number().int().nonnegative(),
  /**
   * Subset of `shortlisted` not already handed off to Apply (queued, running,
   * held in Needs you, ready to send, waiting on AI access, awaiting a receipt
   * check / uncertain send, or closed), keeping unapproved Aggressive resumes
   * awaiting approval. Omitted when equal to `shortlisted`.
   */
  shortlistedToReview: z.number().int().nonnegative().optional(),
  resume: z.number().int().nonnegative(),
  applied: z.number().int().nonnegative(),
  /**
   * Every sent application, archived ones included, by the status rule:
   * the sidebar's "sent" and Home's "sent in all". Omitted when equal to
   * `applied`, which it is unless the stage and the application drifted.
   */
  sentInAll: z.number().int().nonnegative().optional(),
  /**
   * Open dated interviews, assessments and reminders on active applications
   * that have not passed yet (an interview counts while it is likely still
   * going on, an hour after it starts): Schedule's upcoming dated rows.
   * Named before it covered every day ahead. Omitted when 0.
   */
  scheduleThisWeek: z.number().int().nonnegative().optional(),
});
export type JobStageCounts = z.infer<typeof JobStageCountsSchema>;

/**
 * `best_fit`: highest fit first, unscored last. `newest`: most recently found.
 * `posted`: most recently posted, unknown dates last. `recent`: most recently
 * moved into its stage (what you just hid or shortlisted comes first).
 */
export const jobSortValues = [
  "best_fit",
  "newest",
  "posted",
  "recent",
] as const;
export const JobSortSchema = z.enum(jobSortValues);
export type JobSort = z.infer<typeof JobSortSchema>;

/** A job's id in the store: a small positive integer. */
export const JobIdSchema = z.number().int().positive();

export const SavedJobReviewSchema = z.enum([
  "all",
  "changes",
  "new_good",
  "unconfirmed",
]);
export type SavedJobReview = z.infer<typeof SavedJobReviewSchema>;

export const ShortlistStatusSchema = z.enum([
  "can_apply", "apply_now", "needs_approval", "approved_ready", "resume_ready", "on_demand", "ready", "needs_you", "uncertain",
  "applying", "checking_receipt", "apply_paused", "apply_failed", "not_sent", "stopped", "writing", "paused", "waiting",
  "ai_access", "write_failed", "unverified", "place", "person_exclusion", "mismatch", "closed", "not_a_listing",
]);
export type ShortlistStatus = z.infer<typeof ShortlistStatusSchema>;

/** Which jobs of one stage a list shows. Review adds a local full-text scan. */
export const JobFilterSchema = z
  .object({
    stage: JobStageSchema,
    /** Only jobs this search found first. */
    searchId: z.string().min(1).max(200).nullable().default(null),
    /** An exact publication date boundary shared by pages, counts and bulk actions.
     * A discovery timestamp is never substituted for a missing posting date. */
    posted: z
      .union([
        z.literal("undated"),
        z.object({ since: IsoDateTimeSchema }).strict(),
        z.object({ before: IsoDateTimeSchema }).strict(),
      ])
      .optional(),
    /** Any recorded sighting on these sources. An empty selection matches nothing. */
    sourceIds: z.array(z.string().min(1)).optional(),
    /** Only assessed jobs scored at least this fit. */
    minFit: z.number().int().min(0).max(100).nullable().default(null),
    /** Review also searches saved descriptions and current and earlier fit explanations. */
    review: SavedJobReviewSchema.optional(),
    /** Current Shortlisted work, shared by the list and actions across pages. */
    shortlistStatus: ShortlistStatusSchema.optional(),
    /** Exact case-insensitive employer filter, shared by pages, counts and bulk actions. */
    company: z.string().max(200).nullable().optional(),
    text: z.string().max(200).default(""),
    /** Any of these work modes; empty means all. */
    workModes: z.array(WorkModeSchema).max(4).default([]),
  })
  .strict();
export type JobFilter = z.infer<typeof JobFilterSchema>;
export type JobFilterInput = z.input<typeof JobFilterSchema>;

export const JobListQuerySchema = JobFilterSchema.extend({
  sort: JobSortSchema.default("best_fit"),
  /** Put a directly opened job first if it matches. Pass the same id on later pages. */
  firstJobId: JobIdSchema.optional(),
  /** Opaque position from the previous page's `nextCursor`. */
  cursor: z.string().max(400).nullable().default(null),
  limit: z.number().int().min(1).max(200).default(50),
}).strict();
export type JobListQuery = z.infer<typeof JobListQuerySchema>;
export type JobListQueryInput = z.input<typeof JobListQuerySchema>;

/** One list row: only what a list shows. */
export const JobRowSchema = z.object({
  id: JobIdSchema,
  stage: JobStageSchema,
  stageChangedAt: z.string(),
  /** Why the app put it in this stage, e.g. why a search hid it. */
  stageNote: z.string().nullable(),
  /** Who hid the job when it is in `hidden`; omitted when not hidden. */
  hideOwner: JobHideOwnerSchema.nullable().optional(),
  title: z.string(),
  company: z.string(),
  location: z.string(),
  workModes: z.array(WorkModeSchema),
  salaryText: z.string().nullable(),
  /** 0–100, or null until the job is scored. */
  fitScore: z.number().int().min(0).max(100).nullable(),
  /** One line on why it fits or not. */
  fitSummary: z.string().nullable(),
  /**
   * The same reason in a few words, comparison kept ("Less frontend than
   * you want"), for a row with no room for the line; null where the fit
   * step wrote none (older rows), which then cut the line with "…".
   */
  fitShort: z.string().nullable().optional(),
  /** The latest model assessment explicitly leaves eligibility unresolved. */
  eligibilityUnconfirmed: z.boolean().optional(),
  /** Weekly employer slots used, including applications in flight.
   * Applies to bulk applications and Daily, never individual Apply. */
  employerPacing: z.object({
    used: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
  }).optional(),
  /** The stored score predates the current listing or fit context. */
  fitStale: z.boolean().optional(),
  /** Previous distinct score, only in saved-job review. */
  previousFitScore: z.number().int().min(0).max(100).optional(),
  postedAt: z.string().nullable(),
  foundAt: z.string(),
  /** The search that found it first. */
  searchId: z.string().nullable(),
  /** The site it was first found on. */
  sourceLabel: z.string(),
  /** How many sites list it. */
  sourceCount: z.number().int().positive(),
  /** Names from matching sightings, including those after first discovery. */
  matchingSourceLabels: z.array(z.string()).optional(),
});
export type JobRow = z.infer<typeof JobRowSchema>;

export const JobListPageSchema = z.object({
  rows: z.array(JobRowSchema),
  nextCursor: z.string().nullable(),
  /** Exact for a stage or saved-job review. Other filtered lists count up to `JOB_TOTAL_CAP`. */
  total: z.number().int().nonnegative(),
  totalCapped: z.boolean(),
  /**
   * With a fit floor: scored jobs under it that the rest of the filter keeps,
   * counted up to `JOB_TOTAL_CAP`. Null without a floor.
   */
  belowFloor: z.number().int().nonnegative().nullable(),
  belowFloorCapped: z.boolean(),
  counts: JobStageCountsSchema,
});
export type JobListPage = z.infer<typeof JobListPageSchema>;

/** Ordinary filtered pages stop counting here. Saved review returns exact totals. */
export const JOB_TOTAL_CAP = 1000;

export const JobFitSchema = z.object({
  /** {@link JobRow.fitShort}: the summary in a few words. */
  short: z.string().optional(),
  inputFingerprint: z.string().optional(),
  contextFingerprint: z.string().optional(),
  /**
   * The fit rubric's version that made this judgment, so scores from
   * different rubrics are never compared as one scale. Absent on judgments
   * saved before it was kept.
   */
  scorerVersion: z.number().int().positive().optional(),
  limit: z
    .object({
      kind: z.enum([
        "eligibility",
        "eligibility_unconfirmed",
        "preferences",
        "role",
      ]),
      countries: z.array(z.string()),
    })
    .optional(),
  score: z.number().int().min(0).max(100),
  /**
   * The Fit model's own conclusion that this vacancy no longer accepts
   * applications. Saving it retires a `found` job as a closed listing.
   */
  closed: z.boolean().optional(),
  summary: z.string(),
  reasons: z.array(z.string()),
  gaps: z.array(z.string()),
  scoredAt: z.string(),
  role: z
    .object({ assessment: z.string(), explanation: z.string() })
    .optional(),
  preferences: z
    .object({ assessment: z.string(), explanation: z.string() })
    .optional(),
  coverage: z
    .object({ assessment: z.string(), explanation: z.string() })
    .optional(),
  /**
   * The model's interpretation. Keep its citation distinct from observed fields.
   * Saving `assessment: "blocked"` retires an unlocked `found` job into `hidden`
   * under `hideOwner: "ineligible_listing"`, and a later non-blocked rescore
   * restores it back to `found`.
   */
  eligibility: z
    .object({
      assessment: z.enum(["compatible", "review", "blocked"]),
      explanation: z.string(),
      quote: z.string(),
      kind: z.string(),
      countries: z.array(z.string()),
    })
    .optional(),
});
export type JobFit = z.infer<typeof JobFitSchema>;

export const JobFitHistoryEntrySchema = z.object({
  jobId: JobIdSchema,
  before: JobFitSchema,
  after: JobFitSchema,
});
export type JobFitHistoryEntry = z.infer<typeof JobFitHistoryEntrySchema>;

export const JobSightingSchema = z.object({
  sourceId: z.string(),
  sourceLabel: z.string(),
  url: z.string(),
  applyUrl: z.string().nullable(),
  seenAt: z.string(),
});
export type JobSighting = z.infer<typeof JobSightingSchema>;

/** The employer's own words about where this role can be done. */
export const EmployerPageLocationEvidenceSchema = z.object({
  pageUrl: z.string(),
  quote: z.string().min(1),
  /** Personal comparison kept separate from the employer's exact words. */
  eligibilityNote: z.string().trim().min(1).optional(),
  /** Optional concise normalized location label (e.g. "Remote, United Kingdom"). */
  location: z.string().min(1).optional(),
});
export type EmployerPageLocationEvidence = z.infer<
  typeof EmployerPageLocationEvidenceSchema
>;

const PostingDateQuoteSchema = z.object({
  text: z.string(),
  observedAt: IsoDateTimeSchema,
});

/** Authored labels are relative to the observation, never the current clock. */
export const PostingDateEvidenceSchema = z.object({
  card: PostingDateQuoteSchema.optional(),
  detail: PostingDateQuoteSchema.optional(),
});

export const SourcePostingDateSchema = z.object({
  sourceKind: z.enum(["employer_ats", "employer_direct", "board"]),
  sourceId: z.string(),
  sourceLabel: z.string(),
  url: z.string(),
  postedAt: IsoDateTimeSchema,
});
export type SourcePostingDate = z.infer<typeof SourcePostingDateSchema>;

export const AtsAvailabilityEvidenceSchema = z.object({
  provider: z.string(),
  requestedUrl: z.string(),
  observedUrl: z.string(),
  observedAt: IsoDateTimeSchema,
  reason: z.enum(["http_not_found", "not_listed"]),
  status: z.number().int().optional(),
  detail: z.string(),
});
export type AtsAvailabilityEvidence = z.infer<
  typeof AtsAvailabilityEvidenceSchema
>;

export const ApplyLinkRedirectEvidenceSchema = z.object({
  requestedUrl: z.string(),
  landedUrl: z.string(),
  observedAt: IsoDateTimeSchema,
  differentHost: z.boolean(),
  genericOrNonPosting: z.boolean(),
});
export type ApplyLinkRedirectEvidence = z.infer<
  typeof ApplyLinkRedirectEvidenceSchema
>;

export const ActiveFeedEvidenceSchema = z.object({
  sourceId: z.string(),
  sourceLabel: z.string(),
  lastSeenAt: IsoDateTimeSchema,
  lastCompleteReadAt: IsoDateTimeSchema,
  absentFromLatestCompleteRead: z.boolean(),
});
export type ActiveFeedEvidence = z.infer<typeof ActiveFeedEvidenceSchema>;

/** Listing facts a screen shows in detail and the resume writer reads. */
export const JobListingFactsSchema = z.object({
  /** A successful read of this posting body, rather than a results card. */
  fullListingRead: z.boolean().optional(),
  /** The board apply URL whose landing was established, or null after a failed lookup. */
  applyLinkFollowedUrl: z.string().nullable().optional(),
  /** Factual redirect observation when following an apply link landed on a different host or generic index. */
  applyLinkRedirectEvidence: ApplyLinkRedirectEvidenceSchema.optional(),
  /** Original board listing location retained when employerPageLocation updates jobs.location. */
  listingLocation: z.string().optional(),
  /** Evidence from the vacancy's results card before a detail page was read. */
  listingCardText: z.string().optional(),
  postingDateEvidence: PostingDateEvidenceSchema.optional(),
  /** Observed publication dates preserved per source (employer ATS vs direct vs board). */
  sourcePostingDates: z.array(SourcePostingDateSchema).optional(),
  /** Typed observation when the employer's structured ATS endpoint reported this posting unavailable. */
  atsAvailabilityEvidence: AtsAvailabilityEvidenceSchema.optional(),
  /** Factual sighting evidence from complete active-only ATS feed reads. */
  activeFeedEvidence: ActiveFeedEvidenceSchema.optional(),
  /** Direct posting read through a listing's apply link. Only role-specific
   * location fields belong in jobLocations. Offices stay under metadata. */
  employerPosting: z
    .object({
      pageUrl: z.string(),
      title: z.string(),
      jobLocations: z.array(z.string()),
      company: z.string().optional(),
      sourceJobId: z.string().optional(),
      locationDetails: z.array(z.string()).optional(),
      workModes: z.array(WorkModeSchema).optional(),
      employmentType: z.string().optional(),
      salaryText: z.string().optional(),
      postedAt: z.string().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  employerPageLocation: EmployerPageLocationEvidenceSchema.optional(),
  keySkills: z.array(z.string()).default([]),
  responsibilities: z.array(z.string()).default([]),
  minimumQualifications: z.array(z.string()).default([]),
  preferredQualifications: z.array(z.string()).default([]),
  benefits: z.array(z.string()).default([]),
  department: z.string().nullable().default(null),
  team: z.string().nullable().default(null),
  employerDomain: z.string().nullable().default(null),
  atsProvider: z.string().nullable().default(null),
});
export type JobListingFacts = z.infer<typeof JobListingFactsSchema>;
export type JobListingFactsInput = z.input<typeof JobListingFactsSchema>;

/**
 * An application the mailbox shows was sent outside this copy of Nestor: on
 * another computer, or by the person on the employer's site. Only the employer,
 * the role and the day are kept, never mail text, subjects or addresses.
 */
export const EarlierApplicationSchema = z
  .object({
    company: z.string().trim().min(1).max(200),
    /** Null when the mail does not name the role. */
    title: z.string().trim().min(1).max(300).nullable().default(null),
    /** The day the receipt arrived, YYYY-MM-DD. */
    appliedOn: z.string().date(),
  })
  .strict();
export type EarlierApplication = z.infer<typeof EarlierApplicationSchema>;

/** Days, YYYY-MM-DD, both included. */
export interface MailDateRange {
  from: string;
  to: string;
}

export const JobDetailSchema = JobRowSchema.extend({
  url: z.string(),
  applyUrl: z.string().nullable(),
  seenAt: z.string(),
  description: z.string(),
  summary: z.string().nullable(),
  seniority: z.string().nullable(),
  employmentType: z.string().nullable(),
  salary: z
    .object({
      min: z.number().nullable(),
      max: z.number().nullable(),
      currency: z.string().nullable(),
    })
    .nullable(),
  facts: JobListingFactsSchema,
  fit: JobFitSchema.nullable(),
  /** True when the person explicitly requested a fresh Fit judgment even if inputs match. */
  fitForceRescore: z.boolean().optional(),
  sightings: z.array(JobSightingSchema),
  /**
   * Other saved postings indexed under this employer and title, or whose
   * listing on the same board carries this listing's posting number, across
   * all stages.
   */
  relatedPostings: z
    .array(
      JobRowSchema.pick({
        id: true,
        title: true,
        company: true,
        location: true,
        stage: true,
        fitScore: true,
      }).extend({
        url: z.string(),
        /** The board posting number both listings' addresses carry. */
        sharedPostingNumber: z.string().optional(),
      }),
    )
    .optional(),
  /** Applications to this employer sent outside this copy of Nestor, from the mailbox. */
  earlierApplications: z.array(EarlierApplicationSchema).optional(),
});
export type JobDetail = z.infer<typeof JobDetailSchema>;

/** Whether an address is a web page a browser tab opens (http or https). */
export function isWebPageUrl(value: string | null | undefined): boolean {
  if (!value) return false;
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/**
 * The page an application opens on: its apply link when that is a web page,
 * otherwise the listing. An apply link can be an email address (mailto:),
 * which no tab opens; the listing shows it, and the run is told it as a fact.
 */
export function applicationPageUrl(job: {
  url: string;
  applyUrl: string | null;
}): string {
  return job.applyUrl && isWebPageUrl(job.applyUrl) ? job.applyUrl : job.url;
}

/** Some jobs by id, or every job a filter matches except a few. */
export const JobSelectionSchema = z.union([
  z.object({ ids: z.array(JobIdSchema).min(1).max(5000) }).strict(),
  z
    .object({
      filter: JobFilterSchema,
      except: z.array(JobIdSchema).max(5000).default([]),
    })
    .strict(),
]);
export type JobSelection = z.infer<typeof JobSelectionSchema>;
export type JobSelectionInput = z.input<typeof JobSelectionSchema>;

export const MoveJobsInputSchema = z
  .object({ selection: JobSelectionSchema, to: TriageStageSchema })
  .strict();
export type MoveJobsInput = z.infer<typeof MoveJobsInputSchema>;
export type MoveJobsInputValue = z.input<typeof MoveJobsInputSchema>;

export const UndoMoveInputSchema = z
  .object({ moveId: z.number().int().positive() })
  .strict();
export type UndoMoveInput = z.infer<typeof UndoMoveInputSchema>;

export const MoveJobsResultSchema = z.object({
  /** Pass to undo; null when nothing moved. */
  moveId: z.number().int().positive().nullable(),
  moved: z.number().int().nonnegative(),
  counts: JobStageCountsSchema,
});
export type MoveJobsResult = z.infer<typeof MoveJobsResultSchema>;

/**
 * Sent after every write so a screen refreshes only when it shows one of
 * these stages. `ids` names the jobs when there are few; null means many.
 * `application_progress` refreshes live Apply labels for those jobs only.
 * It has no stages because the queue and saved job data did not change.
 * `ai_account` says the AI account started or stopped refusing calls: it
 * touches no job, and Needs you, its count and Home read it again.
 */
export const JobChangeSchema = z.object({
  cause: z.enum([
    "found",
    "fit",
    "move",
    "undo",
    "stage",
    "application",
    "application_progress",
    "application_fit",
    "tracker",
    "resume",
    "sites",
    "profile",
    "profile_activity",
    "saved_answers",
    "settings",
    "ai_account",
  ]),
  /** Send state or receipt timing changed. Refresh the tracker and running count together. */
  deliveryChanged: z.literal(true).optional(),
  stages: z.array(JobStageSchema),
  ids: z.array(JobIdSchema).nullable(),
  searchId: z.string().nullable(),
});
export type JobChange = z.infer<typeof JobChangeSchema>;

/** One job as a search found it on one site, before it is merged. */
export interface FoundJob {
  /** The exact source card whose complete read produced these facts. */
  listingCardEvidence?: { url: string; sourceId: string; fingerprint: string };
  title: string;
  company: string;
  location: string;
  workModes: readonly WorkMode[];
  /** The listing page on the site where it was found. */
  url: string;
  /** Other listing URLs that resolved to this vacancy (e.g. a card URL that redirected here). */
  alternateUrls?: readonly string[];
  applyUrl: string | null;
  /** The job site (source) it was found on. */
  sourceId: string;
  sourceLabel: string;
  /** The site's own id for the listing, when it shows one. */
  sourceJobId: string | null;
  postedAt: string | null;
  salaryText: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  seniority: string | null;
  employmentType: string | null;
  summary: string | null;
  description: string;
  facts?: JobListingFactsInput;
  /** Set when the search decided not to keep it: saved hidden, with this reason. */
  hiddenReason?: string;
  hideOwner?: JobHideOwner;
}

export interface SaveFoundJobsResult {
  /** New jobs, in input order. They start in `found`. */
  added: number[];
  /** New jobs the search did not keep; saved hidden with their reason. */
  hidden: number[];
  /** Jobs already saved that this batch saw again. Their stage is kept. */
  merged: number[];
  /** Merged jobs whose first discovery predates this search. */
  alreadySaved?: number[];
  /** The saved job for each input job, in input order. */
  ids: number[];
}

export interface JobFitUpdate extends Omit<JobFit, "scoredAt"> {
  id: number;
  scoredAt?: string;
}

/**
 * The few choices made before each search. `depth`: how long each site gets
 * (quick look or full search). `picky`: how close a fit the search looks for
 * and the list shows first. `postedWithin`: what to keep by listing age.
 */
export const JobSearchSettingsSchema = z
  .object({
    depth: z.enum(["quick", "thorough"]).default("quick"),
    sites: JobSiteSelectionSchema.default({ all: true, except: [] }),
    picky: z.enum(["open", "balanced", "strict"]).default("balanced"),
    postedWithin: z.enum(["week", "month", "any"]).default("month"),
    /** Anything specific for this search, in the person's words. */
    note: z.string().trim().max(500).default(""),
  })
  .strict();
export type JobSearchSettings = z.infer<typeof JobSearchSettingsSchema>;
export type JobSearchSettingsInput = z.input<typeof JobSearchSettingsSchema>;

export { JOB_FIT_BANDS } from "./plain-values";

/** The lowest fit each pickiness shows first. */
export const PICKY_MIN_FIT: Record<JobSearchSettings["picky"], number | null> =
  { open: null, balanced: JOB_FIT_BANDS.good, strict: JOB_FIT_BANDS.strong };

export const jobSearchStateValues = [
  "running",
  "done",
  "stopped",
  "failed",
] as const;
export const JobSearchStateSchema = z.enum(jobSearchStateValues);
export type JobSearchState = z.infer<typeof JobSearchStateSchema>;

export const JobSearchRecordSchema = z.object({
  id: z.string(),
  state: JobSearchStateSchema,
  settings: JobSearchSettingsSchema,
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  sourcesTotal: z.number().int().nonnegative(),
  sourcesDone: z.number().int().nonnegative(),
  /** Listings read, before merging. */
  found: z.number().int().nonnegative(),
  /** New jobs saved. */
  added: z.number().int().nonnegative(),
  /** Listings that were jobs already saved. */
  merged: z.number().int().nonnegative(),
  alreadySaved: z.number().int().nonnegative().optional(),
  scored: z.number().int().nonnegative(),
  error: z.string().nullable(),
});
export type JobSearchRecord = z.infer<typeof JobSearchRecordSchema>;

export const JobSearchSourceStateSchema = z.object({
  sourceId: z.string(),
  label: z.string(),
  /**
   * `partial`: a Quick search stopped reading this healthy site early (a long
   * run of unrelated listings, or its time ran out); `keep_reading` reads the
   * rest. `stopped`: the person stopped the search.
   */
  state: z.enum([
    "waiting",
    "searching",
    "done",
    "failed",
    "needs_you",
    "stopped",
    "partial",
  ]),
  found: z.number().int().nonnegative(),
  added: z.number().int().nonnegative(),
  /** New listings the search did not keep (saved hidden). */
  hidden: z.number().int().nonnegative(),
  /** What it is doing or why it stopped, in a few words. */
  message: z.string().nullable(),
});
export type JobSearchSourceState = z.infer<typeof JobSearchSourceStateSchema>;

export const JobSearchSourceRowSchema = JobSearchSourceStateSchema.extend({
  url: z.string(),
  lane: z.enum(["http", "browser"]).nullable(),
  phase: z.enum(["http", "browser", "screening", "reading"]).nullable(),
  cards: z.number().int().nonnegative(),
  /** Listings merged into already-saved jobs. Absent on older search rows. */
  merged: z.number().int().nonnegative().nullish(),
  related: z.number().int().nonnegative(),
  unrelated: z.number().int().nonnegative(),
  seen: z.number().int().nonnegative(),
  failedReads: z.number().int().nonnegative(),
  /** Detail reads the reader confirmed complete; absent on older searches. */
  fullReads: z.number().int().nonnegative().nullish(),
  /** Saved postings whose detail reads are still partial. */
  partialReads: z.number().int().nonnegative().nullish(),
  /** Listings skipped because their posting date fell outside the search date window. */
  outsideWindow: z.number().int().nonnegative().nullish(),
});
export type JobSearchSourceRow = z.infer<typeof JobSearchSourceRowSchema>;
export const JobSearchSourceQuerySchema = z
  .object({
    searchId: z.string().nullable().default(null),
    text: z.string().trim().max(200).default(""),
    state: JobSearchSourceStateSchema.shape.state.nullable().default(null),
    outcome: z.enum(["added", "no_additions", "unfinished"]).nullable().default(null),
    after: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(100).default(25),
  })
  .strict();
export type JobSearchSourceQuery = z.input<typeof JobSearchSourceQuerySchema>;
export const JobSearchSourcePageSchema = z.object({
  /** All sites matching text and state, before the outcome filter or cursor. */
  overview: z.object({
    sites: z.number().int().nonnegative(),
    newJobs: z.number().int().nonnegative(),
    addingSites: z.number().int().nonnegative(),
    unfinishedSites: z.number().int().nonnegative(),
    seenWithoutAdditions: z.number().int().nonnegative(),
  }).optional(),
  rows: z.array(JobSearchSourceRowSchema),
  nextCursor: z.number().int().positive().nullable(),
  total: z.number().int().nonnegative(),
});
export type JobSearchSourcePage = z.infer<typeof JobSearchSourcePageSchema>;
export const JobSearchProgressSchema = z.object({
  providerWaiting: z.boolean().optional(),
  httpQueued: z.number(),
  httpActive: z.number(),
  browserQueued: z.number(),
  browserActive: z.number(),
  processing: z.number(),
  fitQueued: z.number(),
  fitActive: z.number(),
  needsYou: z.number(),
  failed: z.number(),
  /** Sites a Quick search left with more listings to read. */
  partial: z.number(),
  /** Sites stopped before finishing when the person ended the search early. */
  stopped: z.number().int().nonnegative().optional(),
});

export type JobSearchProgress = z.infer<typeof JobSearchProgressSchema>;

/** A bounded active sample; the paged site-results command owns the complete list. */
export const JobSearchStatusSchema = z.object({
  /** Live work, distinct from the persisted number still needing a score. */
  fitRunning: z.boolean().optional(),
  fitError: z.string().nullable().optional(),
  fitChecking: z.number().int().nonnegative().optional(),
  fitRechecking: z.number().int().nonnegative().optional(),
  /** Open Found jobs with an earlier view-deferred score (fit_stale = 4). */
  fitDeferred: z.number().int().nonnegative().optional(),
  /** True while background or manual fit scoring is yielding to active Apply work. */
  fitWaitingOnApply: z.boolean().optional(),
  /** Jobs scored so far in the current standalone fit pass. */
  fitPassScored: z.number().int().nonnegative().optional(),
  search: JobSearchRecordSchema.nullable(),
  /**
   * The search stopped taking new work after an AI provider refusal.
   * The queued work stays saved for continuation.
   */
  parked: z
    .object({
      /** `nestor`: Nestor's bundled AI key; the person has nothing to do. */
      owner: z.enum(["person", "nestor"]).default("person"),
      requestRejected: z.literal(true).optional(),
      message: z.string(),
      providerMessage: z.string().nullable(),
    })
    .nullable()
    .optional(),
  sources: z.array(JobSearchSourceStateSchema).max(3),
  progress: JobSearchProgressSchema.nullable(),
  sourceRevision: z.number().int().nonnegative(),
});
export type JobSearchStatus = z.infer<typeof JobSearchStatusSchema>;

export const JobFitSummarySchema = z.object({
  workCountries: z.array(z.string()).optional(),
  total: z.number().int().nonnegative(),
  checking: z.number().int().nonnegative(),
  limits: z.array(
    z.object({
      kind: JobFitSchema.shape.limit.unwrap().shape.kind,
      countries: z.array(z.string()),
      count: z.number().int().positive(),
    }),
  ),
});
export type JobFitSummary = z.infer<typeof JobFitSummarySchema>;

export const rescoreSavedScopeValues = [
  "missing_and_stale",
  "found",
  "found_and_hidden",
] as const;
export const RescoreSavedScopeSchema = z.enum(rescoreSavedScopeValues);
export type RescoreSavedScope = z.infer<typeof RescoreSavedScopeSchema>;

export const RescoreSavedInputSchema = z
  .object({
    scope: RescoreSavedScopeSchema.default("found"),
  })
  .strict();
export type RescoreSavedInput = z.infer<typeof RescoreSavedInputSchema>;
export type RescoreSavedInputValue = z.input<typeof RescoreSavedInputSchema>;

/**
 * Preview of an explicit saved-job re-score pass over non-closed rows in scope.
 * `estimatedInputTokens` is total input tokens (uncached + cached), matching
 * `ModelTokenUsage.inputTokens`; `estimatedCachedInputTokens` is the warm-prefix
 * cached subset on batches after batch 1.
 */
export const RescoreSavedJobsPreviewSchema = z.object({
  scope: RescoreSavedScopeSchema,
  /** Total non-closed eligible rows in scope that will be scored (cached + deferred + alreadyQueued). */
  rowCount: z.number().int().nonnegative(),
  foundCount: z.number().int().nonnegative(),
  hiddenCount: z.number().int().nonnegative(),
  cachedCount: z.number().int().nonnegative(),
  deferredCount: z.number().int().nonnegative(),
  alreadyQueuedCount: z.number().int().nonnegative(),
  /** Subset of alreadyQueuedCount with no stored score yet (fit_score = -1). */
  unscoredCount: z.number().int().nonnegative().optional(),
  estimatedBatches: z.number().int().nonnegative(),
  estimatedInputTokens: z.number().int().nonnegative(),
  estimatedCachedInputTokens: z.number().int().nonnegative(),
  estimatedOutputTokens: z.number().int().nonnegative(),
  estimatedListCostUsd: z.number().nonnegative(),
  estimatedAllowanceUsd: z.number().nonnegative(),
  modelLabel: z.string(),
  /** Plain-language disclosure of the rate assumptions behind the allowance estimate. */
  pricingAssumption: z.string().optional(),
  /** True when the configured scorer differs from the OpenCode Go Flash baseline rates used here. */
  usesBaselinePricing: z.boolean().optional(),
});
export type RescoreSavedJobsPreview = z.infer<
  typeof RescoreSavedJobsPreviewSchema
>;

// Selected re-scores always require an explicit selection. Filter-wide
// selection resolves once at preview, including matches beyond loaded pages.
export const SelectedFitIdsSchema = z
  .object({ ids: z.array(JobIdSchema).min(1) })
  .strict();
export const SelectedFitPreviewSchema = z.union([
  SelectedFitIdsSchema,
  z
    .object({
      filter: JobFilterSchema.extend({ stage: z.literal("found") }),
      except: z.array(JobIdSchema).default([]),
    })
    .strict(),
]);
/** No eligible matches is a valid preview, never a valid confirmation. */
export const SelectedFitPreviewResultSchema =
  RescoreSavedJobsPreviewSchema.extend({
    ids: z.array(JobIdSchema),
  });
export type SelectedFitPreview = z.infer<typeof SelectedFitPreviewResultSchema>;

export const RescoreSavedJobsResultSchema = z.object({
  queued: z.number().int().nonnegative(),
  status: JobSearchStatusSchema,
});
export type RescoreSavedJobsResult = z.infer<
  typeof RescoreSavedJobsResultSchema
>;
