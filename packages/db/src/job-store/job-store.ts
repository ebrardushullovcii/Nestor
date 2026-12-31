import {
  JobFilterSchema,
  JobFitHistoryEntrySchema,
  type JobFitHistoryEntry,
  type JobFit,
  JobListQuerySchema,
  type EmployerPageLocationEvidence,
  type FoundJob,
  type JobChange,
  type JobDetail,
  type JobFilterInput,
  type JobFitUpdate,
  type JobFitSummary,
  type JobHideOwner,
  type JobListPage,
  type JobListQueryInput,
  type JobSelection,
  type JobStage,
  type JobStageCounts,
  type MoveJobsResult,
  type PaletteJobMatch,
  type RescoreSavedJobsPreview,
  type SelectedFitPreview,
  type RescoreSavedScope,
  type SaveFoundJobsResult,
  type SeenListingCard,
  type ListingCard,
  type TriageStage,
} from "@nestor/contracts";
import { chmodSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { isSpecificApplyUrl, normalizeUrl, writeFoundJobs } from "./found-jobs";
import {
  recordActiveFeedRead,
  type RecordActiveFeedReadInput,
  type RecordActiveFeedReadResult,
} from "./active-feed-evidence";
import { normalizeSyncedEmployerLocation } from "./listing-text-normalize";
import { postingNumberLinks } from "./posting-numbers";
import {
  countJobs,
  getJob,
  listJobs,
  readStageCounts,
  searchPaletteJobs,
} from "./job-list";
import { readFitHistory, recordFitChange } from "./fit-history";
import { selectedFitIds } from "./selected-fit";
import { registerReviewCache, releaseReviewCache } from "./saved-job-review";
import {
  registerApplicationJournal,
  releaseApplicationJournal,
} from "./application-detail-journal";
import { registerEmployerHold } from "./employer-needs-you";
import { registerShortlistReads } from "./shortlist-status";
import { countSentInAll, registerApplicationStatus } from "./status";
import {
  CHANGE_ID_LIMIT,
  writeMove,
  writeStage,
  writeUndo,
  type MoveOutcome,
} from "./job-moves";
import {
  JOB_STORE_ADDED_COLUMNS,
  JOB_STORE_KEPT_FROM_VERSION,
  JOB_STORE_SCHEMA,
  migrateJobHideOwners,
  migrateTrackerEventsForAssessments,
  migrateTrackerReplyTablesForAssessmentCompleted,
  migrateTrackerStatuses,
  reconcileLegacyJobStore,
  type AddedColumn,
} from "./schema";
import { createSearches, type JobSearches } from "./searches";
import {
  migrateNeedsYouKinds,
  migrateSiteQuotaCooldowns,
  reopenUnreadReceiptMisses,
} from "./application-schema";
import { createStatements, type Statements } from "./statements";
import { runAtOnce, runInSlices } from "./work-slices";
import { lookupSeenCards, rememberSeenCards } from "./seen-cards";
import {
  prepareListingCards,
  rememberClosedCards,
  rememberListingCardReads,
  syncListingCardRecordFingerprint,
} from "./listing-card-evidence";
import {
  ACTIVE_OR_OPEN_APPLICATION,
  backgroundFitJobIds,
  deferredFitCount,
  syncFitContext,
  fitCounts,
  fitSummary,
  hasSavedJobsToRescore,
  previewSavedJobsRescore,
  queueSavedJobsRescore,
  registerFitCountsCache,
  releaseFitCountsCache,
  restoreAgeHidden,
  restoreAgeHiddenUrls,
  migrateHideOwners,
  requestDeferredFits,
  unscoredJobIds,
  type LegacyFitContextInput,
  type RescorePreviewRouteInfo,
} from "./fit";
import { releaseBoardCheckTargetsCache } from "./board-checks";
import { releaseSameUrlSendLedgerCache } from "./posting-send-ledger";
import { importLegacyWorkspace } from "./legacy-workspace";
import { rebaseStoredDocumentPaths } from "./document-paths";
import {
  migrateResumeSourceRefs,
  reclaimMigratedResumeSpace,
} from "./resume-source-refs";
import {
  backfillProofBankProvenance,
  markProofBankProvenanceBackfilled,
} from "./proof-bank-backfill";
import {
  samePostingMergeSteps,
  type SamePostingMergeReport,
} from "./same-postings";
import { bindMailboxReceiptsToSends } from "./send-identity";
import { ensureSendRecords } from "./send-records";

export { isSpecificApplyUrl };
export { filterMergedFitReadyJobIds } from "./fit";
export { createProfileStore, type ProfileStore } from "./profile-store";
export {
  createPreferencesStore,
  readMacIcons,
  type PreferencesStore,
} from "./preferences-store";
export { createJobSitesStore, type JobSitesStore } from "./job-sites";
export {
  createSourceAccessStore,
  type SourceAccessTaskKind,
} from "./source-access";
export {
  createSearchSourcesStore,
  readPersistedJobSearchStatus,
} from "./search-sources";
export { readInterviews } from "./interviews";
export { createTrackerStore, type TrackerStore } from "./tracker";
export { createSendRecordStore } from "./send-outcomes";
export {
  computeReplyFingerprint,
  mailboxRootUrl,
  normalizeReplySubject,
  replyMessageDay,
  type ApplyReplyFindingsResult,
  type ReplyCheckEligibleApplication,
  type ReplyCheckMemory,
  type ReplyFingerprintInput,
} from "./tracker-replies";
export {
  createDailyRunStore,
  type DailyRunEligibleFoundJobsInput,
  type DailyRunEligibleJobCandidate,
  type DailyRunPreGateDecision,
  type DailyRunStore,
} from "./daily-run";
export { createAiUsageStore, type AiUsageStore } from "./ai-usage";
export {
  createAiProviderSettingsStore,
  type AiProviderSettingsStore,
} from "./ai-provider-settings";
export { createHomeStore, type HomeStore } from "./home";
export { createActivityStore, type ActivityStore } from "./activity";
export type { SamePostingMergeReport } from "./same-postings";
export {
  createResumeStore,
  ResumeChangedError,
  type ResumeStore,
  type ResumeWriteLease,
} from "./resumes";
export {
  isForeignOsAbsolutePath,
  profileDataDirectory,
  rebaseProfileDocumentPath,
  rebaseProfileResumeSourcePath,
  rebaseResumePdfPath,
  rebaseStoredDocumentPaths,
  type ProfileResumeSourcePathMetadata,
  type RebaseProfileDocumentPathOptions,
} from "./document-paths";

/** A single atomic search observation. Keep any recorded closure intact. */
export function markVerifiedOpen(
  sql: Statements,
  ids: readonly number[],
  observedAt: number,
): void {
  if (!ids.length) return;
  sql(`UPDATE jobs
    SET verified_open_at = ?
    WHERE id IN (SELECT value FROM json_each(?))
      AND stage = 'found'
      AND hide_owner IS NULL
      AND (stage_note IS NULL OR stage_note NOT LIKE 'Closed:%')
      AND NOT EXISTS (
        SELECT 1 FROM applications a
        WHERE a.job_id = jobs.id
          AND (a.posting_closed = 1 OR a.error LIKE 'The posting is closed:%')
      )
      AND NOT EXISTS (
        SELECT 1 FROM resumes r
        WHERE r.job_id = jobs.id
          AND r.state = 'failed'
          AND r.error LIKE '%The posting is closed:%'
      )`).run(observedAt, JSON.stringify(ids));
}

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

/** Closes `db` when `work` throws, so a failed open never leaks a handle. */
function closingOnFailure<T>(db: DatabaseSync, work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (db.isOpen) {
      if (db.isTransaction) db.exec("ROLLBACK");
      db.close();
    }
    throw error;
  }
}

