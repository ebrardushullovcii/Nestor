import { randomUUID } from "node:crypto";
import {
  type JobFilter,
  type ShortlistStatus,
  type JobListingFacts,
  type JobStage,
  type ResumeDraft,
  type ResumeFailure,
  ResumeFailureSchema,
  type ResumeLevel,
  type ResumeState,
  type ResumeStatus,
  type ResumePostingResult,
  legacyResumePostingResult,
  type ShortlistedApplication,
  type ShortlistedEndedApplication,
  type StoredResume,
  type ResumeChangeResult,
} from "@nestor/contracts";

import { fixedPlan, type Statements } from "../shared/statements";
import { toFilterSql } from "../jobs/job-list";

import { syncListingCardRecordFingerprint } from "../jobs/listing-card-evidence";
import {
  CAN_APPLY_TO_SELECTION,
  CAN_QUEUE_BULK_APPLICATION,
  HAS_APPLY_READY_RESUME,
  HAS_WRITTEN_READY_RESUME,
  SHORTLIST_STATUS,
  shortlistStatusJoins,
  shortlistStatusOf,
} from "../status/shortlist-status";
import {
  APPLICATION_STATUS_VIEW,
  JOB_HAS_OPEN_OR_CLOSED_APPLICATION,
  applicationStatusFrom,
} from "../status/status";

import {
  compactStoredPreviousJson,
  compactStoredResumeDraftJson,
} from "../documents/resume-source-refs";
import type { JobStore } from "../shared/store";
import { invalidateEmployerFits } from "../fit/employer-fits";
import { FIT_LOCKED_JOB } from "../fit/fit-rules";
import { profileDataDirectory } from "../documents/profile-folder";
import { createRebasePathBatchContext } from "../documents/file-checks";
import { rebaseResumePdfPath } from "../documents/rebase-path";
import { rebaseResumeTablePaths } from "../documents/rebase-resume-rows";
import { rebaseApplicationResumeArtifacts } from "../documents/rebase-application-rows";
import {
  compactDraftObjectForStorage,
  parseStoredResumeDraft,
} from "../documents/draft-source-refs";

export {
  profileDataDirectory,
  rebaseApplicationResumeArtifacts,
  rebaseResumePdfPath,
};

export {
  DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE,
  HAS_APPLY_READY_RESUME,
  HAS_WRITTEN_READY_RESUME,
  HAS_READY_RESUME,
  CAN_QUEUE_BULK_APPLICATION,
} from "../status/shortlist-status";

