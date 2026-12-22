import type { ApplicationLane, ApplicationReason } from "./application-lanes";
import type { ApplicationModelWait } from "./applications";
import type { JobStage, TriageStage } from "./jobs";
import type {
  ResumeFailure,
  ResumePostingResult,
  ResumeState,
} from "./resumes";

export const NESTOR_REQUEST_REJECTED_MESSAGE =
  "Nestor sent an invalid request to the AI provider. Your work is queued and will be retried when Nestor restarts.";

/** Persisted when a model-only operation needs AI setup on this device. */
export const AI_MODEL_NOT_CONFIGURED_MESSAGE =
  "No AI model is configured. Choose a provider and enter its API key in Settings > AI.";

/**
 * What Job Finder is doing and what it just finished, read from the job
 * store for the Activity panel. It only reports: anything for the person to
 * do is in Needs you.
 */
export interface ActivitySearch {
  id: string;
  /** A suspended search keeps its running record for recovery. */
  aiAccessPaused?: boolean;
  state: "running" | "done" | "stopped" | "failed";
  startedAt: string;
  finishedAt: string | null;
  sourcesDone: number;
  sourcesTotal: number;
  /** Sites that failed to read during this search (0 when all succeeded). */
  sourcesFailed?: number;
  /** New jobs the search added. */
  added: number;
  error: string | null;
}

export interface ActivityResume {
  jobId: number;
  /** Where the job is now, which may be past Shortlisted. */
  stage: JobStage;
  title: string;
  company: string;
  state: ResumeState;
  at: string;
  error: string | null;
  /** Structured posting/failure metadata matching Shortlisted when `state === "failed"`. */
  recoverableRead?: boolean;
  postingResult?: ResumePostingResult;
  failure?: ResumeFailure;
  /** True when an Aggressive draft is ready and requires personal approval before applying. */
  needsApproval?: boolean;
  /** The job uses the person's imported resume file as it is: nothing is written. */
  original?: boolean;
}

export interface ActivityApplication {
  id: number;
  jobId: number;
  title: string;
  company: string;
  /** Where the application stands, as every screen names it. */
  lane: ApplicationLane;
  reason: ApplicationReason;
  /** When the pending receipt check is scheduled to run (ISO-8601), if delayed for an observed release window. */
  receiptCheckAt?: string;
  /** True only while a worker is investigating this pending receipt. */
  receiptCheckRunning?: boolean;
  /** Only while filling in the form: what the AI request is waiting on. */
  modelWait?: ApplicationModelWait;
  at: string;
  error: string | null;
}

/** One of the person's own moves between lists, which Undo can put back. */
export interface ActivityMove {
  id: number;
  at: string;
  to: TriageStage;
  /** Where the moved jobs came from. */
  from: JobStage[];
  count: number;
  /** The first moved job, to name a move of one. */
  title: string;
  company: string;
  /** How many of its jobs are still where the move put them. */
  stillThere: number;
}

export interface ActivityFeed {
  /** Active workers first, then queued work and recent results. */
  searches: ActivitySearch[];
  resumes: ActivityResume[];
  applications: ActivityApplication[];
  /** The person's moves of the last day, newest first. */
  moves: ActivityMove[];
  /** Everything running now, beyond the rows listed: the button's count. */
  running: number;
  /** Active receipt checks interrupted immediately on disconnect. */
  offlineHeld?: number;
  /** Queued rows beyond the Activity preview, still visible in the full lists. */
  moreQueuedApplications?: number;
  moreQueuedResumes?: number;
  aiAccessPaused?: boolean;
  applyPaused?: boolean;
  /** Some queued work is waiting for Nestor to restart. */
  requestRejected?: boolean;
}

export const ACTIVITY_FEED_CHANNEL = "activity:feed";
export const ACTIVITY_CHANGED_CHANNEL = "activity:changed";