function openDatabase(filePath: string): DatabaseSync {
  const db = new DatabaseSync(filePath);
  closingOnFailure(db, () =>
    db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA temp_store = MEMORY;
    PRAGMA busy_timeout = 5000;
    PRAGMA cache_size = -131072;
    PRAGMA mmap_size = 536870912;
  `),
  );
  return db;
}

function readVersion(db: DatabaseSync): { version: number; empty: boolean } {
  const { user_version: version } = db.prepare("PRAGMA user_version").get() as {
    user_version: number;
  };
  const { n } = db.prepare("SELECT count(*) AS n FROM sqlite_master").get() as {
    n: number;
  };
  return { version, empty: n === 0 };
}

/**
 * Adds the listed columns a table doesn't have yet, keeping its rows. Tables
 * the file doesn't have yet are skipped: their `CREATE TABLE` brings them.
 * Returns the subset of columns actually added.
 */
export function addMissingColumns(
  db: DatabaseSync,
  columns: readonly AddedColumn[],
): AddedColumn[] {
  const added: AddedColumn[] = [];
  for (const entry of columns) {
    const { table, column, definition } = entry;
    const existing = db
      .prepare("SELECT name FROM pragma_table_info(?)")
      .all(table) as { name: string }[];
    if (existing.length === 0 || existing.some((row) => row.name === column))
      continue;
    db.exec(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${definition}`);
    added.push(entry);
  }
  return added;
}

