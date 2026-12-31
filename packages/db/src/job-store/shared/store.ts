import type {
  JobFitHistoryEntry,
  EmployerPageLocationEvidence,
  FoundJob,
  JobChange,
  JobDetail,
  JobFilterInput,
  JobFitUpdate,
  JobFitSummary,
  JobListPage,
  JobListQueryInput,
  JobSelection,
  JobStage,
  JobStageCounts,
  MoveJobsResult,
  PaletteJobMatch,
  RescoreSavedJobsPreview,
  SelectedFitPreview,
  RescoreSavedScope,
  SaveFoundJobsResult,
  SeenListingCard,
  ListingCard,
  TriageStage,
  JobSearchRecord,
  JobSearchSettings,
  JobSearchState,
} from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";

import type { Statements } from "./statements";

export interface JobStore {
  /** For tables that live beside `jobs`; see `schema.ts`. */
  readonly db: DatabaseSync;
  /** Cached prepared statements over `db`. */
  readonly sql: Statements;
  /** Runs `write` in one immediate transaction; nested calls join it. */
  transaction<T>(write: () => T): T;
  /** Called after each committed write. Returns the unsubscribe. */
  onChange(listener: (change: JobChange) => void): () => void;
  /** Setup progress refreshes Profile views without changing applicant facts. */
  notify(
    change: JobChange,
    options?: {
      profileSetupOnly?: true;
      applyingPermissionsChanged?: true;
    },
  ): void;

  /** Saves what a search found: new jobs start in `found`, others merge. */
  saveFoundJobs(input: {
    searchId: string | null;
    jobs: readonly FoundJob[];
  }): SaveFoundJobsResult;
  /**
   * Records last-seen timestamps and absence evidence from a complete
   * active-only ATS feed read without auto-closing jobs in code (ADR 0079).
   */
  recordActiveFeedRead(
    input: RecordActiveFeedReadInput,
  ): RecordActiveFeedReadResult;
  /**
   * Joins saved jobs that are one posting seen on several boards, moving
   * their applications, tracker entries, resumes and sightings to one job.
   * Safe to run again.
   */
  mergeSamePostings(): SamePostingMergeReport;
  /**
   * The same join a few milliseconds at a time, for a start with the window
   * already open. Null when the store closed before it finished.
   */
  mergeSamePostingsInSlices(): Promise<SamePostingMergeReport | null>;
  setFit(updates: readonly JobFitUpdate[]): void;
  fitHistory(jobId: number): JobFitHistoryEntry[];
  /** Import completed refreshes without replacing the current judgment. */
  recordFitHistory(entries: readonly JobFitHistoryEntry[]): number;
  recordEmployerPageLocation(
    jobId: number,
    evidence: EmployerPageLocationEvidence,
  ): void;
  syncFitContext(
    fingerprint: string,
    scoringFingerprint?: string,
    legacyContext?: LegacyFitContextInput,
  ): boolean;
  requestDeferredFits(ids: readonly number[]): number[];
  fitCounts(): { checking: number; rechecking: number };
  deferredFitCount(): number;
  fitRevision(): string;
  fitSummary(minFit: number): JobFitSummary;
  hasSavedJobsToRescore(
    scope: RescoreSavedScope,
    ids?: readonly number[],
  ): boolean;
  previewSelectedFits(
    selection: JobSelection,
    route?: RescorePreviewRouteInfo,
  ): SelectedFitPreview;
  queueSelectedFits(ids: readonly number[]): number[];
  previewSavedJobsRescore(
    scope?: RescoreSavedScope,
    route?: RescorePreviewRouteInfo,
  ): RescoreSavedJobsPreview;
  queueSavedJobsRescore(scope?: RescoreSavedScope): {
    queued: number;
    alreadyQueued: number;
  };
  restoreAgeHidden(cutoff: number | null): number;
  restoreAgeHiddenUrls(urls: readonly string[]): {
    restoredIds: number[];
    needsFitIds: number[];
  };
  /** Saved jobs ready for a first score or a recheck. */
  unscoredJobIds(limit: number): number[];
  /** Ready rows belonging to bulk background/explicit re-score passes (never fit_stale=4). */
  backgroundFitJobIds(limit: number): number[];
  readonly searches: JobSearches;
  /** Indexed identity lookup before discovery reads a saved listing again. */
  findKnownUrls(urls: readonly string[]): string[];
  /**
   * Saved jobs this listing's address joins by the board's posting number
   * before it is read: the rule saving it would apply, so a retitled address
   * of a known posting is known before discovery reads it again.
   */
  samePostingNumberJobs(listing: {
    url: string;
    company?: string | null;
    sourceId: string;
    sourceJobId?: string | null;
  }): number[];
  prepareListingCards(cards: readonly ListingCard[]): {
    cards: ListingCard[];
    refreshUrls: string[];
  };
  /** Indexed sightings keyed by the caller's address, including normalized aliases. */
  knownListingsByUrl(
    urls: readonly string[],
  ): Map<string, { id: number; foundBy: string | null; postedAtMs: number }>;
  /** Listing-card closure evidence can retire an existing Found job without another detail read. */
  closeFoundUrls(
    urls: readonly string[],
    cards?: readonly ListingCard[],
  ): number;
  lookupSeenCards(
    cards: readonly Pick<SeenListingCard, "url" | "cardFingerprint">[],
    roleGoalsKey: string,
  ): SeenListingCard[];
  rememberSeenCards(cards: readonly SeenListingCard[]): void;

