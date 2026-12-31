import type {
  JobFilter,
  ShortlistStatus,
  JobListingFacts,
  JobStage,
  ResumeDraft,
  ResumeFailure,
  ResumeLevel,
  ResumeState,
  ResumeStatus,
  ResumePostingResult,
  ShortlistedApplication,
  ShortlistedEndedApplication,
  StoredResume,
  ResumeChangeResult,
} from "@nestor/contracts";

export type ResumeRow = {
  job_id: number;
  level: ResumeLevel;
  state: ResumeState;
  updated_at: number;
  error: string | null;
  recoverable_read?: number;
  posting_result_json: string | null;
  draft_json: string | null;
  previous_json: string | null;
  approved_at: number | null;
  pdf_path: string | null;
  pdf_sha256: string | null;
};

export type PreviousResume = {
  changeId: string;
  level: ResumeLevel;
  draft: unknown;
  approvedAt: number | null;
  pdfPath: string | null;
  pdfSha256?: string | null;
  afterStage: JobStage;
  afterStageAt: number;
  afterMoveId: number;
};

export type StageStamp = { stage: JobStage; stage_at: number };

/** Lease returned when an in-process writer claims a job's resume row. */
export interface ResumeWriteLease {
  level: ResumeLevel;
  updatedAt: string;
  token?: string;
  /** True when Stage 1 live posting verification already completed for this write attempt. */
  listingVerified?: boolean;
}

export interface ResumeStore {
  /** Shortlisted jobs whose resume still has to be written, oldest first. */
  listUnwritten(limit: number, excludedIds?: ReadonlySet<number>): number[];
  /** The list rows' resume status, for the ids on screen. */
  statuses(ids: readonly number[]): Map<number, ResumeStatus>;
  /** Ready resumes matching the whole filter, including beyond the loaded page. */
  countReady(filter: JobFilter, bulk?: boolean): number;
  /** Ready Aggressive resumes matching the exact filter (require individual review). */
  countReadyAggressive(filter: JobFilter): number;
  statusCounts(filter: JobFilter): Partial<Record<ShortlistStatus, number>>;
  retryCounts(filter: JobFilter): { failures: number; postings: number };
  /** Jobs eligible for bulk Apply across the whole filter, with company names. */
  listBulkApplyReadyCompanies(
    filter: JobFilter,
  ): Array<{ id: number; company: string }>;
  applyReadyIds(ids: readonly number[]): Set<number>;
  bulkApplyReadyIds(ids: readonly number[]): Set<number>;
  /**
   * Each job's application as Shortlisted shows it, for the ids on screen:
   * the one in play (or failed, or closed), or how an earlier one ended.
   * An application the person archived is left out: it is in the Archived
   * view and nowhere else.
   */
  shortlistApplications(ids: readonly number[]): Map<
    number,
    {
      application: ShortlistedApplication | null;
      endedApplication: ShortlistedEndedApplication | null;
    }
  >;
  get(jobId: number): StoredResume | null;

  /**
   * Starts writing a shortlisted job's resume at its saved level, or at
   * `level` when it has none yet. Null when the job is not shortlisted or its
   * resume is no longer waiting.
   */
  startWriting(jobId: number, level: ResumeLevel): ResumeLevel | null;
  /**
   * Claims a shortlisted job's resume for an active in-process writer and
   * returns the exact lease (`level` + `updatedAt`) that guards finishing or
   * requeuing this write.
   */
  startWritingLease(
    jobId: number,
    level: ResumeLevel,
  ): (ResumeWriteLease & { token: string }) | null;
  /** Releases an in-process active write lease without changing the DB row. */
  releaseWriteLease(jobId: number, lease: ResumeWriteLease): void;
  /** Records that Stage 1 live posting verification completed for this active write lease. */
  markListingVerified(jobId: number, lease?: ResumeWriteLease): boolean;
  /** True when Stage 1 live posting verification already completed for this job's pending/failed write. */
  isListingVerified(jobId: number): boolean;
  /** Keeps a finished write, unless the job left Shortlisted or the lease was superseded. */
  finishWriting(
    jobId: number,
    draft: ResumeDraft | null,
    lease?: ResumeWriteLease,
  ): boolean;
  failWriting(
    jobId: number,
    error: string,
    lease?: ResumeWriteLease,
    options?: {
      recoverableRead?: boolean;
      postingResult?: ResumePostingResult;
      failure?: ResumeFailure;
    },
  ): void;
  /** Shortlisted jobs whose resume failed, oldest failure first, with why. */
  listFailed(): {
    jobId: number;
    error: string | null;
    failure?: ResumeFailure;
  }[];
  /** Puts a failed write back in the queue at its own level. True when it was failed. */
  requeueFailed(
    jobId: number,
    options?: { recheckPosting?: boolean; releaseDailyOwnership?: boolean },
  ): boolean;
  setProviderWaiting(jobId: number, waiting: boolean): void;
  /**
   * Puts a stopped write back in the queue: one job's (optionally guarded by
   * its lease), or with no id every orphaned write a closed app left behind
   * (never clobbering active in-process leases).
   */
  requeue(jobId?: number, lease?: ResumeWriteLease): void;
  parkWriting(jobId: number, error: string, lease?: ResumeWriteLease): void;

  /** The person's edit. It needs approving again. */
  saveDraft(
    jobId: number,
    draft: ResumeDraft,
    expectedUpdatedAt: string,
  ): ResumeChangeResult;
  undoChange(jobId: number, changeId: string): StoredResume;
  /** Writes the resume again at `level`; Undo puts the old one back. */
  setLevel(jobId: number, level: ResumeLevel): StoredResume;
  undoLevel(jobId: number, changeId?: string): StoredResume;
  /** The posting text a listing read found for a job that had only its card. */
  saveListing(jobId: number, description: string, facts: JobListingFacts): void;
  /** Approves it and hands the job to Apply in one write. */
  approve(
    jobId: number,
    pdfPath: string | null,
    sha256?: string | null,
    expectedUpdatedAt?: string,
  ): ResumeChangeResult;
  /**
   * Every resume PDF the store still points at: approved ones, the one a
   * level Undo would put back, and the copy each application was given.
   * Cleanup of generated files must keep all of them.
   */
  pdfPathsInUse(): string[];
  /**
   * The file an application attached under this resume identity (one Apply
   * rendered from a ready, unapproved resume), so a form a restart closed can
   * attach the same bytes again.
   */
  applicationResumeFile(
    identity: string,
  ): { path: string; sha256: string } | null;
  /** Jobs whose resume the person approved. */
  approvedJobIds(): number[];
  /**
   * Records the hash of an approved PDF that has none yet: one approved
   * before hashes were kept, hashed the first time it is attached.
   */
  rememberPdfHash(jobId: number, sha256: string): void;
}
