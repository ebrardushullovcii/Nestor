import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, renameSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { migrateHideOwners } from "../fit/fit";
import { registerFitCountsCache } from "../fit/fit-counts";
import { registerReviewCache } from "../jobs/review/saved-job-review";
import { registerEmployerHold } from "../needs-you/employers/employer-needs-you-hold";
import { registerApplicationJournal } from "../sends/records/application-detail-journal";
import { createStatements, type Statements } from "../shared/statements";
import { registerShortlistReads } from "../status/shortlist-status";
import { registerApplicationStatus } from "../status/status";
import {
  addMissingColumns,
  closingOnFailure,
  openDatabase,
  readVersion,
} from "./open-database";
import {
  backfillProofBankProvenance,
  markProofBankProvenanceBackfilled,
} from "./migrations/proof-bank-backfill";
import { JOB_STORE_KEPT_FROM_VERSION, JOB_STORE_SCHEMA } from "./schema";
import { JOB_STORE_ADDED_COLUMNS, type AddedColumn } from "./tables/added-columns";
import { reconcileLegacyJobStore } from "./reconciliation/reconcile";
import {
  migrateTrackerEventsForAssessments,
  migrateTrackerReplyTablesForAssessmentCompleted,
  migrateTrackerStatuses,
} from "./migrations/tracker-migrations";
import { migrateJobHideOwners } from "./migrations/jobs-migrations";
import {
  migrateNeedsYouKinds,
  migrateSiteQuotaCooldowns,
  reopenUnreadReceiptMisses,
} from "./migrations/application-migrations";
import {
  migrateResumeSourceRefs,
  reclaimMigratedResumeSpace,
} from "../documents/migrate-source-refs";

/**
 * Opens the file at `filePath` (or `":memory:"`) on the current layout,
 * keeping every row. An unsupported development layout is retained under a
 * separate filename before creating the current layout.
 */
export function openStoreFile(filePath: string): {
  db: DatabaseSync;
  sql: Statements;
  /** The file had no tables before this open. */
  wasEmpty: boolean;
} {
  const inMemory = filePath === ":memory:";
  if (!inMemory) mkdirSync(path.dirname(filePath), { recursive: true });
  let db = openDatabase(filePath);
  const found = closingOnFailure(db, () => readVersion(db));
  if (
    !found.empty &&
    found.version < JOB_STORE_KEPT_FROM_VERSION &&
    !inMemory
  ) {
    db.close();
    const retained = `${filePath}.pre-row-store-${randomUUID()}.sqlite`;
    for (const suffix of ["", "-wal", "-shm"]) {
      if (existsSync(`${filePath}${suffix}`))
        renameSync(`${filePath}${suffix}`, `${retained}${suffix}`);
    }
    db = openDatabase(filePath);
  }
  const sql = closingOnFailure(db, () => {
    updateLayout(db, found, inMemory);
    if (!inMemory) keepPrivate(filePath);
    const statements = createStatements(db);
    registerReviewCache(statements, db);
    registerApplicationJournal(statements, db);
    registerFitCountsCache(statements, db);
    registerShortlistReads(db);
    registerEmployerHold(db, statements);
    registerApplicationStatus(db, statements);
    migrateHideOwners(statements);
    return statements;
  });
  return { db, sql, wasEmpty: found.empty };
}

/** Brings the tables and their rows to the current layout in one transaction. */
function updateLayout(
  db: DatabaseSync,
  found: { version: number; empty: boolean },
  inMemory: boolean,
): void {
  // SQLite table replacement must keep rows whose foreign keys name it.
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("BEGIN IMMEDIATE");
  // Columns first: a new index in the schema may cover a new column.
  const addedColumns = addMissingColumns(db, JOB_STORE_ADDED_COLUMNS);
  migrateNeedsYouKinds(db);
  migrateTrackerStatuses(db);
  migrateJobHideOwners(db);
  migrateSiteQuotaCooldowns(db);
  migrateTrackerEventsForAssessments(db);
  migrateTrackerReplyTablesForAssessmentCompleted(db);
  for (const ddl of JOB_STORE_SCHEMA) db.exec(ddl);
  if (!found.empty) reconcileLegacyJobStore(db);
  reopenUnreadReceiptMisses(db);
  updateRowsForNewColumns(db, addedColumns);
  const proofBankColumnsAdded = addedColumns.some(
    (entry) => entry.table === "profile_proof_bank",
  );
  if (found.empty) {
    markProofBankProvenanceBackfilled(db);
  } else {
    backfillProofBankProvenance(db, {
      skipIfMigrated: !proofBankColumnsAdded,
    });
  }
  const sourceRefsMigration = !found.empty
    ? migrateResumeSourceRefs(db, { skipIfMigrated: true })
    : null;
  if (found.version < JOB_STORE_KEPT_FROM_VERSION)
    db.exec(`PRAGMA user_version = ${JOB_STORE_KEPT_FROM_VERSION}`);
  db.exec("COMMIT; PRAGMA foreign_keys = ON");
  if (!inMemory && sourceRefsMigration) {
    reclaimMigratedResumeSpace(db, sourceRefsMigration);
  }
}

/** Fills columns this open just added from what the rows already say. */
function updateRowsForNewColumns(
  db: DatabaseSync,
  addedColumns: readonly AddedColumn[],
): void {
  if (
    addedColumns.some(
      (entry) =>
        entry.table === "tracker_reply_checks" &&
        entry.column === "reviewed_through",
    )
  ) {
    // Before changes were marked reviewed, only the latest check's own
    // changes were offered for review. Keep it that way on upgrade.
    db.exec(`UPDATE tracker_reply_checks SET reviewed_through = COALESCE((
        SELECT MAX(c.undo_id) FROM tracker_reply_changes c
        WHERE c.source = 'mailbox' AND (
          tracker_reply_checks.undo_id IS NULL OR c.undo_id < tracker_reply_checks.undo_id
        )), 0)`);
  }
  if (
    addedColumns.some(
      (entry) =>
        entry.table === "resumes" && entry.column === "rewrite_if_unsent",
    )
  ) {
    // Resumes a send overtook before that was remembered: the draft itself
    // still says that it is out of date.
    db.exec(`UPDATE resumes SET rewrite_if_unsent = 1
        WHERE state = 'ready' AND approved_at IS NULL
          AND CASE WHEN json_valid(draft_json)
            THEN json_extract(draft_json, '$.staleReason') IS NOT NULL ELSE 0 END
          AND EXISTS (SELECT 1 FROM applications a WHERE a.job_id = resumes.job_id
            AND a.state IN ('submitted', 'uncertain', 'submitting'))`);
  }
}

/** Only the person's own account may read the file. */
function keepPrivate(filePath: string): void {
  if (process.platform === "win32") return;
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      chmodSync(`${filePath}${suffix}`, 0o600);
    } catch {
      // The -wal and -shm files appear on first write.
    }
  }
}
