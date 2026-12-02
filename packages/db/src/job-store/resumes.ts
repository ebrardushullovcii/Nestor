import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  ResumeDraftSchema,
  type JobFilter,
  type JobListingFacts,
  type JobStage,
  type ResumeDraft,
  type ResumeLevel,
  type ResumeState,
  type ResumeStatus,
  type ShortlistedApplication,
  type StoredResume,
  type ResumeChangeResult,
} from "@nestor/contracts";

import type { JobStore } from "./job-store";
import { toFilterSql } from "./job-list";
import {
  APPLICATION_NOT_SENT_BY_PERSON,
  STOPPED_WITHOUT_RECORDED_REASON,
} from "./application-schema";

/** Apply takes a ready resume from either Shortlisted tab, including Original. */
export const HAS_READY_RESUME = `j.stage IN ('shortlisted', 'resume') AND EXISTS (
  SELECT 1 FROM resumes r WHERE r.job_id = j.id AND r.state = 'ready')`;

/**
 * A bulk choice can start a new application or retry an ordinary failure or
 * cancellation. Declines and legacy stops with a reason are retried by name.
 */
export const CAN_QUEUE_BULK_APPLICATION = `NOT EXISTS (
  SELECT 1 FROM applications a WHERE a.job_id = j.id AND NOT (
    a.submitted_at IS NULL AND a.disposition IS NULL AND a.posting_closed = 0
    AND (a.state = 'failed' OR (a.state = 'stopped'
      AND COALESCE(trim(a.error), '') IN (
        '', '${STOPPED_WITHOUT_RECORDED_REASON}', '${APPLICATION_NOT_SENT_BY_PERSON}'
      )))
  ))`;

type ResumeRow = {
  job_id: number;
  level: ResumeLevel;
  state: ResumeState;
  updated_at: number;
  error: string | null;
  draft_json: string | null;
  previous_json: string | null;
  approved_at: number | null;
  pdf_path: string | null;
  pdf_sha256: string | null;
};

type PreviousResume = {
  changeId: string;
  level: ResumeLevel;
  draft: ResumeDraft | null;
  approvedAt: number | null;
  pdfPath: string | null;
  afterStage: JobStage;
  afterStageAt: number;
  afterMoveId: number;
};
type StageStamp = { stage: JobStage; stage_at: number };
const providerWaits = new WeakMap<JobStore, Set<number>>();
const rebasedStores = new WeakSet<JobStore>();
const rebasedArtifactStores = new WeakSet<JobStore>();

const RESUME_DOCS_MARKER = "/documents/resumes/";
const RELATIVE_RESUME_DOCS_PREFIX = "documents/resumes/";
const LEGACY_TMP_VERIFY_PREFIX = /^\/(?:private\/)?tmp\/nestor-verify-[^/]+\//iu;

export function profileDataDirectory(store: JobStore): string | null {
  const rows = store.sql("PRAGMA database_list").all() as {
    name: string;
    file: string;
  }[];
  const mainFile = rows.find((row) => row.name === "main")?.file;
  return mainFile ? path.dirname(mainFile) : null;
}

/**
 * Resolves a stored resume PDF path against the active profile data directory
 * when it is relative or points to a relocated `/documents/resumes/...` or
 * legacy `/tmp/nestor-verify-<id>/...` path whose original location no longer
 * exists on disk.
 */