/**
 * Builds the human-readable Hidden explanation for a Fit-confirmed blocked job
 * directly from the Fit model's eligibility judgment. Guaranteed never to start
 * with `Closed:` so closure terminal checks stay distinct from eligibility.
 */
function ineligibleStageNote(fit: Omit<JobFit, "scoredAt">): string {
  const reason =
    fit.eligibility?.explanation?.trim() ||
    fit.eligibility?.quote?.trim() ||
    fit.summary?.trim();
  if (!reason) {
    return "Not eligible: this listing's location or work authorization requirements do not match your profile.";
  }
  return /^not eligible\s*:/iu.test(reason)
    ? reason
    : `Not eligible: ${reason}`;
}

/**
 * Opens the store at `filePath` (or `":memory:"`), adding what is missing and
 * keeping every row. An unsupported development layout is retained under a
 * separate filename before creating the current layout.
 */
export function openJobStore(
  filePath: string,
  options: { legacyWorkspacePath?: string } = {},
): JobStore {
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
    if (!inMemory && process.platform !== "win32") {
      for (const suffix of ["", "-wal", "-shm"]) {
        try {
          chmodSync(`${filePath}${suffix}`, 0o600);
        } catch {
          // The -wal and -shm files appear on first write.
        }
      }
    }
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
  // Search rows preserve interrupted work for the runner's durable recovery.
  const searches = closingOnFailure(db, () => createSearches(sql));
  const listeners = new Set<(change: JobChange) => void>();
  let depth = 0;
  let fitEvidenceRevision = 0;
  let pending: JobChange[] = [];

  const publish = (change: JobChange) => {
    if (change.cause === "application_fit" || change.cause === "saved_answers")
      fitEvidenceRevision++;
    for (const listener of listeners) listener(change);
  };

  const notify: JobStore["notify"] = (change, options) => {
    if (
      change.stages.length === 0 &&
      ![
        "sites",
        "profile",
        "profile_activity",
        "application_progress",
        "settings",
        "saved_answers",
        "ai_account",
      ].includes(change.cause)
    )
      return;
    // Record facts with the write. Publishing after commit must not advance
    // the revision again or restart the quiet period for parked questions.
    // Saved answers are the person's facts as much as the Profile is.
    if (
      (change.cause === "profile" && !options?.profileSetupOnly) ||
      change.cause === "saved_answers" ||
      (change.cause === "settings" && options?.applyingPermissionsChanged)
    )
      sql(`UPDATE application_facts_revision SET revision=revision+1, changed_at=?
        WHERE id=1`).run(Date.now());
    if (depth > 0) {
      if (
        change.cause === "profile" &&
        !pending.some((item) => item.cause === "profile")
      )
        sql("UPDATE profile_revision SET version=version+1 WHERE id=1").run();
      pending.push(change);
      return;
    }
    publish(change);
  };

  const transaction = <T>(write: () => T): T => {
    if (depth > 0) return write();
    db.exec("BEGIN IMMEDIATE");
    depth = 1;
    let result: T;
    try {
      result = write();
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      pending = [];
      throw error;
    } finally {
      depth = 0;
    }
    const changes = pending;
    pending = [];
    for (const change of changes) publish(change);
    return result;
  };

  const moveResult = (
    outcome: MoveOutcome,
    cause: "move" | "undo",
  ): MoveJobsResult => {
    notify({ cause, stages: outcome.stages, ids: outcome.ids, searchId: null });
    return {
      moveId: cause === "move" ? outcome.moveId : null,
      moved: outcome.moved,
      counts: readStageCounts(sql),
    };
  };

  const notifyJoinedPostings = (report: SamePostingMergeReport): void => {
    if (!report.merged.length && !report.untangled.length) return;
    notify({
      cause: "found",
      stages: ["found", "hidden", "shortlisted", "resume", "applied"],
      ids: null,
      searchId: null,
    });
  };

  const store: JobStore = {
    db,
    sql,
    transaction,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notify,

    lookupSeenCards: (cards, roleGoalsKey) =>
      lookupSeenCards(sql, cards, roleGoalsKey),
    rememberSeenCards: (cards) => {
      if (cards.length) transaction(() => rememberSeenCards(sql, cards));
    },

    findKnownUrls(urls) {
      const find = sql("SELECT 1 FROM job_keys WHERE key = ?");
      return [...new Set(urls)].filter((url) => {
        const normalized = normalizeUrl(url);
        return Boolean(
          find.get(`url:${normalized}`) ?? find.get(`alias:${normalized}`),
        );
      });
    },
    samePostingNumberJobs: (listing) =>
      postingNumberLinks(sql, {
        url: listing.url,
        company: listing.company ?? "",
        sourceId: listing.sourceId,
        sourceJobId: listing.sourceJobId ?? null,
      }).map((link) => link.jobId),
    prepareListingCards: (cards) =>
      transaction(() => prepareListingCards(sql, cards)),
    knownListingsByUrl(urls) {
      const keys = [...new Set(urls)].map((url) => {
        const normalized = normalizeUrl(url);
        return [url, `url:${normalized}`, `alias:${normalized}`];
      });
      const rows =
        sql(`SELECT item.value ->> 0 AS url, j.id, j.found_by AS foundBy, j.posted_at AS postedAtMs
        FROM json_each(?) item
        JOIN job_keys k ON k.key IN (item.value ->> 1, item.value ->> 2)
        JOIN jobs j ON j.id = k.job_id`).all(JSON.stringify(keys)) as {
          url: string;
          id: number;
          foundBy: string | null;
          postedAtMs: number;
        }[];
      return new Map(rows.map((row) => [row.url, row]));
    },

    saveFoundJobs({ searchId, jobs }) {
      if (jobs.length === 0)
        return { added: [], hidden: [], merged: [], ids: [] };
      return transaction(() => {
        const {
          added,
          hidden,
          merged,
          alreadySaved,
          ids: byInput,
          mergedStages,
        } = writeFoundJobs(sql, searchId, jobs, Date.now());
        rememberListingCardReads(sql, jobs, byInput);
        const stages = new Set(mergedStages);
        if (added.length > 0) stages.add("found");
        if (hidden.length > 0) stages.add("hidden");
        const ids = [...added, ...hidden, ...merged];
        notify({
          cause: "found",
          stages: [...stages],
          ids: ids.length > CHANGE_ID_LIMIT ? null : ids,
          searchId,
        });
        return {
          added,
          hidden,
          merged,
          alreadySaved: alreadySaved ?? [],
          ids: byInput,
        };
      });
    },

    mergeSamePostings() {
      return transaction(() => {
        const report = runAtOnce(samePostingMergeSteps(sql));
        notifyJoinedPostings(report);
        return report;
      });
    },

    async mergeSamePostingsInSlices() {
      const report = await runInSlices(samePostingMergeSteps(sql), {
        transaction,
        isActive: () => db.isOpen,
      });
      if (report) notifyJoinedPostings(report);
      return report;
    },

    closeFoundUrls(urls, cards = []) {
      if (!urls.length) return 0;
      return transaction(() => {
        // A removed mirror is evidence about that listing alone. Only a
        // closure at the saved listing or application address retires the job.
        const rows =
          sql(`SELECT DISTINCT j.id FROM jobs j JOIN job_sightings s ON s.job_id = j.id
          WHERE (j.stage = 'found' OR (j.stage='hidden' AND j.hide_owner IN ('age_retention','ineligible_listing'))) AND s.url IN (SELECT value FROM json_each(?))
            AND (s.url = j.url OR s.url = j.apply_url)`).all(
            JSON.stringify(urls),
          ) as { id: number }[];
        const ids = rows.map((row) => row.id);
        if (ids.length) {
          sql(`UPDATE jobs SET closed_from_stage = 'found', stage = 'hidden', hide_owner='closed_listing', stage_at = ?, stage_note = 'Closed: this vacancy is no longer accepting applications.'
            WHERE id IN (SELECT value FROM json_each(?)) AND (stage = 'found' OR hide_owner IN ('age_retention','ineligible_listing'))`).run(
            Date.now(),
            JSON.stringify(ids),
          );
        }
        if (cards.length) rememberClosedCards(sql, urls, cards);
        if (!ids.length) return 0;
        notify({
          cause: "stage",
          stages: ["found", "hidden"],
          ids,
          searchId: null,
        });
        return ids.length;
      });
    },
    fitHistory: (jobId) => readFitHistory(sql, jobId),
    recordFitHistory(entries) {
      return transaction(() => {
        let inserted = 0;
        for (const entry of entries)
          inserted += recordFitChange(
            sql,
            JobFitHistoryEntrySchema.parse(entry),
          );
        if (inserted)
          notify({
            cause: "fit",
            stages: ["found", "hidden"],
            ids: null,
            searchId: null,
          });
        return inserted;
      });
    },
    setFit(updates) {
      if (updates.length === 0) return;
      transaction(() => {
        const now = new Date().toISOString();
        const stageOf = sql(
          "SELECT stage, hide_owner, fit_json FROM jobs JOIN job_details ON job_id=id WHERE id = ?",
        );
        const setRow = sql(
          "UPDATE jobs SET fit_score = ?, fit_summary = ?, fit_short = ?, fit_stale=0, location_fit_pending=0 WHERE id = ?",
        );
        const setDetail = sql(
          "UPDATE job_details SET fit_json = ? WHERE job_id = ?",
        );
        // The Fit model concluded the vacancy is closed: carry that out the
        // way closeFoundUrls does. Never move a job the person placed, a job
        // past found, or one with an active or submitted application.
        const retireClosed = sql(
          `UPDATE jobs SET closed_from_stage = 'found', stage = 'hidden', hide_owner = 'closed_listing', stage_at = ?, stage_note = 'Closed: this vacancy is no longer accepting applications.'
           WHERE id = ?
             AND (stage = 'found' OR (stage = 'hidden' AND hide_owner IN ('age_retention', 'ineligible_listing')))
             AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id = jobs.id AND ${ACTIVE_OR_OPEN_APPLICATION})`,
        );
        // The Fit model concluded eligibility is blocked: retire unlocked Found
        // (or age_retention) jobs into Hidden under `ineligible_listing`, and
        // restore them cleanly back to Found if a later rescore clears the block.
        // Never override an explicit user restore ("Show again") from ineligible_listing.
        const retireIneligible = sql(
          `UPDATE jobs SET stage = 'hidden', hide_owner = 'ineligible_listing', stage_at = ?, stage_note = ?
           WHERE id = ?
             AND (stage = 'found' OR (stage = 'hidden' AND hide_owner = 'age_retention'))
             AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id = jobs.id AND ${ACTIVE_OR_OPEN_APPLICATION})
             AND NOT EXISTS (
               SELECT 1 FROM job_move_items i
               JOIN job_moves m ON m.id = i.move_id
               WHERE i.job_id = jobs.id
                 AND m.to_stage = 'found'
                 AND i.from_stage = 'hidden'
                 AND i.from_hide_owner = 'ineligible_listing'
             )`,
        );
        const refreshIneligibleNote = sql(
          `UPDATE jobs SET stage_note = ?
           WHERE id = ?
             AND stage = 'hidden'
             AND hide_owner = 'ineligible_listing'
             AND stage_note IS NOT ?
             AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id = jobs.id AND ${ACTIVE_OR_OPEN_APPLICATION})`,
        );
        const restoreIneligible = sql(
          `UPDATE jobs SET stage = 'found', hide_owner = NULL, stage_at = ?, stage_note = NULL
           WHERE id = ?
             AND stage = 'hidden'
             AND hide_owner = 'ineligible_listing'
             AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id = jobs.id AND ${ACTIVE_OR_OPEN_APPLICATION})`,
        );
        const stages = new Set<JobStage>();
        const ids: number[] = [];
        const stageChangedIds: number[] = [];
        for (const { id, scoredAt, ...fit } of updates) {
          const row = stageOf.get(id) as
            | {
                stage: JobStage;
                hide_owner: JobHideOwner | null;
                fit_json: string | null;
              }
            | undefined;
          if (!row) continue;
          const serialized = JSON.stringify({
            ...fit,
            scoredAt: scoredAt ?? now,
          });
          if (row.fit_json)
            recordFitChange(sql, {
              jobId: id,
              before: JSON.parse(row.fit_json) as JobFit,
              after: JSON.parse(serialized) as JobFit,
            });
          setRow.run(
            fit.score,
            fit.summary || null,
            // Only beside its own summary.
            fit.summary && fit.short ? fit.short : null,
            id,
          );
          setDetail.run(serialized, id);
          stages.add(row.stage);
          ids.push(id);
          const nowMs = Date.now();
          if (fit.closed) {
            if (retireClosed.run(nowMs, id).changes) stageChangedIds.push(id);
          } else if (fit.eligibility?.assessment === "blocked") {
            const note = ineligibleStageNote(fit);
            if (retireIneligible.run(nowMs, note, id).changes) {
              stageChangedIds.push(id);
            } else {
              refreshIneligibleNote.run(note, id, note);
            }
          } else if (
            row.stage === "hidden" &&
            row.hide_owner === "ineligible_listing" &&
            restoreIneligible.run(nowMs, id).changes
          ) {
            stageChangedIds.push(id);
          }
        }
        notify({
          cause: "fit",
          stages: [...stages],
          ids: ids.length > CHANGE_ID_LIMIT ? null : ids,
          searchId: null,
        });
        if (stageChangedIds.length)
          notify({
            cause: "stage",
            stages: ["found", "hidden"],
            ids:
              stageChangedIds.length > CHANGE_ID_LIMIT ? null : stageChangedIds,
            searchId: null,
          });
      });
    },

    recordEmployerPageLocation(jobId, evidence) {
      transaction(() => {
        const fact = JSON.stringify(evidence);
        const changed = sql(
          `UPDATE job_details
           SET facts_json = json_set(
             facts_json,
             '$.listingLocation',
             COALESCE(
               json_extract(facts_json, '$.listingLocation'),
               (SELECT location FROM jobs WHERE id = job_details.job_id)
             ),
             '$.employerPageLocation',
             json(?)
           )
           WHERE job_id=? AND json_extract(facts_json, '$.employerPageLocation') IS NOT json(?)`,
        ).run(fact, jobId, fact);
        if (!changed.changes) return;
        const syncedLocation = normalizeSyncedEmployerLocation(evidence);
        const fitStaleExpr = `CASE
          WHEN stage IN ('shortlisted', 'resume', 'applied')
            OR EXISTS (
              SELECT 1 FROM applications a
              WHERE a.job_id = jobs.id
                AND (
                  a.submitted_at IS NOT NULL
                  OR a.state IN ('queued', 'running', 'submitting', 'needs_you', 'ready', 'submitted', 'uncertain')
                )
            ) THEN 0
          WHEN hide_owner = 'closed_listing' THEN fit_stale
          WHEN fit_stale = 5 THEN 5
          ELSE 1
        END`;
        // A replacement quote without a concise label retires the previous
        // employer label. The listing evidence remains independently available.
        const { stage } = sql(
          `UPDATE jobs
           SET location = coalesce(?, (
                 SELECT json_extract(facts_json, '$.listingLocation')
                 FROM job_details WHERE job_id = jobs.id
               ), location),
               location_fit_pending = 1, fit_stale = ${fitStaleExpr}
           WHERE id = ? RETURNING stage`,
        ).get(syncedLocation, jobId) as { stage: JobStage };
        syncListingCardRecordFingerprint(sql, jobId);
        notify({ cause: "fit", stages: [stage], ids: [jobId], searchId: null });
      });
    },

    syncFitContext(fingerprint, scoringFingerprint, legacyContext) {
      return transaction(() => {
        const changed = syncFitContext(
          sql,
          fingerprint,
          scoringFingerprint,
          legacyContext,
        );
        if (changed)
          notify({
            cause: "fit",
            stages: ["found", "hidden"],
            ids: null,
            searchId: null,
          });
        return changed;
      });
    },
    requestDeferredFits: (ids) => requestDeferredFits(sql, ids),
    fitCounts: () => fitCounts(sql),
    deferredFitCount: () => deferredFitCount(sql),
    fitRevision: () => {
      const profileRevision = sql(
        `SELECT version || ':' || coalesce((SELECT ai_behavior_job_search_remote_counts_as_any_location FROM profile_settings WHERE id=1),'') AS revision FROM profile_revision WHERE id=1`,
      ).get()?.revision;
      return `${String(profileRevision ?? "")}:${fitEvidenceRevision}`;
    },
    fitSummary: (floor) => fitSummary(sql, floor),
    hasSavedJobsToRescore: (scope, ids) =>
      hasSavedJobsToRescore(sql, scope, ids),
    previewSelectedFits(selection, route) {
      const ids = selectedFitIds(sql, selection);
      return { ...previewSavedJobsRescore(sql, "found", route, ids), ids };
    },
    queueSelectedFits(ids) {
      return transaction(() => {
        const eligible = selectedFitIds(sql, { ids: [...ids] });
        if (eligible.length) {
          const result = queueSavedJobsRescore(sql, "found", eligible);
          if (result.stages.length)
            notify({
              cause: "fit",
              stages: result.stages,
              ids: null,
              searchId: null,
            });
        }
        return eligible;
      });
    },
    previewSavedJobsRescore: (scope = "found", route) =>
      previewSavedJobsRescore(sql, scope, route),
    queueSavedJobsRescore(scope = "found") {
      return transaction(() => {
        const result = queueSavedJobsRescore(sql, scope);
        if (result.queued > 0) {
          notify({
            cause: "fit",
            stages: result.stages,
            ids: null,
            searchId: null,
          });
        }
        return {
          queued: result.queued,
          alreadyQueued: result.alreadyQueued,
        };
      });
    },
    restoreAgeHidden(cutoff) {
      return transaction(() => {
        const n = restoreAgeHidden(sql, cutoff);
        if (n)
          notify({
            cause: "stage",
            stages: ["found", "hidden"],
            ids: null,
            searchId: null,
          });
        return n;
      });
    },
    restoreAgeHiddenUrls(urls) {
      if (!urls.length) return { restoredIds: [], needsFitIds: [] };
      return transaction(() => {
        const result = restoreAgeHiddenUrls(sql, urls);
        if (result.restoredIds.length)
          notify({
            cause: "stage",
            stages: ["found", "hidden"],
            ids: result.restoredIds,
            searchId: null,
          });
        return result;
      });
    },
    recordActiveFeedRead(input) {
      return transaction(() => {
        const result = recordActiveFeedRead(sql, input);
        if (result.changedJobIds.length) {
          notify({
            cause: "fit",
            stages: ["found", "hidden"],
            ids:
              result.changedJobIds.length > CHANGE_ID_LIMIT
                ? null
                : result.changedJobIds,
            searchId: null,
          });
        }
        return result;
      });
    },
    unscoredJobIds: (limit) => unscoredJobIds(sql, limit),
    backgroundFitJobIds: (limit) => backgroundFitJobIds(sql, limit),
    searches,

    listJobs: (query, stages) =>
      listJobs(sql, JobListQuerySchema.parse(query), stages),
    searchPalette: (text, perStage) => searchPaletteJobs(sql, text, perStage),
    countJobs: (filter, stages) =>
      countJobs(sql, JobFilterSchema.parse(filter), stages),
    getJob: (id) => getJob(sql, id),
    getJobForFit: (id) => getJob(sql, id, true),
    // The shell's counts: each stage, plus the status rule's own "sent in
    // all" when it differs from the applied stage, so the sidebar shows the
    // number Home does. Left out of a list page's counts, which are read
    // far more often.
    stageCounts: () => {
      const counts = readStageCounts(sql);
      const sentInAll = countSentInAll(sql);
      return sentInAll === counts.applied ? counts : { ...counts, sentInAll };
    },

    moveJobs({ selection, to }) {
      return transaction(() =>
        moveResult(writeMove(sql, selection, to, Date.now()), "move"),
      );
    },
    undoMove(moveId) {
      return transaction(() => moveResult(writeUndo(sql, moveId), "undo"));
    },
    setStage(ids, to) {
      if (ids.length === 0) return 0;
      return transaction(() => {
        const outcome = writeStage(sql, ids, to, Date.now());
        notify({
          cause: "stage",
          stages: outcome.stages,
          ids: outcome.ids,
          searchId: null,
        });
        return outcome.moved;
      });
    },

    jobOrigins(ids) {
      const origins = new Map<
        number,
        { sourceId: string | null; stageNote: string | null }
      >();
      for (const id of ids) {
        const row = sql(
          `SELECT j.stage_note AS stageNote,
             (SELECT s.source_id FROM job_sightings s WHERE s.job_id = j.id
              ORDER BY s.seen_at LIMIT 1) AS sourceId
           FROM jobs j WHERE j.id = ?`,
        ).get(id) as
          | { sourceId: string | null; stageNote: string | null }
          | undefined;
        if (row) origins.set(id, row);
      }
      return origins;
    },

    releaseMemory() {
      releaseApplicationJournal(sql);
      releaseReviewCache(sql);
      releaseFitCountsCache(sql);
      releaseSameUrlSendLedgerCache(sql);
      releaseBoardCheckTargetsCache(sql);
      if (db.isOpen && !db.isTransaction) db.exec("PRAGMA shrink_memory");
    },

    close() {
      listeners.clear();
      releaseApplicationJournal(sql);
      releaseReviewCache(sql);
      releaseFitCountsCache(sql);
      releaseSameUrlSendLedgerCache(sql);
      releaseBoardCheckTargetsCache(sql);
      if (db.isOpen) db.close();
    },
  };
  try {
    if (options.legacyWorkspacePath)
      importLegacyWorkspace(
        store,
        options.legacyWorkspacePath,
        inMemory ? undefined : filePath,
      );
    if (!inMemory && !found.empty) rebaseStoredDocumentPaths(store);
    // After the import, so the sends it brought are recorded too, and then
    // the mailbox results from before they named their send. Never the
    // reason a store fails to open: the next read of them tries again.
    try {
      ensureSendRecords(store);
      bindMailboxReceiptsToSends(store);
    } catch (error) {
      console.error(
        "[send records] sent applications were not recorded",
        error,
      );
    }
    return store;
  } catch (error) {
    store.close();
    throw error;
  }
}
export type { JobSearches } from "./searches";