type ResumeRow = {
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

type PreviousResume = {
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
type StageStamp = { stage: JobStage; stage_at: number };
const providerWaits = new WeakMap<JobStore, Set<number>>();
const activeWriteLeases = new WeakMap<JobStore, Map<number, string>>();

interface PdfPathRef {
  path: string;
  sha256: string | null;
}

interface ResumePdfTableRow {
  job_id: number;
  pdf_path: string | null;
  approved_at: number | null;
  prev_path: string | null;
  prev_approved_at: number | null;
}

interface PdfPathsInUseRevisions {
  resumes_rev: number;
  assets_rev: number;
  changes_rev: number;
  app_details_rev: number;
  app_archive_rev: number;
  data_version: number;
}

interface PdfPathsInUseCache {
  dataDir: string | null;
  dataVersion: number;
  resumesRev: number;
  assetsRev: number;
  changesRev: number;
  appDetailsRev: number;
  appArchiveRev: number;
  resumesRows: ResumePdfTableRow[];
  assetsRows: {
    job_id: number;
    path: string;
    approved_at: number | null;
    sha256: string | null;
  }[];
  changesRefs: PdfPathRef[];
  appDetailsRefs: PdfPathRef[];
  appArchiveRefs: PdfPathRef[];
  paths: readonly string[];
}

const pdfPathsInUseCaches = new WeakMap<Statements, PdfPathsInUseCache>();

function ensurePdfPathsInUseTriggers(store: JobStore): PdfPathsInUseRevisions {
  const { sql, db } = store;
  if (
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name='pdf_paths_in_use_app_archive_update'",
    ).get()
  ) {
    db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS pdf_paths_in_use_revision (
        resumes_rev INTEGER NOT NULL,
        assets_rev INTEGER NOT NULL,
        changes_rev INTEGER NOT NULL,
        app_details_rev INTEGER NOT NULL,
        app_archive_rev INTEGER NOT NULL
      );
      DELETE FROM temp.pdf_paths_in_use_revision;
      INSERT INTO temp.pdf_paths_in_use_revision
        VALUES (total_changes()+1, total_changes()+1, total_changes()+1, total_changes()+1, total_changes()+1);

      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_resumes_insert;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_resumes_delete;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_resumes_update;
      CREATE TEMP TRIGGER pdf_paths_in_use_resumes_insert AFTER INSERT ON main.resumes
        WHEN NEW.pdf_path IS NOT NULL OR NEW.previous_json IS NOT NULL
        BEGIN UPDATE pdf_paths_in_use_revision SET resumes_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_resumes_delete AFTER DELETE ON main.resumes
        WHEN OLD.pdf_path IS NOT NULL OR OLD.previous_json IS NOT NULL
        BEGIN UPDATE pdf_paths_in_use_revision SET resumes_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_resumes_update
        AFTER UPDATE OF job_id, pdf_path, approved_at, previous_json ON main.resumes
        WHEN OLD.job_id IS NOT NEW.job_id OR OLD.pdf_path IS NOT NEW.pdf_path
          OR OLD.approved_at IS NOT NEW.approved_at OR OLD.previous_json IS NOT NEW.previous_json
        BEGIN UPDATE pdf_paths_in_use_revision SET resumes_rev = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_assets_insert;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_assets_delete;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_assets_update;
      CREATE TEMP TRIGGER pdf_paths_in_use_assets_insert AFTER INSERT ON main.resume_pdf_assets
        BEGIN UPDATE pdf_paths_in_use_revision SET assets_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_assets_delete AFTER DELETE ON main.resume_pdf_assets
        BEGIN UPDATE pdf_paths_in_use_revision SET assets_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_assets_update AFTER UPDATE ON main.resume_pdf_assets
        BEGIN UPDATE pdf_paths_in_use_revision SET assets_rev = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_changes_insert;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_changes_delete;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_changes_update;
      CREATE TEMP TRIGGER pdf_paths_in_use_changes_insert AFTER INSERT ON main.resume_changes
        WHEN NEW.undone_at IS NULL AND NEW.before_json IS NOT NULL
        BEGIN UPDATE pdf_paths_in_use_revision SET changes_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_changes_delete AFTER DELETE ON main.resume_changes
        WHEN OLD.undone_at IS NULL AND OLD.before_json IS NOT NULL
        BEGIN UPDATE pdf_paths_in_use_revision SET changes_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_changes_update
        AFTER UPDATE OF before_json, undone_at ON main.resume_changes
        WHEN OLD.before_json IS NOT NEW.before_json OR OLD.undone_at IS NOT NEW.undone_at
        BEGIN UPDATE pdf_paths_in_use_revision SET changes_rev = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_app_details_insert;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_app_details_delete;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_app_details_update;
      CREATE TEMP TRIGGER pdf_paths_in_use_app_details_insert AFTER INSERT ON main.application_details
        WHEN NEW.resume_artifact_json IS NOT NULL
        BEGIN UPDATE pdf_paths_in_use_revision SET app_details_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_app_details_delete AFTER DELETE ON main.application_details
        WHEN OLD.resume_artifact_json IS NOT NULL
        BEGIN UPDATE pdf_paths_in_use_revision SET app_details_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_app_details_update
        AFTER UPDATE OF resume_artifact_json ON main.application_details
        WHEN OLD.resume_artifact_json IS NOT NEW.resume_artifact_json
        BEGIN UPDATE pdf_paths_in_use_revision SET app_details_rev = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_app_archive_insert;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_app_archive_delete;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_app_archive_update;
      CREATE TEMP TRIGGER pdf_paths_in_use_app_archive_insert AFTER INSERT ON main.application_resume_archive
        BEGIN UPDATE pdf_paths_in_use_revision SET app_archive_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_app_archive_delete AFTER DELETE ON main.application_resume_archive
        BEGIN UPDATE pdf_paths_in_use_revision SET app_archive_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_app_archive_update AFTER UPDATE ON main.application_resume_archive
        BEGIN UPDATE pdf_paths_in_use_revision SET app_archive_rev = total_changes() + 1; END;
    `);
  }
  return sql(
    `SELECT r.resumes_rev, r.assets_rev, r.changes_rev, r.app_details_rev, r.app_archive_rev,
            d.data_version
     FROM temp.pdf_paths_in_use_revision r, pragma_data_version d`,
  ).get() as unknown as PdfPathsInUseRevisions;
}

function readArtifactPathRefs(
  sql: Statements,
  table: "application_details" | "application_resume_archive",
): PdfPathRef[] {
  const rows = sql(
    `SELECT json_extract(resume_artifact_json, '$.filePath') AS path,
            json_extract(resume_artifact_json, '$.sha256') AS sha256,
            json_extract(resume_artifact_json, '$.docx.filePath') AS docx_path,
            json_extract(resume_artifact_json, '$.docx.sha256') AS docx_sha256
     FROM ${table}
     WHERE resume_artifact_json IS NOT NULL AND json_valid(resume_artifact_json)`,
  ).all() as {
    path: string | null;
    sha256: string | null;
    docx_path: string | null;
    docx_sha256: string | null;
  }[];
  const refs: PdfPathRef[] = [];
  for (const row of rows) {
    if (row.path !== null) refs.push({ path: row.path, sha256: row.sha256 });
    if (row.docx_path !== null)
      refs.push({ path: row.docx_path, sha256: row.docx_sha256 });
  }
  return refs;
}

/** Lease returned when an in-process writer claims a job's resume row. */
export interface ResumeWriteLease {
  level: ResumeLevel;
  updatedAt: string;
  token?: string;
  /** True when Stage 1 live posting verification already completed for this write attempt. */
  listingVerified?: boolean;
}

const iso = (ms: number | null) =>
  ms === null ? null : new Date(ms).toISOString();

const VERIFIED_LISTING_JSON = JSON.stringify({ verifiedListing: true });

function parsePostingResultColumn(json: string | null): unknown {
  if (json === null) return null;
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return null;
  }
}

/** Only pre-migration rows use the old format. New writer errors stay
 * errors even if they happen to quote the reader's message verbatim. */
export function readResumePostingResult(
  json: string | null,
  error: string | null,
): ResumePostingResult | undefined {
  if (json === null)
    return error ? legacyResumePostingResult(error) : undefined;
  const parsed = parsePostingResultColumn(json);
  if (
    parsed &&
    typeof parsed === "object" &&
    "category" in parsed &&
    typeof (parsed as { category?: unknown }).category === "string"
  ) {
    return parsed as ResumePostingResult;
  }
  return undefined;
}

/** Structured failure metadata recorded at the moment verification or writing stopped. */
function readResumeFailure(json: string | null): ResumeFailure | undefined {
  const parsed = parsePostingResultColumn(json);
  if (!parsed || typeof parsed !== "object" || !("failure" in parsed))
    return undefined;
  const result = ResumeFailureSchema.safeParse(
    (parsed as { failure?: unknown }).failure,
  );
  return result.success ? result.data : undefined;
}

/** True when Stage 1 posting verification already succeeded for this queued/in-flight/failed write. */
function hasVerifiedListingMarker(json: string | null): boolean {
  const parsed = parsePostingResultColumn(json);
  if (!parsed || typeof parsed !== "object") return false;
  const record = parsed as {
    verifiedListing?: unknown;
    failure?: { stage?: unknown; verifiedListing?: unknown } | null;
  };
  return (
    record.verifiedListing === true ||
    record.failure?.stage === "write" ||
    record.failure?.verifiedListing === true
  );
}

// Older transient reads were saved with the writer's prefix. Only the
// stored read flag identifies them, even when the reason quotes a verdict.
const legacyWriterPrefix = "The resume could not be written: ";

export function resumeStatusDetail(
  row: Pick<
    ResumeRow,
    | "state"
    | "error"
    | "updated_at"
    | "recoverable_read"
    | "posting_result_json"
  >,
): Pick<
  ResumeStatus,
  "failedAt" | "error" | "recoverableRead" | "postingResult" | "failure"
> {
  if (row.state !== "failed") return { error: row.error };
  const failedAt = new Date(row.updated_at).toISOString();
  const failure = readResumeFailure(row.posting_result_json);
  if (row.recoverable_read === 1) {
    const reason = row.error?.startsWith(legacyWriterPrefix)
      ? row.error.slice(legacyWriterPrefix.length)
      : row.error;
    return {
      failedAt,
      recoverableRead: true,
      error: reason?.trim() || "The posting could not be verified.",
      ...(failure ? { failure } : {}),
    };
  }
  const postingResult = readResumePostingResult(
    row.posting_result_json,
    row.error,
  );
  return {
    failedAt,
    error: row.error,
    ...(postingResult ? { postingResult } : {}),
    ...(!postingResult && failure ? { failure } : {}),
  };
}

function toStoredResume(
  sql: Statements,
  row: ResumeRow,
  dataDir: string | null,
): StoredResume {
  const previous = row.previous_json
    ? (JSON.parse(row.previous_json) as PreviousResume)
    : null;
  return {
    jobId: row.job_id,
    level: row.level,
    state: row.state,
    approvedAt: iso(row.approved_at),
    ...resumeStatusDetail(row),
    draft: row.draft_json ? parseStoredResumeDraft(sql, row.draft_json) : null,
    updatedAt: new Date(row.updated_at).toISOString(),
    previousLevel: previous?.level ?? null,
    levelChangeId: previous?.changeId ?? null,
    pdfPath: row.pdf_path
      ? rebaseResumePdfPath(row.pdf_path, dataDir, { sha256: row.pdf_sha256 })
      : null,
    pdfSha256: row.pdf_sha256,
  };
}

/** A save that lost to a newer one. The editor reloads and keeps going. */
class ResumeChangedError extends Error {
  override readonly name = "ResumeChangedError";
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

export function createResumeStore(store: JobStore): ResumeStore {
  const { sql } = store;
  const dataDir = profileDataDirectory(store);
  const toStored = (row: ResumeRow) => toStoredResume(sql, row, dataDir);
  rebaseResumeTablePaths(store);
  rebaseApplicationResumeArtifacts(store);
  let waiting = providerWaits.get(store);
  if (!waiting) {
    waiting = new Set();
    providerWaits.set(store, waiting);
  }
  const providerWaiting = waiting;
  let leases = activeWriteLeases.get(store);
  if (!leases) {
    leases = new Map();
    activeWriteLeases.set(store, leases);
  }
  const activeLeases = leases;
  const clearLease = (jobId: number, lease?: ResumeWriteLease) => {
    if (!lease) {
      activeLeases.delete(jobId);
      return;
    }
    if (!lease.token || activeLeases.get(jobId) === lease.token) {
      activeLeases.delete(jobId);
    }
  };
  const leaseMatchesRow = (
    row: ResumeRow | undefined,
    lease?: ResumeWriteLease,
  ): boolean => {
    if (!row || row.state !== "writing") return false;
    if (!lease) return true;
    return row.level === lease.level && iso(row.updated_at) === lease.updatedAt;
  };
  const nextStamp = (previous?: number | null) =>
    Math.max(Date.now(), (previous ?? 0) + 1);
  const read = (jobId: number) =>
    sql(
      `SELECT r.*, f.sha256 AS pdf_sha256 FROM resumes r LEFT JOIN resume_pdf_assets f ON f.job_id = r.job_id AND f.path = r.pdf_path AND f.approved_at = r.approved_at WHERE r.job_id = ?`,
    ).get(jobId) as ResumeRow | undefined;
  const stageStamp = (jobId: number) =>
    sql("SELECT stage, stage_at FROM jobs WHERE id = ?").get(jobId) as
      | StageStamp
      | undefined;
  const stageOf = (jobId: number) => stageStamp(jobId)?.stage ?? null;
  const moveMarker = (jobId: number) =>
    (
      sql("SELECT MAX(move_id) AS id FROM job_move_items WHERE job_id = ?").get(
        jobId,
      ) as { id: number | null }
    ).id ?? 0;
  const changed = (jobId: number, stages: JobStage[] = ["shortlisted"]) =>
    store.notify({ cause: "resume", stages, ids: [jobId], searchId: null });
  const require = (jobId: number) => {
    const row = read(jobId);
    if (!row) throw new Error(`Job ${jobId} has no resume yet.`);
    return row;
  };
  /** An approved job goes back to Shortlisted when its resume changes. */
  const unapprove = (jobId: number, now: number): JobStage[] => {
    if (stageOf(jobId) !== "resume") return ["shortlisted"];
    sql("UPDATE jobs SET stage = 'shortlisted', stage_at = ? WHERE id = ?").run(
      now,
      jobId,
    );
    return ["shortlisted", "resume"];
  };

  const recordChange = (
    before: ResumeRow,
    beforeStage: StageStamp,
  ): ResumeChangeResult => {
    const after = require(before.job_id);
    const undoId = randomUUID();
    const afterStage = stageStamp(before.job_id)!;
    const compactedBefore: ResumeRow = {
      ...before,
      draft_json: before.draft_json
        ? compactStoredResumeDraftJson(sql, before.draft_json)
        : null,
      previous_json: compactStoredPreviousJson(sql, before.previous_json),
    };
    sql(`INSERT INTO resume_changes(id,job_id,before_json,before_stage,before_stage_at,after_stage,after_stage_at,after_move_id,expected_updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(
      undoId,
      before.job_id,
      JSON.stringify(compactedBefore),
      beforeStage.stage,
      beforeStage.stage_at,
      afterStage.stage,
      afterStage.stage_at,
      moveMarker(before.job_id),
      after.updated_at,
    );
    return { ...toStored(after), undoId };
  };

  return {
    rememberPdfHash(jobId, sha256) {
      const row = sql(
        "SELECT pdf_path, approved_at FROM resumes WHERE job_id = ? AND pdf_path IS NOT NULL AND approved_at IS NOT NULL",
      ).get(jobId) as { pdf_path: string; approved_at: number } | undefined;
      if (!row) return;
      const resolvedPath = rebaseResumePdfPath(row.pdf_path, dataDir, {
        sha256,
      });
      if (resolvedPath !== row.pdf_path) {
        sql(
          "UPDATE resumes SET pdf_path = ? WHERE job_id = ? AND pdf_path = ?",
        ).run(resolvedPath, jobId, row.pdf_path);
      }
      sql(
        `INSERT OR IGNORE INTO resume_pdf_assets (job_id, path, approved_at, sha256)
         VALUES (?, ?, ?, ?)`,
      ).run(jobId, resolvedPath, row.approved_at, sha256);
    },
    approvedJobIds() {
      return (
        sql(
          "SELECT job_id FROM resumes WHERE approved_at IS NOT NULL ORDER BY job_id",
        ).all() as { job_id: number }[]
      ).map((row) => row.job_id);
    },
    pdfPathsInUse() {
      const revs = ensurePdfPathsInUseTriggers(store);
      const existing = pdfPathsInUseCaches.get(sql);
      const dataVersionChanged =
        !existing ||
        existing.dataVersion !== revs.data_version ||
        existing.dataDir !== dataDir;
      if (
        existing &&
        !dataVersionChanged &&
        existing.resumesRev === revs.resumes_rev &&
        existing.assetsRev === revs.assets_rev &&
        existing.changesRev === revs.changes_rev &&
        existing.appDetailsRev === revs.app_details_rev &&
        existing.appArchiveRev === revs.app_archive_rev
      ) {
        return [...existing.paths];
      }

      const resumesRows =
        dataVersionChanged || existing.resumesRev !== revs.resumes_rev
          ? (sql(
              `SELECT job_id, pdf_path, approved_at,
                      json_extract(previous_json, '$.pdfPath') AS prev_path,
                      json_extract(previous_json, '$.approvedAt') AS prev_approved_at
               FROM resumes
               WHERE pdf_path IS NOT NULL OR previous_json IS NOT NULL`,
            ).all() as unknown as ResumePdfTableRow[])
          : existing.resumesRows;

      const assetsRows =
        dataVersionChanged || existing.assetsRev !== revs.assets_rev
          ? (sql(
              `SELECT job_id, path, approved_at, sha256 FROM resume_pdf_assets`,
            ).all() as {
              job_id: number;
              path: string;
              approved_at: number | null;
              sha256: string | null;
            }[])
          : existing.assetsRows;

      const changesRefs =
        dataVersionChanged || existing.changesRev !== revs.changes_rev
          ? (sql(
              `SELECT CASE WHEN json_valid(before_json) THEN json_extract(before_json, '$.pdf_path') END AS path,
                      CASE WHEN json_valid(before_json) THEN json_extract(before_json, '$.pdf_sha256') END AS sha256
               FROM resume_changes
               WHERE undone_at IS NULL
                 AND before_json IS NOT NULL
                 AND json_valid(before_json)
                 AND json_extract(before_json, '$.pdf_path') IS NOT NULL`,
            ).all() as unknown as PdfPathRef[])
          : existing.changesRefs;

      const appDetailsRefs =
        dataVersionChanged || existing.appDetailsRev !== revs.app_details_rev
          ? readArtifactPathRefs(sql, "application_details")
          : existing.appDetailsRefs;

      const appArchiveRefs =
        dataVersionChanged || existing.appArchiveRev !== revs.app_archive_rev
          ? readArtifactPathRefs(sql, "application_resume_archive")
          : existing.appArchiveRefs;

      const assetShaByKey = new Map<string, string | null>();
      const paths = new Set<string>();
      const seenPathSha = new Set<string>();
      const batch = dataDir ? createRebasePathBatchContext(dataDir) : undefined;
      const addPath = (rawPath: string, sha256: string | null) => {
        const key = JSON.stringify([rawPath, sha256]);
        if (seenPathSha.has(key)) return;
        seenPathSha.add(key);
        paths.add(
          rebaseResumePdfPath(rawPath, dataDir, {
            sha256,
            batch,
            pathsInUse: paths,
          }),
        );
      };
      for (const asset of assetsRows) {
        if (asset.approved_at !== null) {
          assetShaByKey.set(
            `${asset.job_id}\0${asset.path}\0${asset.approved_at}`,
            asset.sha256,
          );
        }
        addPath(asset.path, asset.sha256);
      }
      for (const row of resumesRows) {
        if (row.pdf_path !== null) {
          const sha =
            row.approved_at !== null
              ? (assetShaByKey.get(
                  `${row.job_id}\0${row.pdf_path}\0${row.approved_at}`,
                ) ?? null)
              : null;
          addPath(row.pdf_path, sha);
        }
        if (row.prev_path !== null) {
          const sha =
            row.prev_approved_at !== null
              ? (assetShaByKey.get(
                  `${row.job_id}\0${row.prev_path}\0${row.prev_approved_at}`,
                ) ?? null)
              : null;
          addPath(row.prev_path, sha);
        }
      }
      for (const ref of changesRefs) addPath(ref.path, ref.sha256);
      for (const ref of appDetailsRefs) addPath(ref.path, ref.sha256);
      for (const ref of appArchiveRefs) addPath(ref.path, ref.sha256);

      const resolved = [...paths];
      if (batch?.incomplete) return resolved;
      pdfPathsInUseCaches.set(sql, {
        dataDir,
        dataVersion: revs.data_version,
        resumesRev: revs.resumes_rev,
        assetsRev: revs.assets_rev,
        changesRev: revs.changes_rev,
        appDetailsRev: revs.app_details_rev,
        appArchiveRev: revs.app_archive_rev,
        resumesRows,
        assetsRows,
        changesRefs,
        appDetailsRefs,
        appArchiveRefs,
        paths: resolved,
      });
      return [...resolved];
    },
    applicationResumeFile(identity) {
      const row = sql(
        `SELECT path, sha256 FROM (
           SELECT 0 AS priority,
             json_extract(resume_artifact_json, '$.filePath') AS path,
             json_extract(resume_artifact_json, '$.sha256') AS sha256
           FROM application_details
           WHERE json_valid(resume_artifact_json)
             AND json_extract(resume_artifact_json, '$.exportArtifactId') = ?
             AND json_extract(resume_artifact_json, '$.sha256') IS NOT NULL
           UNION ALL
           SELECT 1 AS priority,
             json_extract(resume_artifact_json, '$.filePath') AS path,
             json_extract(resume_artifact_json, '$.sha256') AS sha256
           FROM application_resume_archive
           WHERE json_valid(resume_artifact_json)
             AND json_extract(resume_artifact_json, '$.exportArtifactId') = ?
             AND json_extract(resume_artifact_json, '$.sha256') IS NOT NULL
         ) ORDER BY priority ASC LIMIT 1`,
      ).get(identity, identity) as { path: string; sha256: string } | undefined;
      return row
        ? {
            ...row,
            path: rebaseResumePdfPath(row.path, dataDir, {
              sha256: row.sha256,
            }),
          }
        : null;
    },
    listUnwritten(limit, excludedIds = new Set()) {
      return (
        sql(
          `SELECT j.id FROM jobs j LEFT JOIN resumes r ON r.job_id = j.id
           WHERE j.stage = 'shortlisted' AND (r.job_id IS NULL OR r.state = 'queued')
             AND j.id NOT IN (SELECT value FROM json_each(?))
           ORDER BY j.stage_at, j.id LIMIT ?`,
        ).all(JSON.stringify([...excludedIds]), limit) as { id: number }[]
      ).map((row) => row.id);
    },

    statuses(ids) {
      const rows = sql(
        `SELECT job_id, level, state, approved_at, error, recoverable_read, updated_at, posting_result_json FROM resumes
         WHERE job_id IN (SELECT value FROM json_each(?))`,
      ).all(JSON.stringify(ids)) as ResumeRow[];
      return new Map(
        rows.map((row) => [
          row.job_id,
          {
            level: row.level,
            state: row.state,
            approvedAt: iso(row.approved_at),
            ...resumeStatusDetail(row),
            ...(row.state === "writing" && providerWaiting.has(row.job_id)
              ? { providerWaiting: true }
              : {}),
          },
        ]),
      );
    },

    statusCounts(filter) {
      if (filter.stage !== "shortlisted" && filter.stage !== "resume")
        return {};
      // Counts describe the choices within this search, before picking a status.
      const { where, params } = toFilterSql({
        ...filter,
        shortlistStatus: undefined,
      });
      const groups = sql(
        fixedPlan(`SELECT ${SHORTLIST_STATUS} AS current_status, COUNT(*) AS n,
                SUM(${CAN_APPLY_TO_SELECTION}) AS available
           FROM jobs j ${shortlistStatusJoins("j")}
           WHERE ${where} GROUP BY current_status`),
      ).all(...params) as {
        current_status: ShortlistStatus;
        n: number;
        available: number;
      }[];
      const counts: Partial<Record<ShortlistStatus, number>> = {};
      for (const group of groups) {
        counts[group.current_status] = group.n;
        counts.can_apply = (counts.can_apply ?? 0) + group.available;
      }
      return counts;
    },

    retryCounts(filter) {
      const counts = { failures: 0, postings: 0 };
      if (filter.stage !== "shortlisted") return counts;
      const { where, params } = toFilterSql(filter);
      const rows = sql(
        fixedPlan(`SELECT r.error, r.posting_result_json, r.recoverable_read FROM jobs j JOIN resumes r ON j.id = r.job_id
         WHERE ${where} AND r.state = 'failed'
           AND NOT (r.recoverable_read = 1 AND ${JOB_HAS_OPEN_OR_CLOSED_APPLICATION})`),
      ).all(...params) as Pick<
        ResumeRow,
        "error" | "posting_result_json" | "recoverable_read"
      >[];
      for (const row of rows) {
        if (
          row.recoverable_read === 1 ||
          readResumePostingResult(row.posting_result_json, row.error)
        )
          counts.postings++;
        else counts.failures++;
      }
      return counts;
    },

    countReady(filter, bulk = false) {
      const { where, params } = toFilterSql(filter);
      const readiness = bulk
        ? HAS_APPLY_READY_RESUME
        : HAS_WRITTEN_READY_RESUME;
      const eligible = bulk ? `AND ${CAN_QUEUE_BULK_APPLICATION}` : "";
      return (
        sql(
          `SELECT count(*) AS n FROM jobs j WHERE ${where} AND ${readiness} ${eligible}`,
        ).get(...params) as { n: number }
      ).n;
    },

    countReadyAggressive(filter) {
      const { where, params } = toFilterSql(filter);
      return (
        sql(
          `SELECT count(*) AS n FROM jobs j
           WHERE ${where}
             AND j.stage IN ('shortlisted', 'resume')
             AND EXISTS (
               SELECT 1 FROM resumes r
               WHERE r.job_id = j.id
                 AND r.state = 'ready'
                 AND r.level = 'aggressive'
             )`,
        ).get(...params) as { n: number }
      ).n;
    },

    listBulkApplyReadyCompanies(filter) {
      const { where, params } = toFilterSql(filter);
      return sql(
        `SELECT j.id, j.company FROM jobs j
         WHERE ${where} AND ${HAS_APPLY_READY_RESUME} AND ${CAN_QUEUE_BULK_APPLICATION}
         ORDER BY j.id`,
      ).all(...params) as Array<{ id: number; company: string }>;
    },

    applyReadyIds(ids) {
      const rows = sql(
        `SELECT j.id FROM jobs j WHERE j.id IN (SELECT value FROM json_each(?))
          AND ${HAS_APPLY_READY_RESUME}`,
      ).all(JSON.stringify(ids)) as { id: number }[];
      return new Set(rows.map((row) => row.id));
    },

    bulkApplyReadyIds(ids) {
      const rows = sql(
        `SELECT j.id FROM jobs j WHERE j.id IN (SELECT value FROM json_each(?))
          AND ${HAS_APPLY_READY_RESUME} AND ${CAN_QUEUE_BULK_APPLICATION}`,
      ).all(JSON.stringify(ids)) as { id: number }[];
      return new Set(rows.map((row) => row.id));
    },

    shortlistApplications(ids) {
      // Each application's reason is set down once, then its place in the
      // list is read from it: the same status the list's filter files it
      // under, without asking the rule a second time.
      const rows = sql(
        `WITH page AS MATERIALIZED (
           SELECT a.id AS id, s.reason AS reason
           FROM applications a JOIN ${APPLICATION_STATUS_VIEW} s ON s.job_id = a.job_id
           WHERE a.job_id IN (SELECT value FROM json_each(?))
             AND (s.archived = 0 OR a.posting_closed = 1)
         )
         SELECT a.job_id, a.id, page.reason, a.error, a.updated_at,
           (j.stage_at > a.updated_at OR COALESCE(r.approved_at, 0) > a.updated_at) AS superseded,
           ${shortlistStatusOf("page.reason")} AS shortlist_status
         FROM page JOIN applications a ON a.id = page.id
         JOIN jobs j ON j.id = a.job_id
         LEFT JOIN resumes r ON r.job_id = a.job_id
         LEFT JOIN tracker t ON t.job_id = a.job_id`,
      ).all(JSON.stringify(ids)) as {
        job_id: number;
        id: number;
        reason: string;
        error: string | null;
        updated_at: number;
        superseded: number;
        shortlist_status: ShortlistStatus;
      }[];
      return new Map(
        rows.flatMap((row) => {
          const { lane, reason } = applicationStatusFrom(row.reason, false);
          if (lane === "sent") return [];
          // Ended, and Apply can take the job up again from Shortlisted. A
          // closed posting, a failure and an application left waiting with
          // nothing open keep leading the row: each has its own way on.
          const ended =
            lane === "not_sent" &&
            reason !== "closed" &&
            reason !== "failed" &&
            reason !== "checked_not_sent" &&
            reason !== "nothing_open";
          return [
            [
              row.job_id,
              ended
                ? {
                    application: null,
                    endedApplication: {
                      id: row.id,
                      reason,
                      ...(row.superseded ? { superseded: true as const } : {}),
                      ...(row.shortlist_status === "stopped" ||
                      row.shortlist_status === "not_sent"
                        ? { shown: true as const }
                        : {}),
                    },
                  }
                : {
                    application: {
                      id: row.id,
                      lane,
                      reason,
                      ...(lane === "not_sent"
                        ? {
                            detail: row.error,
                            triedAt: new Date(row.updated_at).toISOString(),
                          }
                        : {}),
                    },
                    endedApplication: null,
                  },
            ] as const,
          ];
        }),
      );
    },

    get(jobId) {
      const row = read(jobId);
      return row
        ? {
            ...toStored(row),
            ...(row.state === "writing" && providerWaiting.has(jobId)
              ? { providerWaiting: true }
              : {}),
          }
        : null;
    },

    startWriting(jobId, level) {
      return store.transaction(() => {
        if (stageOf(jobId) !== "shortlisted") return null;
        const row = read(jobId);
        // An Undo or a finished write since this was queued wins.
        if (row && row.state !== "queued") return null;
        const writing = row?.level ?? level;
        const listingVerified = hasVerifiedListingMarker(
          row?.posting_result_json ?? null,
        );
        const now = nextStamp(row?.updated_at);
        sql(
          `INSERT INTO resumes (job_id, level, state, updated_at, posting_result_json, recoverable_read) VALUES (?, ?, 'writing', ?, ?, 0)
           ON CONFLICT (job_id) DO UPDATE SET state = 'writing', error = NULL, posting_result_json = excluded.posting_result_json, recoverable_read = 0, updated_at = excluded.updated_at`,
        ).run(
          jobId,
          writing,
          now,
          listingVerified ? VERIFIED_LISTING_JSON : null,
        );
        changed(jobId);
        return writing;
      });
    },

    startWritingLease(jobId, level) {
      return store.transaction(() => {
        if (stageOf(jobId) !== "shortlisted") return null;
        const row = read(jobId);
        // An Undo or a finished write since this was queued wins.
        if (row && row.state !== "queued") return null;
        const writing = row?.level ?? level;
        const listingVerified = hasVerifiedListingMarker(
          row?.posting_result_json ?? null,
        );
        const now = nextStamp(row?.updated_at);
        const token = randomUUID();
        sql(
          `INSERT INTO resumes (job_id, level, state, updated_at, posting_result_json, recoverable_read) VALUES (?, ?, 'writing', ?, ?, 0)
           ON CONFLICT (job_id) DO UPDATE SET state = 'writing', error = NULL, posting_result_json = excluded.posting_result_json, recoverable_read = 0, updated_at = excluded.updated_at`,
        ).run(
          jobId,
          writing,
          now,
          listingVerified ? VERIFIED_LISTING_JSON : null,
        );
        activeLeases.set(jobId, token);
        changed(jobId);
        return {
          level: writing,
          updatedAt: new Date(now).toISOString(),
          token,
          listingVerified,
        };
      });
    },

    releaseWriteLease(jobId, lease) {
      clearLease(jobId, lease);
    },

    markListingVerified(jobId, lease) {
      return store.transaction(() => {
        const row = read(jobId);
        if (!leaseMatchesRow(row, lease)) return false;
        const result = sql(
          `UPDATE resumes SET posting_result_json = ?
           WHERE job_id = ? AND state = 'writing'`,
        ).run(VERIFIED_LISTING_JSON, jobId);
        return Number(result.changes) > 0;
      });
    },

    isListingVerified(jobId) {
      return hasVerifiedListingMarker(read(jobId)?.posting_result_json ?? null);
    },

    finishWriting(jobId, draft, lease) {
      return store.transaction(() => {
        const row = read(jobId);
        if (stageOf(jobId) !== "shortlisted" || !leaseMatchesRow(row, lease)) {
          if (lease) clearLease(jobId, lease);
          return false;
        }
        const now = nextStamp(row!.updated_at);
        sql(
          `UPDATE resumes SET state = 'ready', error = NULL, posting_result_json = NULL, recoverable_read = 0, draft_json = ?, approved_at = NULL, pdf_path = NULL, updated_at = ?
           WHERE job_id = ?`,
        ).run(
          draft ? compactStoredResumeDraftJson(sql, draft) : null,
          now,
          jobId,
        );
        clearLease(jobId, lease);
        changed(jobId);
        return true;
      });
    },

    setProviderWaiting(jobId, waiting) {
      const before = providerWaiting.has(jobId);
      if (waiting) providerWaiting.add(jobId);
      else providerWaiting.delete(jobId);
      if (before !== waiting) changed(jobId);
    },

    failWriting(jobId, error, lease, options) {
      store.transaction(() => {
        const row = read(jobId);
        if (!leaseMatchesRow(row, lease)) {
          if (lease) clearLease(jobId, lease);
          return;
        }
        const now = nextStamp(row!.updated_at);
        const recoverable = options?.recoverableRead ? 1 : 0;
        const storedMetadata = options?.postingResult
          ? options.postingResult
          : options?.failure
            ? {
                failure: options.failure,
                ...(options.failure.stage === "write" ||
                options.failure.verifiedListing
                  ? { verifiedListing: true }
                  : {}),
              }
            : null;
        const result = sql(
          `UPDATE resumes SET state = 'failed', error = ?, posting_result_json = ?, recoverable_read = ?, updated_at = ?
           WHERE job_id = ? AND state = 'writing'
             AND EXISTS (SELECT 1 FROM jobs j WHERE j.id = resumes.job_id AND j.stage <> 'applied')`,
        ).run(error, JSON.stringify(storedMetadata), recoverable, now, jobId);
        clearLease(jobId, lease);
        if (Number(result.changes) > 0) {
          changed(jobId);
          const postingResult = options?.postingResult;
          if (postingResult && !options?.recoverableRead) {
            if (
              postingResult.category === "place" ||
              postingResult.category === "person_exclusion" ||
              postingResult.category === "not_a_listing"
            ) {
              // Ensure returning this job to Found refreshes its stale fit score
              // against the newly recorded pre-writer outcome.
              sql(
                "UPDATE jobs SET location_fit_pending = 1 WHERE id = ? AND location_fit_pending = 0",
              ).run(jobId);
            }
            if (
              postingResult.category === "place" ||
              postingResult.category === "not_a_listing" ||
              (postingResult.category === "person_exclusion" &&
                postingResult.exclusionKind !== "duplicate")
            ) {
              const jobRow = sql("SELECT company FROM jobs WHERE id = ?").get(
                jobId,
              ) as { company: string } | undefined;
              if (jobRow?.company) {
                invalidateEmployerFits(store, jobRow.company);
              }
            }
          }
        }
      });
    },

    listFailed() {
      return (
        sql(
          `SELECT r.job_id, r.error, r.posting_result_json FROM resumes r JOIN jobs j ON j.id = r.job_id
           WHERE r.state = 'failed' AND j.stage = 'shortlisted'
           ORDER BY r.updated_at, r.job_id`,
        ).all() as {
          job_id: number;
          error: string | null;
          posting_result_json: string | null;
        }[]
      ).map((row) => {
        const failure = readResumeFailure(row.posting_result_json);
        return {
          jobId: row.job_id,
          error: row.error,
          ...(failure ? { failure } : {}),
        };
      });
    },

    requeueFailed(jobId, options) {
      return store.transaction(() => {
        const row = read(jobId);
        const now = nextStamp(row?.updated_at);
        const keepVerified =
          !options?.recheckPosting &&
          hasVerifiedListingMarker(row?.posting_result_json ?? null);
        const result = sql(
          `UPDATE resumes SET state = 'queued', error = NULL, posting_result_json = ?, recoverable_read = 0, updated_at = ?
           WHERE job_id = ? AND state = 'failed'`,
        ).run(keepVerified ? VERIFIED_LISTING_JSON : null, now, jobId);
        if (Number(result.changes) === 0) return false;
        if (options?.releaseDailyOwnership) {
          sql("DELETE FROM daily_run_shortlist WHERE job_id = ?").run(jobId);
          sql(
            "UPDATE applications SET daily_run_owned = 0 WHERE job_id = ? AND daily_run_owned = 1",
          ).run(jobId);
        }
        changed(jobId);
        return true;
      });
    },

    requeue(jobId, lease) {
      store.transaction(() => {
        if (jobId === undefined) {
          const activeIds = JSON.stringify([...activeLeases.keys()]);
          const activeRows = sql(
            `SELECT r.job_id FROM resumes r
             JOIN jobs j ON j.id = r.job_id
             WHERE r.state = 'writing'
               AND j.stage IN ('shortlisted', 'resume')
               AND r.job_id NOT IN (SELECT value FROM json_each(?))`,
          ).all(activeIds) as { job_id: number }[];
          const orphanWithDraft = sql(
            `SELECT r.job_id FROM resumes r
             JOIN jobs j ON j.id = r.job_id
             WHERE r.state IN ('writing', 'queued')
               AND j.stage NOT IN ('shortlisted', 'resume')
               AND r.draft_json IS NOT NULL
               AND r.job_id NOT IN (SELECT value FROM json_each(?))`,
          ).all(activeIds) as { job_id: number }[];
          const orphanEmpty = sql(
            `SELECT r.job_id FROM resumes r
             JOIN jobs j ON j.id = r.job_id
             WHERE r.state IN ('writing', 'queued')
               AND j.stage NOT IN ('shortlisted', 'resume')
               AND r.draft_json IS NULL
               AND r.job_id NOT IN (SELECT value FROM json_each(?))`,
          ).all(activeIds) as { job_id: number }[];
          if (
            activeRows.length === 0 &&
            orphanWithDraft.length === 0 &&
            orphanEmpty.length === 0
          ) {
            return;
          }
          const now = Date.now();
          if (activeRows.length > 0) {
            const ids = activeRows.map((row) => row.job_id);
            sql(
              `UPDATE resumes
               SET state = 'queued',
                   updated_at = CASE WHEN ? > updated_at THEN ? ELSE updated_at + 1 END
               WHERE state = 'writing'
                 AND job_id IN (SELECT value FROM json_each(?))`,
            ).run(now, now, JSON.stringify(ids));
            store.notify({
              cause: "resume",
              stages: ["shortlisted"],
              ids,
              searchId: null,
            });
          }
          if (orphanWithDraft.length > 0) {
            sql(
              `UPDATE resumes
               SET state = 'ready', error = NULL
               WHERE state IN ('writing', 'queued')
                 AND draft_json IS NOT NULL
                 AND job_id IN (SELECT value FROM json_each(?))`,
            ).run(JSON.stringify(orphanWithDraft.map((row) => row.job_id)));
          }
          if (orphanEmpty.length > 0) {
            sql(
              `DELETE FROM resumes
               WHERE state IN ('writing', 'queued')
                 AND draft_json IS NULL
                 AND job_id IN (SELECT value FROM json_each(?))`,
            ).run(JSON.stringify(orphanEmpty.map((row) => row.job_id)));
          }
          return;
        }
        const row = read(jobId);
        if (!leaseMatchesRow(row, lease)) {
          if (lease) clearLease(jobId, lease);
          return;
        }
        const now = nextStamp(row!.updated_at);
        const result = sql(
          "UPDATE resumes SET state = 'queued', updated_at = ? WHERE job_id = ? AND state = 'writing'",
        ).run(now, jobId);
        clearLease(jobId, lease);
        if (Number(result.changes) > 0) changed(jobId);
      });
    },

    parkWriting(jobId, error, lease) {
      store.transaction(() => {
        const row = read(jobId);
        if (!leaseMatchesRow(row, lease)) {
          if (lease) clearLease(jobId, lease);
          return;
        }
        const now = nextStamp(row!.updated_at);
        const result = sql(
          `UPDATE resumes SET state = 'queued', error = ?, updated_at = ?
           WHERE job_id = ? AND state = 'writing'`,
        ).run(error, now, jobId);
        clearLease(jobId, lease);
        if (Number(result.changes) > 0) changed(jobId);
      });
    },

    saveDraft(jobId, draft, expectedUpdatedAt) {
      return store.transaction(() => {
        const row = require(jobId);
        if (row.state !== "ready")
          throw new ResumeChangedError(
            "This resume changed since editing started: it is being written. Your edits were kept in the editor.",
          );
        if (new Date(row.updated_at).toISOString() !== expectedUpdatedAt) {
          throw new ResumeChangedError(
            "This resume changed since you opened it. Showing the newer one.",
          );
        }
        const now = Math.max(Date.now(), row.updated_at + 1);
        const beforeStage = stageStamp(jobId)!;
        const stages = unapprove(jobId, now);
        sql(
          `UPDATE resumes SET draft_json = ?, updated_at = ?, approved_at = NULL, pdf_path = NULL, previous_json = NULL
           WHERE job_id = ?`,
        ).run(compactStoredResumeDraftJson(sql, draft), now, jobId);
        changed(jobId, stages);
        return recordChange(row, beforeStage);
      });
    },

    undoChange(jobId, changeId) {
      return store.transaction(() => {
        const row = require(jobId);
        const change = sql(
          "SELECT * FROM resume_changes WHERE id = ? AND job_id = ?",
        ).get(changeId, jobId) as
          | {
              before_json: string;
              before_stage: JobStage;
              before_stage_at: number | null;
              after_stage: JobStage;
              after_stage_at: number | null;
              after_move_id: number | null;
              expected_updated_at: number;
              undone_at: number | null;
            }
          | undefined;
        if (!change) throw new Error("That resume change no longer exists.");
        if (change.undone_at !== null) return toStored(row);
        if (
          row.updated_at !== change.expected_updated_at ||
          stageOf(jobId) !== change.after_stage ||
          stageStamp(jobId)?.stage_at !== change.after_stage_at ||
          moveMarker(jobId) !== change.after_move_id
        )
          throw new ResumeChangedError(
            "This resume changed since that change. Later edits and job moves were kept.",
          );
        const before = JSON.parse(change.before_json) as ResumeRow;
        const restoredPdfPath = before.pdf_path
          ? rebaseResumePdfPath(before.pdf_path, dataDir, {
              sha256: before.pdf_sha256,
            })
          : before.pdf_path;
        const restoredDraftJson = before.draft_json
          ? compactStoredResumeDraftJson(sql, before.draft_json)
          : null;
        const restoredPreviousJson = compactStoredPreviousJson(
          sql,
          before.previous_json,
        );
        const now = Math.max(Date.now(), row.updated_at + 1);
        sql(`UPDATE resumes SET level=?,state=?,error=?,posting_result_json=?,recoverable_read=?,draft_json=?,previous_json=?,
          approved_at=?,pdf_path=?,updated_at=? WHERE job_id=?`).run(
          before.level,
          before.state,
          before.error,
          before.posting_result_json ?? null,
          before.recoverable_read ?? 0,
          restoredDraftJson,
          restoredPreviousJson,
          before.approved_at,
          restoredPdfPath,
          now,
          jobId,
        );
        if (change.before_stage !== change.after_stage)
          sql("UPDATE jobs SET stage=?,stage_at=? WHERE id=?").run(
            change.before_stage,
            now,
            jobId,
          );
        sql("UPDATE resume_changes SET undone_at=? WHERE id=?").run(
          now,
          changeId,
        );
        // Restoring an exact earlier version makes that version's own inverse current again.
        sql(`UPDATE resume_changes SET expected_updated_at=?,after_stage_at=?
          WHERE job_id=? AND expected_updated_at=? AND after_stage=? AND after_stage_at=?
            AND after_move_id=? AND undone_at IS NULL`).run(
          now,
          stageStamp(jobId)!.stage_at,
          jobId,
          before.updated_at,
          change.before_stage,
          change.before_stage_at,
          change.after_move_id,
        );
        changed(jobId, [change.before_stage, change.after_stage]);
        return toStored(require(jobId));
      });
    },

    setLevel(jobId, level) {
      return store.transaction(() => {
        const row = read(jobId);
        const now = nextStamp(row?.updated_at);
        const stages = unapprove(jobId, now);
        const afterStage = stageStamp(jobId)!.stage;
        const afterStageAt = stageStamp(jobId)!.stage_at;
        const afterMoveId = moveMarker(jobId);
        // Only a completed `ready` resume can become a new restore point. If the
        // current row is queued, writing, or failed, keep any earlier ready
        // snapshot intact (with a fresh changeId so older undo tokens stay bound
        // to their exact change) and never fabricate a ready snapshot from an
        // unwritten/failed row.
        let previous: PreviousResume | null = null;
        if (row?.state === "ready") {
          previous = {
            changeId: randomUUID(),
            level: row.level,
            draft: row.draft_json
              ? compactDraftObjectForStorage(sql, JSON.parse(row.draft_json))
                  .value
              : null,
            approvedAt: row.approved_at,
            pdfPath: row.pdf_path,
            pdfSha256: row.pdf_sha256,
            afterStage,
            afterStageAt,
            afterMoveId,
          };
        } else if (row?.previous_json) {
          const existing = JSON.parse(row.previous_json) as PreviousResume;
          previous = {
            ...existing,
            changeId: randomUUID(),
            afterStage,
            afterStageAt,
            afterMoveId,
          };
        }
        const keepVerified =
          level !== "original" &&
          row !== undefined &&
          row.state !== "ready" &&
          hasVerifiedListingMarker(row.posting_result_json);
        sql(
          `INSERT INTO resumes (job_id, level, state, updated_at, posting_result_json, previous_json, recoverable_read)
           VALUES (?, ?, 'queued', ?, ?, ?, 0)
           ON CONFLICT (job_id) DO UPDATE SET level = excluded.level, state = 'queued',
             error = NULL, posting_result_json = excluded.posting_result_json, recoverable_read = 0, updated_at = excluded.updated_at, previous_json = excluded.previous_json,
             approved_at = NULL, pdf_path = NULL`,
        ).run(
          jobId,
          level,
          now,
          keepVerified ? VERIFIED_LISTING_JSON : null,
          previous ? JSON.stringify(previous) : null,
        );
        // A person's rewrite takes this draft out of unattended Daily work.
        sql("DELETE FROM daily_run_shortlist WHERE job_id = ?").run(jobId);
        sql(
          "UPDATE applications SET daily_run_owned = 0 WHERE job_id = ? AND daily_run_owned = 1",
        ).run(jobId);
        activeLeases.delete(jobId);
        changed(jobId, stages);
        return toStored(require(jobId));
      });
    },

    undoLevel(jobId, changeId) {
      return store.transaction(() => {
        const row = require(jobId);
        if (
          changeId &&
          (!row.previous_json ||
            (JSON.parse(row.previous_json) as PreviousResume).changeId !==
              changeId)
        )
          throw new ResumeChangedError(
            "This resume changed since that level change. Later edits were kept.",
          );
        if (!row.previous_json) return toStored(row);
        const previous = JSON.parse(row.previous_json) as PreviousResume;
        if (
          stageOf(jobId) !== previous.afterStage ||
          stageStamp(jobId)?.stage_at !== previous.afterStageAt ||
          moveMarker(jobId) !== previous.afterMoveId
        )
          throw new ResumeChangedError(
            "This resume changed since that level change. Later job moves were kept.",
          );
        const now = nextStamp(row.updated_at);
        const previousSha =
          previous.pdfSha256 ??
          (previous.pdfPath && previous.approvedAt !== null
            ? ((
                sql(
                  `SELECT sha256 FROM resume_pdf_assets
                   WHERE job_id = ? AND path = ? AND approved_at = ?
                   LIMIT 1`,
                ).get(jobId, previous.pdfPath, previous.approvedAt) as
                  | { sha256: string }
                  | undefined
              )?.sha256 ?? null)
            : null);
        const restoredPdfPath = previous.pdfPath
          ? rebaseResumePdfPath(previous.pdfPath, dataDir, {
              sha256: previousSha,
            })
          : previous.pdfPath;
        const restoredDraftJson = previous.draft
          ? JSON.stringify(
              compactDraftObjectForStorage(sql, previous.draft).value,
            )
          : null;
        sql(
          `UPDATE resumes SET level = ?, state = 'ready', error = NULL, posting_result_json = NULL, recoverable_read = 0, draft_json = ?,
             updated_at = ?, previous_json = NULL, approved_at = ?, pdf_path = ?
           WHERE job_id = ?`,
        ).run(
          previous.level,
          restoredDraftJson,
          now,
          previous.approvedAt,
          restoredPdfPath,
          jobId,
        );
        activeLeases.delete(jobId);
        const stages: JobStage[] = ["shortlisted"];
        if (previous.approvedAt !== null && stageOf(jobId) === "shortlisted") {
          sql(
            "UPDATE jobs SET stage = 'resume', stage_at = ?, fit_stale = 0 WHERE id = ?",
          ).run(now, jobId);
          stages.push("resume");
        }
        changed(jobId, stages);
        return toStored(require(jobId));
      });
    },

    saveListing(jobId, description, facts) {
      // Pre-writer live posting reads refresh description/facts for resume
      // writing on already-shortlisted jobs:
      // - Keep existing fit_stale untouched when fit-relevant listing text did
      //   not change, or when the row is already applied, closed, unscored, or
      //   already queued in a ready/explicit lane (fit_stale IN (1, 2, 5)).
      // - When the live posting read brings materially different description or
      //   card text on a scored fit_stale=0 row, mark it view-deferred
      //   (fit_stale=4) so bulk resume writes never trigger unsolicited
      //   mid-wave fit_batch calls while viewport requests (prioritizeFit /
      //   requestDeferredFits) and explicit rescores still pick up the change.
      const readFitListingFacts = (
        factsJson: string | null,
      ): {
        listingCardText: string | null;
        fullListingRead: boolean | null;
        atsAvailabilityKey: string | null;
        applyLinkRedirectKey: string | null;
        activeFeedAbsentSourceId: string | null;
      } => {
        const empty = {
          listingCardText: null,
          fullListingRead: null,
          atsAvailabilityKey: null,
          applyLinkRedirectKey: null,
          activeFeedAbsentSourceId: null,
        };
        if (!factsJson) return empty;
        try {
          const parsed: unknown = JSON.parse(factsJson);
          if (parsed && typeof parsed === "object") {
            const record = parsed as {
              listingCardText?: unknown;
              fullListingRead?: unknown;
              atsAvailabilityEvidence?: unknown;
              applyLinkRedirectEvidence?: unknown;
              activeFeedEvidence?: unknown;
            };
            const ats =
              record.atsAvailabilityEvidence &&
              typeof record.atsAvailabilityEvidence === "object"
                ? (record.atsAvailabilityEvidence as Record<string, unknown>)
                : null;
            const redirect =
              record.applyLinkRedirectEvidence &&
              typeof record.applyLinkRedirectEvidence === "object"
                ? (record.applyLinkRedirectEvidence as Record<string, unknown>)
                : null;
            const feed =
              record.activeFeedEvidence &&
              typeof record.activeFeedEvidence === "object"
                ? (record.activeFeedEvidence as Record<string, unknown>)
                : null;
            return {
              listingCardText:
                typeof record.listingCardText === "string"
                  ? record.listingCardText
                  : null,
              fullListingRead:
                typeof record.fullListingRead === "boolean"
                  ? record.fullListingRead
                  : null,
              atsAvailabilityKey: ats
                ? JSON.stringify({
                    provider: ats.provider ?? null,
                    requestedUrl: ats.requestedUrl ?? null,
                    observedUrl: ats.observedUrl ?? null,
                    reason: ats.reason ?? null,
                    status: ats.status ?? null,
                  })
                : null,
              applyLinkRedirectKey: redirect
                ? JSON.stringify({
                    requestedUrl: redirect.requestedUrl ?? null,
                    landedUrl: redirect.landedUrl ?? null,
                    differentHost: Boolean(redirect.differentHost),
                    genericOrNonPosting: Boolean(redirect.genericOrNonPosting),
                  })
                : null,
              activeFeedAbsentSourceId:
                feed?.absentFromLatestCompleteRead === true &&
                typeof feed.sourceId === "string"
                  ? feed.sourceId
                  : null,
            };
          }
        } catch {
          return empty;
        }
        return empty;
      };
      store.transaction(() => {
        const prior = sql(
          `SELECT j.stage, j.hide_owner, j.fit_score, j.fit_stale,
                  CASE WHEN ${FIT_LOCKED_JOB} THEN 1 ELSE 0 END AS fit_locked,
                  d.description, d.facts_json
           FROM jobs j
           LEFT JOIN job_details d ON d.job_id = j.id
           WHERE j.id = ?`,
        ).get(jobId) as
          | {
              stage: JobStage;
              hide_owner: string | null;
              fit_score: number;
              fit_stale: number;
              fit_locked: number;
              description: string | null;
              facts_json: string | null;
            }
          | undefined;
        sql(
          `UPDATE job_details SET description = ?, facts_json = json_patch(
             ?, json_object(
               'employerPageLocation', json_extract(facts_json, '$.employerPageLocation'),
               'employerPosting', json_extract(facts_json, '$.employerPosting'),
               'listingLocation', json_extract(facts_json, '$.listingLocation')
             )
           ) WHERE job_id = ?`,
        ).run(description, JSON.stringify(facts), jobId);
        // Keep listing_card_evidence.record_fingerprint synced so pre-writer
        // live refreshes never make unchanged ATS/board cards look mutated on
        // the next discovery cycle.
        syncListingCardRecordFingerprint(sql, jobId);
        if (prior === undefined) return;
        if (prior.fit_locked === 1) {
          sql(
            "UPDATE jobs SET fit_stale = 0 WHERE id = ? AND fit_stale <> 0",
          ).run(jobId);
          return;
        }
        const updated = sql(
          "SELECT description, facts_json FROM job_details WHERE job_id = ?",
        ).get(jobId) as
          | { description: string | null; facts_json: string | null }
          | undefined;
        const priorFacts = readFitListingFacts(prior.facts_json);
        const updatedFacts = readFitListingFacts(updated?.facts_json ?? null);
        const listingContentChanged =
          (updated?.description ?? null) !== prior.description ||
          updatedFacts.listingCardText !== priorFacts.listingCardText ||
          updatedFacts.fullListingRead !== priorFacts.fullListingRead ||
          updatedFacts.atsAvailabilityKey !== priorFacts.atsAvailabilityKey ||
          updatedFacts.applyLinkRedirectKey !==
            priorFacts.applyLinkRedirectKey ||
          updatedFacts.activeFeedAbsentSourceId !==
            priorFacts.activeFeedAbsentSourceId;
        const nextFitStale =
          prior.hide_owner === "closed_listing" ||
          prior.fit_score < 0 ||
          prior.fit_stale !== 0
            ? prior.fit_stale
            : listingContentChanged
              ? 4
              : 0;
        sql("UPDATE jobs SET fit_stale = ? WHERE id = ?").run(
          nextFitStale,
          jobId,
        );
      });
    },

    approve(jobId, pdfPath, sha256, expectedUpdatedAt) {
      return store.transaction(() => {
        const row = require(jobId);
        if (
          expectedUpdatedAt !== undefined &&
          iso(row.updated_at) !== expectedUpdatedAt
        )
          throw new ResumeChangedError(
            "This resume changed since approval started. The newer draft was kept; read it before approving.",
          );
        if (row.state !== "ready") {
          throw new Error("This resume is still being written.");
        }
        if (row.approved_at !== null) return { ...toStored(row), undoId: null };
        const beforeStage = stageStamp(jobId)!;
        const now = Math.max(Date.now(), row.updated_at + 1);
        const resolvedPdfPath = pdfPath
          ? rebaseResumePdfPath(pdfPath, dataDir, { sha256 })
          : pdfPath;
        sql(
          `UPDATE resumes SET approved_at = ?, pdf_path = ?, previous_json = NULL, updated_at = ?
           WHERE job_id = ?`,
        ).run(now, resolvedPdfPath, now, jobId);
        if (resolvedPdfPath && sha256)
          sql(
            "INSERT OR REPLACE INTO resume_pdf_assets(job_id,path,approved_at,sha256) VALUES(?,?,?,?)",
          ).run(jobId, resolvedPdfPath, now, sha256);
        const stages: JobStage[] = ["shortlisted"];
        if (stageOf(jobId) === "shortlisted") {
          sql(
            "UPDATE jobs SET stage = 'resume', stage_at = ?, fit_stale = 0 WHERE id = ?",
          ).run(now, jobId);
          stages.push("resume");
        }
        changed(jobId, stages);
        return recordChange(row, beforeStage);
      });
    },
  };
}
