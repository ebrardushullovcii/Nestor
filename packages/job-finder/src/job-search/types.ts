import type { BrowserAgentPermissions } from "@nestor/contracts";
import type {
  CandidateProfile,
  EligibilityConflictBehavior,
  JobDiscoveryTarget,
  JobSearchPreferences,
  JobSearchRecord,
  JobSearchSettingsInput,
  JobSearchStatus,
  SourceInstructionArtifact,
  SavedOptionFallback,
  SavedFitAnswer,
} from "@nestor/contracts";
import type { JobStore } from "@nestor/db/job-store";

import type { JobSearchEngine } from "./engine";
import type { AiAccessWatch } from "../internal/ai-access-watch";

export interface JobSearchContext {
  browserPermissions?: BrowserAgentPermissions;
  readIntendedAccountEmail?: () => string | null | Promise<string | null>;
  readBrowserPermissions?: () =>
    | BrowserAgentPermissions
    | Promise<BrowserAgentPermissions>;
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  sources: readonly JobDiscoveryTarget[];
  sourceInstructionArtifacts: readonly SourceInstructionArtifact[];
  remoteCountsAsAnyLocation?: boolean;
  eligibilityConflictBehavior?: EligibilityConflictBehavior;
  countryOptionFallbacks?: readonly SavedOptionFallback[];
  /** The person's confirmed saved answers: eligibility facts for fit. */
  savedAnswers?: readonly SavedFitAnswer[];
}

export interface JobSearchRunnerDeps {
  store: JobStore;
  engine: JobSearchEngine;
  readContext(): Promise<JobSearchContext>;
  /** Cheap live policy read so a setting changed mid-search cannot publish an old judgment. */
  readRemoteCountsAsAnyLocation?(): boolean;
  /** Separate HTTP/browser queues, with per-host limits; fit batches run alongside collection. */
  concurrency?: {
    sources?: number;
    perHost?: number;
    browser?: number;
    fit?: number;
  };
  /** Sites read in the browser at once, read at each search: the Speed setting. */
  browserPages?: () => number;
  /** Fit requests in flight at once, read at each pass: the Speed setting. */
  fitRequests?: () => number;
  /**
   * The person started this work (Search, Retry, Keep reading). Work the
   * person stopped by closing the browser may use it again.
   */
  onExplicitStart?: () => void;
  /** Track one sign-in check until this site's reads settle, independently of other sites and Fit. */
  onSourceCheck?(
    sourceId: number,
    sourceUrl: string,
    signal: AbortSignal,
  ): ((result: "resolved" | "sign_in" | "unconfirmed") => void) | undefined;
  /** Attach this search's waiting page to the durable sign-in task. */
  onSourceAccessRequested?(
    sourceId: number,
    taskId: number | null,
    signal: AbortSignal,
    sourceUrl: string,
  ): void;
  /** Whether the AI account lets calls through; the app's own by default. */
  aiAccess?: AiAccessWatch;
  /**
   * True while Apply workers are actively running or claiming work.
   * Background fit scoring yields while true and resumes automatically once false.
   * Defaults to checking SQLite for running/submitting applications.
   */
  isApplyActive?: () => boolean;
  /**
   * Optional live subscription fired when Apply transitions between active and
   * idle, so background fit resumes immediately once the Apply wave drains.
   */
  onApplyActivityChange?: (listener: (active: boolean) => void) => () => void;
}

export interface JobSearchRunner {
  /** Resolves after recording the start, without waiting for sources or fit. */
  start(settings: JobSearchSettingsInput): Promise<JobSearchRecord>;
  /**
   * Also cancels a standalone scoreUnscored call. Saved jobs stay saved, and
   * fit requests already sent finish and keep their answers.
   */
  stop(): void;
  /**
   * Quit preserves the running record and queue for the next process; it is
   * the one thing that cancels a fit request already sent.
   */
  suspend(): void;
  /** Rechecks only this site; joins the running search, or starts a single-site search. */
  retrySource(id: number): Promise<JobSearchRecord>;
  /** Reads the rest of one site, or of every site the last search left partial. */
  keepReading(id?: number): Promise<JobSearchRecord>;
  status(): JobSearchStatus;
  /** True only while a search run is actively executing (false when idle, stopped, or parked). */
  isActive(): boolean;
  /** Coalesced to at most four notifications per second. */
  onStatus(listener: (status: JobSearchStatus) => void): () => void;
  /** Starts the quiet period if an edit initialized the runner. */
  scheduleProfileFit(): void;
  /** Scores new jobs and saved jobs that are due for a refresh. */
  scoreUnscored(explicit?: boolean, ids?: readonly number[]): Promise<number>;
  /** Join normal Fit recovery and return the input revision the pass started with. */
  refreshDailyFits(signal: AbortSignal): Promise<string>;
  prioritizeFit(ids: readonly number[]): void;
}
