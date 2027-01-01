import type { DatabaseSync } from "node:sqlite";
import { createStatements } from "../shared/statements";
import {
  compactStoredResumeDraftJson,
  compactStoredPreviousJson,
  compactStoredResumeChangeBeforeJson,
} from "./resume-source-refs";

const VACUUM_MIN_BYTES_SAVED = 1024 * 1024;

const VACUUM_MIN_FREELIST_BYTES = 4 * 1024 * 1024;

interface ResumeSourceRefsMigrationReport {
  migratedResumes: number;
  migratedPrevious: number;
  migratedChanges: number;
  bytesSaved: number;
  reclaimPending: boolean;
}

interface MigrateResumeSourceRefsOptions {
  /** Skip table scans when `resume_source_refs_meta.migrated = 1`. */
  skipIfMigrated?: boolean;
}

function readFreelistBytes(db: DatabaseSync): number {
  const { freelist_count: freelistCount } = db
    .prepare("PRAGMA freelist_count")
    .get() as { freelist_count: number };
  const { page_size: pageSize } = db.prepare("PRAGMA page_size").get() as {
    page_size: number;
  };
  return freelistCount * pageSize;
}

/** Rewrites each row that still holds its refs inline, and counts it. */
function compactSavedRows(
  db: DatabaseSync,
  report: ResumeSourceRefsMigrationReport,
): void {
  const draftRows = db
    .prepare(
      `SELECT job_id, draft_json
       FROM resumes
       WHERE draft_json IS NOT NULL
         AND instr(draft_json, '"sourceKind"') > 0`,
    )
    .all() as { job_id: number; draft_json: string }[];

  const previousRows = db
    .prepare(
      `SELECT job_id, previous_json
       FROM resumes
       WHERE previous_json IS NOT NULL
         AND instr(previous_json, '"sourceKind"') > 0`,
    )
    .all() as { job_id: number; previous_json: string }[];

  const changeRows = db
    .prepare(
      `SELECT id, before_json
       FROM resume_changes
       WHERE before_json IS NOT NULL
         AND instr(before_json, 'sourceKind') > 0`,
    )
    .all() as { id: string; before_json: string }[];

  if (
    draftRows.length > 0 ||
    previousRows.length > 0 ||
    changeRows.length > 0
  ) {
    const sql = createStatements(db);
    const contentCache = new Map<string, number>();
    const existingRefs = sql(
      "SELECT id, hash FROM resume_source_refs",
    ).all() as { id: number; hash: string }[];
    for (const row of existingRefs) contentCache.set(row.hash, row.id);

    const updateDraft = sql(
      "UPDATE resumes SET draft_json = ? WHERE job_id = ?",
    );
    for (const row of draftRows) {
      const compacted = compactStoredResumeDraftJson(
        sql,
        row.draft_json,
        contentCache,
      );
      if (compacted !== row.draft_json) {
        updateDraft.run(compacted, row.job_id);
        report.migratedResumes++;
        report.bytesSaved += Math.max(
          0,
          Buffer.byteLength(row.draft_json, "utf8") -
            Buffer.byteLength(compacted, "utf8"),
        );
      }
    }

    const updatePrevious = sql(
      "UPDATE resumes SET previous_json = ? WHERE job_id = ?",
    );
    for (const row of previousRows) {
      const compacted = compactStoredPreviousJson(
        sql,
        row.previous_json,
        contentCache,
      );
      if (compacted && compacted !== row.previous_json) {
        updatePrevious.run(compacted, row.job_id);
        report.migratedPrevious++;
        report.bytesSaved += Math.max(
          0,
          Buffer.byteLength(row.previous_json, "utf8") -
            Buffer.byteLength(compacted, "utf8"),
        );
      }
    }

    const updateChange = sql(
      "UPDATE resume_changes SET before_json = ? WHERE id = ?",
    );
    for (const row of changeRows) {
      const compacted = compactStoredResumeChangeBeforeJson(
        sql,
        row.before_json,
        contentCache,
      );
      if (compacted !== row.before_json) {
        updateChange.run(compacted, row.id);
        report.migratedChanges++;
        report.bytesSaved += Math.max(
          0,
          Buffer.byteLength(row.before_json, "utf8") -
            Buffer.byteLength(compacted, "utf8"),
        );
      }
    }
  }
}

/**
 * Idempotent migration that deduplicates legacy inline `sourceRefs` across
 * `resumes.draft_json`, `resumes.previous_json`, and `resume_changes.before_json`.
 * Records migration and pending-reclaim state in `resume_source_refs_meta` so
 * steady-state opens (`skipIfMigrated: true`) perform zero table scans while
 * still retrying interrupted or busy space reclaim.
 */
export function migrateResumeSourceRefs(
  db: DatabaseSync,
  options: MigrateResumeSourceRefsOptions = {},
): ResumeSourceRefsMigrationReport {
  const meta = db
    .prepare(
      "SELECT migrated, reclaim_pending FROM resume_source_refs_meta WHERE id = 1",
    )
    .get() as { migrated: number; reclaim_pending: number } | undefined;

  if (options.skipIfMigrated && meta?.migrated === 1) {
    return {
      migratedResumes: 0,
      migratedPrevious: 0,
      migratedChanges: 0,
      bytesSaved: 0,
      reclaimPending: meta.reclaim_pending === 1,
    };
  }

  const report: ResumeSourceRefsMigrationReport = {
    migratedResumes: 0,
    migratedPrevious: 0,
    migratedChanges: 0,
    bytesSaved: 0,
    reclaimPending: meta?.reclaim_pending === 1,
  };

  compactSavedRows(db, report);

  const migratedAny =
    report.migratedResumes + report.migratedPrevious + report.migratedChanges >
    0;
  if (
    migratedAny &&
    (report.bytesSaved >= VACUUM_MIN_BYTES_SAVED ||
      readFreelistBytes(db) >= VACUUM_MIN_FREELIST_BYTES)
  ) {
    report.reclaimPending = true;
  }

  db.prepare(
    `INSERT INTO resume_source_refs_meta (id, migrated, reclaim_pending)
     VALUES (1, 1, ?)
     ON CONFLICT (id) DO UPDATE SET
       migrated = 1,
       reclaim_pending = excluded.reclaim_pending`,
  ).run(report.reclaimPending ? 1 : 0);

  return report;
}

/**
 * Reclaims freed SQLite pages after a substantial `sourceRefs` migration.
 * Checks `PRAGMA wal_checkpoint(TRUNCATE)` for busy readers and keeps
 * `reclaim_pending = 1` until both `VACUUM` and WAL truncation succeed so
 * interrupted or contended reclaims retry on the next store open.
 */
export function reclaimMigratedResumeSpace(
  db: DatabaseSync,
  report: ResumeSourceRefsMigrationReport,
): boolean {
  if (!report.reclaimPending || db.isTransaction) return false;

  try {
    db.exec("VACUUM");
    const checkpoint = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as
      | { busy?: number; log?: number; checkpointed?: number }
      | undefined;
    if (checkpoint && checkpoint.busy !== 0) {
      return false;
    }
    db.prepare(
      "UPDATE resume_source_refs_meta SET reclaim_pending = 0 WHERE id = 1",
    ).run();
    return true;
  } catch {
    // Migrated rows are already durably committed; keep reclaim_pending = 1 to retry on next open.
    return false;
  }
}