export function rebaseResumePdfPath(
  storedPath: string,
  dataDir: string | null,
): string {
  if (!dataDir || !storedPath) return storedPath;
  const normalized = storedPath.replaceAll("\\", "/");
  let relativeSubpath: string | null = null;
  let isRelative = false;
  if (normalized.startsWith(RELATIVE_RESUME_DOCS_PREFIX)) {
    relativeSubpath = normalized.slice(RELATIVE_RESUME_DOCS_PREFIX.length);
    isRelative = true;
  } else {
    const markerIndex = normalized.lastIndexOf(RESUME_DOCS_MARKER);
    if (markerIndex !== -1) {
      relativeSubpath = normalized.slice(
        markerIndex + RESUME_DOCS_MARKER.length,
      );
    }
  }
  if (relativeSubpath) {
    const segments = relativeSubpath.split("/").filter(Boolean);
    if (segments.length === 0 || segments.some((segment) => segment === "..")) {
      return storedPath;
    }
    const rebased = path.join(dataDir, "documents", "resumes", ...segments);
    if (isRelative) return rebased;
    if (path.resolve(storedPath) === path.resolve(rebased)) return storedPath;
    return !existsSync(storedPath) && existsSync(rebased)
      ? rebased
      : storedPath;
  }
  if (LEGACY_TMP_VERIFY_PREFIX.test(normalized) && !existsSync(storedPath)) {
    const baseName = path.posix.basename(normalized);
    if (baseName && baseName !== "." && baseName !== "..") {
      for (const candidate of [
        path.join(dataDir, "documents", "resumes", "generated", baseName),
        path.join(dataDir, "documents", "resumes", baseName),
      ]) {
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return storedPath;
}

/**
 * Re-homes legacy `/tmp/nestor-verify-<id>/...` and relocated `/documents/resumes/...`
 * paths inside `application_details.resume_artifact_json` when the matching file
 * exists in the active profile documents directory, preserving valid JSON.
 */
export function rebaseApplicationResumeArtifacts(store: JobStore): void {
  const dataDir = profileDataDirectory(store);
  if (!dataDir || rebasedArtifactStores.has(store)) return;
  rebasedArtifactStores.add(store);
  const { sql } = store;
  const rows = sql(
    `SELECT application_id, json_extract(resume_artifact_json, '$.filePath') AS file_path
     FROM application_details
     WHERE json_valid(resume_artifact_json)
       AND json_extract(resume_artifact_json, '$.filePath') IS NOT NULL`,
  ).all() as { application_id: number; file_path: string }[];
  const updates = rows
    .map((row) => ({
      applicationId: row.application_id,
      oldPath: row.file_path,
      rebased: rebaseResumePdfPath(row.file_path, dataDir),
    }))
    .filter(({ oldPath, rebased }) => rebased !== oldPath);
  if (updates.length === 0) return;
  store.transaction(() => {
    for (const { applicationId, rebased } of updates) {
      sql(
        `UPDATE application_details
         SET resume_artifact_json = json_set(resume_artifact_json, '$.filePath', ?)
         WHERE application_id = ?`,
      ).run(rebased, applicationId);
    }
  });
}

const iso = (ms: number | null) =>
  ms === null ? null : new Date(ms).toISOString();

function toStoredResume(row: ResumeRow, dataDir: string | null): StoredResume {
  const previous = row.previous_json
    ? (JSON.parse(row.previous_json) as PreviousResume)
    : null;
  return {
    jobId: row.job_id,
    level: row.level,
    state: row.state,
    approvedAt: iso(row.approved_at),
    error: row.error,
    draft: row.draft_json
      ? ResumeDraftSchema.parse(JSON.parse(row.draft_json))
      : null,
    updatedAt: new Date(row.updated_at).toISOString(),
    previousLevel: previous?.level ?? null,
    levelChangeId: previous?.changeId ?? null,
    pdfPath: row.pdf_path ? rebaseResumePdfPath(row.pdf_path, dataDir) : null,
    pdfSha256: row.pdf_sha256,
  };
}

/** A save that lost to a newer one. The editor reloads and keeps going. */
export class ResumeChangedError extends Error {
  override readonly name = "ResumeChangedError";
}

export interface ResumeStore {
  /** Shortlisted jobs whose resume still has to be written, oldest first. */
  listUnwritten(limit: number, excludedIds?: ReadonlySet<number>): number[];
  /** The list rows' resume status, for the ids on screen. */
  statuses(ids: readonly number[]): Map<number, ResumeStatus>;
  /** Ready resumes matching the whole filter, including beyond the loaded page. */
  countReady(filter: JobFilter, bulk?: boolean): number;
  bulkApplyReadyIds(ids: readonly number[]): Set<number>;
  /** Each job's newest application Apply has not finished, for the ids on screen. */
  openApplications(ids: readonly number[]): Map<number, ShortlistedApplication>;
  get(jobId: number): StoredResume | null;

  /**
   * Starts writing a shortlisted job's resume at its saved level, or at
   * `level` when it has none yet. Null when the job is not shortlisted or its
   * resume is no longer waiting.
   */
  startWriting(jobId: number, level: ResumeLevel): ResumeLevel | null;
  /** Keeps a finished write, unless the job left Shortlisted meanwhile. */
  finishWriting(jobId: number, draft: ResumeDraft | null): boolean;
  failWriting(jobId: number, error: string): void;
  /** Shortlisted jobs whose resume failed, oldest failure first, with why. */
  listFailed(): { jobId: number; error: string | null }[];
  /** Puts a failed write back in the queue at its own level. True when it was failed. */
  requeueFailed(jobId: number): boolean;
  setProviderWaiting(jobId: number, waiting: boolean): void;
  /**
   * Puts a stopped write back in the queue: one job's, or with no id every
   * write a closed app left behind.
   */
  requeue(jobId?: number): void;
  parkWriting(jobId: number, error: string): void;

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
  const toStored = (row: ResumeRow) => toStoredResume(row, dataDir);
  if (dataDir && !rebasedStores.has(store)) {
    rebasedStores.add(store);
    const assetRows = sql(
      "SELECT job_id, path, approved_at, sha256 FROM resume_pdf_assets",
    ).all() as {
      job_id: number;
      path: string;
      approved_at: number;
      sha256: string;
    }[];
    const assetUpdates = assetRows
      .map((row) => ({
        row,
        rebased: rebaseResumePdfPath(row.path, dataDir),
      }))
      .filter(({ row, rebased }) => rebased !== row.path);
    const resumeRows = sql(
      "SELECT job_id, pdf_path FROM resumes WHERE pdf_path IS NOT NULL",
    ).all() as { job_id: number; pdf_path: string }[];
    const resumeUpdates = resumeRows
      .map((row) => ({
        row,
        rebased: rebaseResumePdfPath(row.pdf_path, dataDir),
      }))
      .filter(({ row, rebased }) => rebased !== row.pdf_path);
    if (assetUpdates.length > 0 || resumeUpdates.length > 0) {
      store.transaction(() => {
        for (const { row, rebased } of assetUpdates) {
          sql(
            "INSERT OR REPLACE INTO resume_pdf_assets(job_id,path,approved_at,sha256) VALUES(?,?,?,?)",
          ).run(row.job_id, rebased, row.approved_at, row.sha256);
          sql(
            "DELETE FROM resume_pdf_assets WHERE job_id = ? AND path = ? AND approved_at = ?",
          ).run(row.job_id, row.path, row.approved_at);
        }
        for (const { row, rebased } of resumeUpdates) {
          sql(
            "UPDATE resumes SET pdf_path = ? WHERE job_id = ? AND pdf_path = ?",
          ).run(rebased, row.job_id, row.pdf_path);
        }
      });
    }
  }
  rebaseApplicationResumeArtifacts(store);
  let waiting = providerWaits.get(store);
  if (!waiting) {
    waiting = new Set();
    providerWaits.set(store, waiting);
  }
  const providerWaiting = waiting;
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
    sql(`INSERT INTO resume_changes(id,job_id,before_json,before_stage,before_stage_at,after_stage,after_stage_at,after_move_id,expected_updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(
      undoId,
      before.job_id,
      JSON.stringify(before),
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
      const resolvedPath = rebaseResumePdfPath(row.pdf_path, dataDir);
      if (resolvedPath !== row.pdf_path) {
        sql("UPDATE resumes SET pdf_path = ? WHERE job_id = ? AND pdf_path = ?").run(
          resolvedPath,
          jobId,
          row.pdf_path,
        );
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
      return (
        sql(
          `SELECT pdf_path AS path FROM resumes WHERE pdf_path IS NOT NULL
           UNION SELECT path FROM resume_pdf_assets
           UNION SELECT json_extract(before_json, '$.pdf_path') FROM resume_changes
             WHERE undone_at IS NULL AND json_extract(before_json, '$.pdf_path') IS NOT NULL
           UNION SELECT json_extract(previous_json, '$.pdfPath') FROM resumes
             WHERE json_extract(previous_json, '$.pdfPath') IS NOT NULL
           UNION SELECT json_extract(resume_artifact_json, '$.filePath') FROM application_details
             WHERE json_extract(resume_artifact_json, '$.filePath') IS NOT NULL
           UNION SELECT json_extract(resume_artifact_json, '$.filePath') FROM application_resume_archive
             WHERE json_extract(resume_artifact_json, '$.filePath') IS NOT NULL`,
        ).all() as { path: string }[]
      ).map((row) => rebaseResumePdfPath(row.path, dataDir));
    },
    applicationResumeFile(identity) {
      const row = sql(
        `SELECT json_extract(resume_artifact_json, '$.filePath') AS path,
           json_extract(resume_artifact_json, '$.sha256') AS sha256
         FROM application_details
         WHERE json_extract(resume_artifact_json, '$.exportArtifactId') = ?
           AND json_extract(resume_artifact_json, '$.sha256') IS NOT NULL
         LIMIT 1`,
      ).get(identity) as { path: string; sha256: string } | undefined;
      return row
        ? { ...row, path: rebaseResumePdfPath(row.path, dataDir) }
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
        `SELECT job_id, level, state, approved_at, error FROM resumes
         WHERE job_id IN (SELECT value FROM json_each(?))`,
      ).all(JSON.stringify(ids)) as ResumeRow[];
      return new Map(
        rows.map((row) => [
          row.job_id,
          {
            level: row.level,
            state: row.state,
            approvedAt: iso(row.approved_at),
            error: row.error,
            ...(row.state === "writing" && providerWaiting.has(row.job_id)
              ? { providerWaiting: true }
              : {}),
          },
        ]),
      );
    },

    countReady(filter, bulk = false) {
      const { where, params } = toFilterSql(filter);
      const eligible = bulk ? `AND ${CAN_QUEUE_BULK_APPLICATION}` : "";
      return (
        sql(
          `SELECT count(*) AS n FROM jobs j WHERE ${where} AND ${HAS_READY_RESUME} ${eligible}`,
        ).get(...params) as { n: number }
      ).n;
    },

    bulkApplyReadyIds(ids) {
      const rows = sql(
        `SELECT j.id FROM jobs j WHERE j.id IN (SELECT value FROM json_each(?))
          AND ${HAS_READY_RESUME} AND ${CAN_QUEUE_BULK_APPLICATION}`,
      ).all(JSON.stringify(ids)) as { id: number }[];
      return new Set(rows.map((row) => row.id));
    },

    openApplications(ids) {
      const rows = sql(
        `SELECT a.job_id, a.id, CASE WHEN a.posting_closed=1 THEN 'closed' ELSE a.state END AS state, a.error, a.updated_at FROM applications a
         WHERE a.job_id IN (SELECT value FROM json_each(?))
           AND (a.posting_closed=1 OR a.state IN ('queued','running','submitting','uncertain','ready','needs_you')
             OR (a.state = 'failed' AND a.disposition IS NULL AND a.submitted_at IS NULL))
           AND a.id = (SELECT max(b.id) FROM applications b WHERE b.job_id = a.job_id)`,
      ).all(JSON.stringify(ids)) as {
        job_id: number;
        id: number;
        state: string;
        error: string | null;
        updated_at: number;
      }[];
      return new Map(
        rows.map((row) => [
          row.job_id,
          row.state === "failed" || row.state === "closed"
            ? {
                id: row.id,
                status: row.state,
                reason: row.error,
                triedAt: new Date(row.updated_at).toISOString(),
              }
            : {
                id: row.id,
                status:
                  row.state === "ready" || row.state === "needs_you"
                    ? row.state
                    : "applying",
              },
        ]),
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
        sql(
          `INSERT INTO resumes (job_id, level, state, updated_at) VALUES (?, ?, 'writing', ?)
           ON CONFLICT (job_id) DO UPDATE SET state = 'writing', error = NULL, updated_at = excluded.updated_at`,
        ).run(jobId, writing, Date.now());
        changed(jobId);
        return writing;
      });
    },

    finishWriting(jobId, draft) {
      return store.transaction(() => {
        const row = read(jobId);
        if (stageOf(jobId) !== "shortlisted" || row?.state !== "writing") {
          return false;
        }
        sql(
          `UPDATE resumes SET state = 'ready', error = NULL, draft_json = ?, updated_at = ?
           WHERE job_id = ?`,
        ).run(draft ? JSON.stringify(draft) : null, Date.now(), jobId);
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

    failWriting(jobId, error) {
      store.transaction(() => {
        const result = sql(
          `UPDATE resumes SET state = 'failed', error = ?, updated_at = ?
           WHERE job_id = ? AND state = 'writing'
             AND EXISTS (SELECT 1 FROM jobs j WHERE j.id = resumes.job_id AND j.stage <> 'applied')`,
        ).run(error, Date.now(), jobId);
        if (Number(result.changes) > 0) changed(jobId);
      });
    },

    listFailed() {
      return (
        sql(
          `SELECT r.job_id, r.error FROM resumes r JOIN jobs j ON j.id = r.job_id
           WHERE r.state = 'failed' AND j.stage = 'shortlisted'
           ORDER BY r.updated_at, r.job_id`,
        ).all() as { job_id: number; error: string | null }[]
      ).map((row) => ({ jobId: row.job_id, error: row.error }));
    },

    requeueFailed(jobId) {
      return store.transaction(() => {
        const result = sql(
          `UPDATE resumes SET state = 'queued', error = NULL, updated_at = ?
           WHERE job_id = ? AND state = 'failed'`,
        ).run(Date.now(), jobId);
        if (Number(result.changes) === 0) return false;
        changed(jobId);
        return true;
      });
    },

    requeue(jobId) {
      if (jobId === undefined) {
        sql(
          "UPDATE resumes SET state = 'queued' WHERE state = 'writing'",
        ).run();
        return;
      }
      sql(
        "UPDATE resumes SET state = 'queued' WHERE job_id = ? AND state = 'writing'",
      ).run(jobId);
    },

    parkWriting(jobId, error) {
      store.transaction(() => {
        const result = sql(
          `UPDATE resumes SET state = 'queued', error = ?, updated_at = ?
           WHERE job_id = ? AND state = 'writing'`,
        ).run(error, Date.now(), jobId);
        if (result.changes) changed(jobId);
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
        ).run(JSON.stringify(draft), now, jobId);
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
        const now = Math.max(Date.now(), row.updated_at + 1);
        sql(`UPDATE resumes SET level=?,state=?,error=?,draft_json=?,previous_json=?,
          approved_at=?,pdf_path=?,updated_at=? WHERE job_id=?`).run(
          before.level,
          before.state,
          before.error,
          before.draft_json,
          before.previous_json,
          before.approved_at,
          before.pdf_path,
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
        const now = Date.now();
        const stages = unapprove(jobId, now);
        const previous: PreviousResume | null = row
          ? {
              changeId: randomUUID(),
              level: row.level,
              draft: row.draft_json
                ? (JSON.parse(row.draft_json) as ResumeDraft)
                : null,
              approvedAt: row.approved_at,
              pdfPath: row.pdf_path,
              afterStage: stageStamp(jobId)!.stage,
              afterStageAt: stageStamp(jobId)!.stage_at,
              afterMoveId: moveMarker(jobId),
            }
          : null;
        sql(
          `INSERT INTO resumes (job_id, level, state, updated_at, previous_json)
           VALUES (?, ?, 'queued', ?, ?)
           ON CONFLICT (job_id) DO UPDATE SET level = excluded.level, state = 'queued',
             error = NULL, updated_at = excluded.updated_at, previous_json = excluded.previous_json,
             approved_at = NULL, pdf_path = NULL`,
        ).run(jobId, level, now, previous ? JSON.stringify(previous) : null);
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
        const now = Date.now();
        sql(
          `UPDATE resumes SET level = ?, state = 'ready', error = NULL, draft_json = ?,
             updated_at = ?, previous_json = NULL, approved_at = ?, pdf_path = ?
           WHERE job_id = ?`,
        ).run(
          previous.level,
          previous.draft ? JSON.stringify(previous.draft) : null,
          now,
          previous.approvedAt,
          previous.pdfPath,
          jobId,
        );
        const stages: JobStage[] = ["shortlisted"];
        if (previous.approvedAt !== null && stageOf(jobId) === "shortlisted") {
          sql(
            "UPDATE jobs SET stage = 'resume', stage_at = ? WHERE id = ?",
          ).run(now, jobId);
          stages.push("resume");
        }
        changed(jobId, stages);
        return toStored(require(jobId));
      });
    },

    saveListing(jobId, description, facts) {
      sql(
        `UPDATE job_details SET description = ?, facts_json = json_patch(
           ?, json_object(
             'employerPageLocation', json_extract(facts_json, '$.employerPageLocation'),
             'listingLocation', json_extract(facts_json, '$.listingLocation')
           )
         ) WHERE job_id = ?`,
      ).run(description, JSON.stringify(facts), jobId);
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
        if (row.approved_at !== null)
          return { ...toStored(row), undoId: null };
        const beforeStage = stageStamp(jobId)!;
        const now = Math.max(Date.now(), row.updated_at + 1);
        const resolvedPdfPath = pdfPath
          ? rebaseResumePdfPath(pdfPath, dataDir)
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
            "UPDATE jobs SET stage = 'resume', stage_at = ? WHERE id = ?",
          ).run(now, jobId);
          stages.push("resume");
        }
        changed(jobId, stages);
        return recordChange(row, beforeStage);
      });
    },
  };
}
