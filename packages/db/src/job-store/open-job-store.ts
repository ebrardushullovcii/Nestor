import {
  JobFilterSchema,
  JobFitHistoryEntrySchema,
  type JobFit,
  JobListQuerySchema,
  type JobChange,
  type JobHideOwner,
  type JobStage,
  type MoveJobsResult,
} from "@nestor/contracts";
import { chmodSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { writeFoundJobs } from "./jobs/found-jobs";
import { recordActiveFeedRead } from "./jobs/active-feed-evidence";
import { normalizeSyncedEmployerLocation } from "./postings/listing-text-normalize";
import { postingNumberLinks } from "./postings/posting-numbers";
import { countJobs, listJobs } from "./jobs/job-list";
import { readFitHistory, recordFitChange } from "./fit/fit-history";
import { selectedFitIds } from "./jobs/selected-fit";
import {
  registerReviewCache,
  releaseReviewCache,
} from "./jobs/saved-job-review";
import {
  registerApplicationJournal,
  releaseApplicationJournal,
} from "./sends/application-detail-journal";
import { registerEmployerHold } from "./needs-you/employer-needs-you";
import { registerShortlistReads } from "./status/shortlist-status";
import { countSentInAll, registerApplicationStatus } from "./status/status";
import {
  CHANGE_ID_LIMIT,
  writeMove,
  writeStage,
  writeUndo,
  type MoveOutcome,
} from "./jobs/job-moves";
import {
  JOB_STORE_ADDED_COLUMNS,
  JOB_STORE_KEPT_FROM_VERSION,
  JOB_STORE_SCHEMA,
  migrateJobHideOwners,
  migrateTrackerEventsForAssessments,
  migrateTrackerReplyTablesForAssessmentCompleted,
  migrateTrackerStatuses,
  reconcileLegacyJobStore,
} from "./schema/schema";
import { createSearches } from "./jobs/searches";
import {
  migrateNeedsYouKinds,
  migrateSiteQuotaCooldowns,
  reopenUnreadReceiptMisses,
} from "./schema/application-schema";
import { createStatements } from "./shared/statements";
import { runAtOnce, runInSlices } from "./shared/work-slices";
import { lookupSeenCards, rememberSeenCards } from "./jobs/seen-cards";
import {
  prepareListingCards,
  rememberClosedCards,
  rememberListingCardReads,
  syncListingCardRecordFingerprint,
} from "./jobs/listing-card-evidence";
import {
  backgroundFitJobIds,
  syncFitContext,
  fitSummary,
  restoreAgeHidden,
  migrateHideOwners,
  requestDeferredFits,
  unscoredJobIds,
} from "./fit/fit";
import { releaseBoardCheckTargetsCache } from "./job-sites/board-checks";
import { releaseSameUrlSendLedgerCache } from "./sends/posting-send-ledger";
import { importLegacyWorkspace } from "./schema/legacy-workspace";
import { rebaseStoredDocumentPaths } from "./documents/document-paths";
import {
  migrateResumeSourceRefs,
  reclaimMigratedResumeSpace,
} from "./documents/resume-source-refs";
import {
  backfillProofBankProvenance,
  markProofBankProvenanceBackfilled,
} from "./schema/proof-bank-backfill";
import { samePostingMergeSteps } from "./jobs/same-postings";
import { bindMailboxReceiptsToSends } from "./sends/send-identity";
import { ensureSendRecords } from "./sends/send-records";
import type { JobStore, SamePostingMergeReport } from "./shared/store";
import { normalizeUrl } from "./postings/urls";
import { ACTIVE_OR_OPEN_APPLICATION } from "./fit/fit-rules";
import {
  closingOnFailure,
  openDatabase,
  readVersion,
  addMissingColumns,
} from "./schema/open-database";
import { readStageCounts } from "./jobs/job-stage-counts";
import { getJob } from "./jobs/job-detail";
import { searchPaletteJobs } from "./jobs/job-palette";
import {
  hasSavedJobsToRescore,
  previewSavedJobsRescore,
  queueSavedJobsRescore,
} from "./fit/fit-rescore";
import {
  deferredFitCount,
  fitCounts,
  registerFitCountsCache,
  releaseFitCountsCache,
  restoreAgeHiddenUrls,
} from "./fit/fit-counts";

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
        openJobStore,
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