export { resetJobStore } from "./reset";
export { readApplicationStatusCounts, readApplicationStatuses } from "./status";
export {
  boardCheckTargets,
  type BoardCheckTarget,
  type BoardSignInState,
} from "./board-checks";
export {
  createReplyScheduleStore,
  isBoardTargetDue,
  type BoardCheckBoardRecord,
  type BoardCheckBoardStatus,
  type RecordBoardCheckResultInput,
} from "./reply-schedule";
export {
  RESET_IN_PROGRESS_PAUSE,
  createActivityControlStore,
} from "./activity-control";
export { approveOriginalResumesForTests, seedTrackerDemo } from "./test-seeds";

export { createProfileEditDraftStore } from "./profile-edit-draft";
export { createSendGuards, type SendGuards } from "./send-guards";
export { submissionOutcomeOrder } from "../application-authority-repository";
export {
  selectEffectiveSendOutcomes,
  type SendKeyPointerForSelection,
  type SendOutcomeForSelection,
} from "./sent-postings";
export { createPreparedFormsStore } from "./prepared-forms";
export { readProfileWithRevision } from "./profile-workspace";
export { createJobFinderRepository } from "./repository";
export {
  buildEmployerNeedsYouSummaryForJob,
  employerHoldsApply,
  readEmployerRowsHoldingApply,
  readOpenEmployerNeedsYouRows,
  summarizeEmployerNeedsYouRows,
} from "./employer-needs-you";

/** Read submission evidence without initializing the application workflow. */
export function readJobSubmissionDate(
  store: JobStore,
  jobId: number,
): string | null {
  const row = store
    .sql("SELECT submitted_at FROM applications WHERE job_id=?")
    .get(jobId);
  return typeof row?.submitted_at === "number"
    ? new Date(row.submitted_at).toISOString()
    : null;
}