  listJobs(
    query: JobListQueryInput,
    additionalStages?: readonly JobStage[],
  ): JobListPage;
  searchPalette(text: string, perStage?: number): PaletteJobMatch[];
  /** Every job a filter matches, with no cap. */
  countJobs(
    filter: JobFilterInput,
    additionalStages?: readonly JobStage[],
  ): number;
  getJob(id: number): JobDetail | null;
  getJobForFit(id: number): JobDetail | null;
  /**
   * Where each saved job was first seen and why it sits in its stage, without
   * reading its whole listing: a search asks this for every job it saves.
   */
  jobOrigins(
    ids: readonly number[],
  ): Map<number, { sourceId: string | null; stageNote: string | null }>;
  stageCounts(): JobStageCounts;

  /** Triage: moves jobs between found, hidden and shortlisted, with Undo. */
  moveJobs(input: { selection: JobSelection; to: TriageStage }): MoveJobsResult;
  undoMove(moveId: number): MoveJobsResult;
  /** For the flows that own later stages; no Undo record. */
  setStage(ids: readonly number[], to: JobStage): number;

  /**
   * Hands the page cache back to the system once a burst of work (a search)
   * is over; later reads warm it again.
   */
  releaseMemory(): void;
  close(): void;
}

export interface RecordActiveFeedReadInput {
  sourceId: string;
  liveUrls: ReadonlySet<string> | readonly string[];
  observedAt?: number;
}

export interface RecordActiveFeedReadResult {
  seenJobIds: number[];
  absentJobIds: number[];
  /** Jobs whose `absentFromLatestCompleteRead` status changed on this read. */
  changedJobIds: number[];
}

export interface LegacyFitContext {
  fingerprint: string;
  scoringFingerprint: string;
}

export type LegacyFitContextInput =
  | LegacyFitContext
  | readonly LegacyFitContext[];

export interface RescorePreviewRouteInfo {
  model?: string | null;
  provider?: string | null;
}

type SearchCounts = Pick<
  JobSearchRecord,
  | "sourcesTotal"
  | "sourcesDone"
  | "found"
  | "added"
  | "merged"
  | "alreadySaved"
  | "scored"
>;

export interface JobSearches {
  start(settings: JobSearchSettings, sourcesTotal: number): JobSearchRecord;
  /** Adds to the running counts. */
  count(id: string, increments: Partial<SearchCounts>): JobSearchRecord | null;
  setRunningError(id: string, error: string | null): JobSearchRecord | null;
  finish(
    id: string,
    state: Exclude<JobSearchState, "running">,
    error?: string | null,
  ): JobSearchRecord | null;
  get(id: string): JobSearchRecord | null;
  latest(): JobSearchRecord | null;
}

export interface SamePostingMerge {
  kept: number;
  merged: number;
}

export interface SamePostingMergeReport {
  /** Jobs that let go of listings nothing tied to them, and how many. */
  untangled: { id: number; released: number }[];
  merged: SamePostingMerge[];
  /** Pairs left apart because each job has its own application, tracker or resume record. */
  keptApart: { ids: [number, number]; tables: string[] }[];
}
