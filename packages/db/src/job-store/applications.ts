import {
  AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
  APPLICATION_NOT_SENT_BY_PERSON,
  APPLICATION_STOP_REASONS,
  type ApplicationModelWait,
  type ApplicationStopCause,
  UpsertSavedFormAnswerInputSchema,
  SavedOptionFallbackSchema,
  sameSavedChoice,
  type SavedOptionFallback,
  type SavedFitAnswer,
  ApplicationListQuerySchema,
  ApplicationApplyModeSchema,
  DEFAULT_APPLICATION_APPLY_MODE,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  isAiProviderAccessMessage,
  ApplicationPreparationUpdateSchema,
  ApplicationAttemptProgressSchema,
  ApplicationResumeArtifactSchema,
  ApplicationReviewCardSchema,
  ApplyExecutionResultSchema,
  SubmissionOutcomeRecordSchema,
  ApplyJobsInputSchema,
  JobSelectionSchema,
  normalizeEmployerKey,
  type SiteQuotaCooldown,
  type JobSelectionInput,
  type CandidateAnswerKind,
  type CandidateApplicationHistory,
  type TrackerEvent,
  type CandidateReusableAnswer,
  type UpsertSavedFormAnswerInput,
  type SavedFormAnswersQuery,
  type SavedFormAnswerKey,
  type ApplicationListPage,
  type ApplicationListQuery,
  type ApplicationRow,
  type ApplicationApplyMode,
  type ApplicationAutomationMode,
  type ApplicationPreparationUpdate,
  type ApplicationAttemptProgress,
  type ApplyJobsInput,
  type ApplyJobsQueueResult,
  type ApplyJobSkip,
  type ApplyEmployerNeedsYouNotice,
  type EmployerNeedsYouSummary,
  type ApplicationResumeArtifact,
  type ApplicationReviewCard,
  type ApplyExecutionResult,
  type JobStage,
  type FitCompanyApplicationHistory,
  type FitCompanyRecordedOutcome,
  type OwnSendReport,
  type SubmissionOutcomeRecord,
  type UndoOwnSendReportResult,
} from "@nestor/contracts";
import {
  sanitizeDurableMailboxEvidence,
  traceSafe,
} from "@nestor/core/run-trace";
import type { SQLInputValue } from "node:sqlite";

import type { JobStore } from "./job-store";
import { fixedPlan, type Statements } from "./statements";
import {
  applicationHistoryUrls,
  applyHistorySnapshot,
} from "./application-history";
import {
  finalizeConfirmedSubmissionProjection,
  getResumeArtifactFromStore,
  invalidateEmployerFits,
  isExecutionSubmitted,
  parseRebasedResumeArtifact as parseRebasedResumeArtifactWithDir,
  rebaseResumeArtifactPaths,
} from "./confirmed-submission-details";
export { invalidateEmployerFits } from "./confirmed-submission-details";
import {
  extractRecordedApplicationUrls,
  normalizeUrl,
  sanitizeRecordedUrl,
} from "./found-jobs";
import { recordObservedApplicationTargets } from "./observed-apply-urls";
import {
  mergeRecordedUrls,
  parseFitOutcomeJson as parseFitOutcomeJsonWithCompact,
  querySameUrlSendLedgerMatches,
  uniqueFitStrings,
  type ParsedFitOutcome,
  type PriorPostingSendMatch,
} from "./posting-send-ledger";
export type { PriorPostingSendMatch } from "./posting-send-ledger";
import { createProfileStore } from "./profile-store";
import { toFilterSql, toIso } from "./job-list";
import { activeEmployerTasks, createNeedsYouStore } from "./needs-you";
import {
  buildEmployerNeedsYouSummaryForJob,
  formatEmployerNeedsYouSkipDetail,
  normalizeEmployerKey as normalizeNeedsYouEmployerKey,
  readEmployerRowsHoldingApply,
} from "./employer-needs-you";
import {
  ensureFactsSnapshot,
  factsRecheckReview,
  HAS_OPEN_ACCESS_HANDOFF,
  HAS_OPEN_ELIGIBILITY_CONFLICT_CONFIRM,
  HAS_PENDING_PERSONAL_WORK,
  NOT_ELIGIBILITY_CONFLICT_CONFIRM,
  recordFactsRecheck,
} from "./answer-recheck";
import {
  RECEIPT_CHECK_AT,
  RECEIPT_CHECK_PENDING,
  employerMailAfterSend,
} from "./application-schema";
import { EVENT_PRECISION } from "./tracker-replies";
import { applicationModelWaits, modelWaitFor } from "./application-model-waits";
import { APPLICATION_AWAITS_APPROVAL } from "./shortlist-status";
import {
  CAN_QUEUE_BULK_APPLICATION,
  DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE,
  HAS_APPLY_READY_RESUME,
  readResumePostingResult,
} from "./resumes";
import {
  profileDataDirectory,
  rebaseApplicationResumeArtifacts,
  rebaseResumePdfPath,
} from "./document-paths";
import {
  applicationSendReviews,
  REVIEWABLE_APPLICATION,
  isOwnApplicationAttemptLineage,
} from "./application-send-review";
import {
  ACCESS_RETRY_IS_READY,
  applicationIsLiveInLane,
  applicationStatusFrom,
  readApplicationStatuses,
} from "./status";
import { effectiveLedgerOutcomes, parseCanonicalJobId } from "./sent-postings";
import { STANDING_SEND_OF_ROW } from "./send-identity";
import {
  beginOwnSendReport,
  readOwnSendReport,
  undoOwnSendReport,
} from "./own-send-report";
import { readCachedFitCompanyApplicationHistory } from "./fit-company-history-cache";
import {
  createPacingAndQuotaMethods,
  findMatchingSiteQuotaCooldown,
  formatEmployerPacingSkipDetail,
  formatSiteQuotaSkipDetail,
  normalizeHttpOrigin,
  readActiveSiteQuotaCooldowns,
  readEmployerPacingUsageMap,
} from "./pacing-and-quota";

const FAILED_APPLICATION_FALLBACK_ERROR =
  "Application stopped with an unrecorded error before completion.";

export interface ApplicationWork {
  attempt: number;
  resumeArtifact: ApplicationResumeArtifact;
  execution: ApplyExecutionResult;
  reviewCard: ApplicationReviewCard | null;
  authorityEnvelopeId: string | null;
  accessRecheck: boolean;
  profileDigest: string;
}

type Row = {
  id: number;
  job_id: number;
  mode: ApplicationApplyMode;
  title: string;
  company: string;
  location: string;
  state: ApplicationRow["state"];
  resume_approval_required: number;
  receipt_check_pending: number;
  receipt_check_at: number | null;
  receipt_check_interruption: "stopped" | "failed" | null;
  attempt: number;
  queued_at: number;
  updated_at: number;
  submitted_at: number | null;
  error: string | null;
};

const COLUMNS = `a.id, a.job_id, a.mode, j.title, j.company, j.location, CASE WHEN a.posting_closed=1 THEN 'closed' ELSE COALESCE(a.disposition,a.state) END AS state,
  a.attempt, a.queued_at, a.updated_at, a.submitted_at, a.error,
  ${RECEIPT_CHECK_PENDING} AS receipt_check_pending,
  ${RECEIPT_CHECK_AT} AS receipt_check_at,
  CASE WHEN a.state = 'uncertain' THEN (SELECT interruption FROM application_receipt_checks
    WHERE application_id=a.id AND attempt=a.attempt) END AS receipt_check_interruption,
  ${APPLICATION_AWAITS_APPROVAL} AS resume_approval_required`;

/**
 * Queueing a job always makes its tracker row. An application without one is
 * in no list, and nothing continues it.
 */
const NO_TRACKER_ROW_STATUS = applicationStatusFrom("stopped", false);

function toStoredRow(row: Row, status: ApplicationRow["status"]): ApplicationRow {
  return {
    id: row.id,
    jobId: row.job_id,
    mode: row.mode,
    title: row.title,
    company: row.company,
    location: row.location,
    state: row.state,
    status,
    ...(row.receipt_check_pending ? { receiptCheckPending: true } : {}),
    ...(row.receipt_check_pending && row.receipt_check_at !== null
      ? { receiptCheckAt: toIso(row.receipt_check_at) }
      : {}),
    ...(row.receipt_check_interruption
      ? { receiptCheckInterruption: row.receipt_check_interruption }
      : {}),
    ...(row.resume_approval_required ? { resumeApprovalRequired: true } : {}),
    attempt: row.attempt,
    queuedAt: toIso(row.queued_at),
    updatedAt: toIso(row.updated_at),
    submittedAt: row.submitted_at === null ? null : toIso(row.submitted_at),
    error: row.error,
  };
}

function historyOutcome(
  receipt: SubmissionOutcomeRecord | null,
): CandidateApplicationHistory["applications"][number]["submissionOutcome"] {
  if (!receipt) return null;
  const { outcome, attemptedAt, verifiedAt, evidence } = receipt;
  return {
    idempotencyKey: receipt.idempotencyKey,
    outcome,
    attemptedAt,
    verifiedAt,
    evidence: evidence.map(
      ({ kind, observedAt, destination, summary, receiptCheck }) => ({
        ...(receiptCheck ? { receiptCheck } : {}),
        kind,
        observedAt,
        destination,
        summary,
      }),
    ),
  };
}

/** Apply's filter choices: one Shortlisted tab, exactly as stored. */
const APPLY_FILTER_STAGES: ReadonlySet<string> = new Set([
  "shortlisted",
  "resume",
]);

type FactsRecheck = { settledBy: number; activeIds: Iterable<number> };

/** The queue needs routing and pacing facts, never the full form or résumé. */
export interface ClaimableApplication {
  id: number;
  attempt: number;
  mode: ApplicationApplyMode;
  state: "queued" | "needs_you";
  queuedAt: number;
  queuedInBulk: number;
  personSend: number;
  company: string;
  title: string;
  url: string;
  applyUrl: string | null;
}

// A waiting form reads its facts again only when an answer linked to it
// arrived or the model named it after a change of facts (answer-recheck.ts).
const CLAIMABLE_APPLICATION = `(a.state = 'queued' OR (a.state='needs_you' AND (
  ${ACCESS_RETRY_IS_READY}
  OR (a.posting_closed=0 AND a.disposition IS NULL AND a.submitted_at IS NULL
    AND a.answer_recheck_at IS NOT NULL AND a.answer_recheck_at<=?
    AND NOT ${HAS_OPEN_ELIGIBILITY_CONFLICT_CONFIRM}
    AND NOT ${HAS_OPEN_ACCESS_HANDOFF}
    AND EXISTS (SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
      WHERE n.application_id=a.id AND n.attempt=a.attempt
        AND t.kind='question' AND t.input<>'file'
        AND t.resolved_at IS NULL AND ${NOT_ELIGIBILITY_CONFLICT_CONFIRM})
    AND NOT ${HAS_PENDING_PERSONAL_WORK})
))) AND ${HAS_APPLY_READY_RESUME}
AND a.id NOT IN (SELECT value FROM json_each(?))
AND (a.error IS NOT ? OR a.id NOT IN (SELECT value FROM json_each(?)))`;

function claimParameters(
  rejectedIds: ReadonlySet<number>,
  factsRecheck?: FactsRecheck,
  deferredIds?: ReadonlySet<number>,
) {
  const settledBy = factsRecheck?.settledBy ?? null;
  const skipIds = new Set<number>(factsRecheck ? factsRecheck.activeIds : []);
  if (deferredIds) {
    for (const id of deferredIds) skipIds.add(id);
  }
  return [
    settledBy,
    JSON.stringify([...skipIds]),
    NESTOR_REQUEST_REJECTED_MESSAGE,
    JSON.stringify([...rejectedIds]),
  ] as const;
}

interface ClaimableStatusEntry {
  alwaysClaimable: boolean;
  minAnswerRecheckAt: number | null;
}

interface ClaimableWorkCache {
  revision: string;
  hasActiveExecution?: boolean;
  claimableByFilter: Map<string, ClaimableStatusEntry>;
}

const claimableWorkCaches = new WeakMap<Statements, ClaimableWorkCache>();
const claimableWorkEpochs = new WeakMap<Statements, number>();
let nextClaimableWorkEpoch = 1;

function claimableWorkRevision(store: JobStore): string {
  const { sql, db } = store;
  if (
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name='claimable_work_profile_goals_update'",
    ).get()
  ) {
    const inApps = (col: string) =>
      `EXISTS(SELECT 1 FROM main.applications a WHERE a.job_id = ${col})`;
    db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS claimable_work_revision (revision INTEGER NOT NULL);
      DELETE FROM temp.claimable_work_revision;
      INSERT INTO temp.claimable_work_revision VALUES (total_changes() + 1);

      DROP TRIGGER IF EXISTS temp.claimable_work_applications_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_applications_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_applications_update;
      CREATE TEMP TRIGGER claimable_work_applications_insert AFTER INSERT ON main.applications
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_applications_delete AFTER DELETE ON main.applications
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_applications_update
        AFTER UPDATE OF id, job_id, state, attempt, posting_closed, disposition, submitted_at, answer_recheck_at, error, rowid, _rowid_, oid ON main.applications
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.claimable_work_jobs_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_jobs_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_jobs_update;
      CREATE TEMP TRIGGER claimable_work_jobs_insert AFTER INSERT ON main.jobs
        WHEN ${inApps("NEW.id")}
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_jobs_delete BEFORE DELETE ON main.jobs
        WHEN ${inApps("OLD.id")}
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_jobs_update
        AFTER UPDATE OF id, stage, rowid, _rowid_, oid ON main.jobs
        WHEN (OLD.id IS NOT NEW.id OR OLD.stage IS NOT NEW.stage)
          AND (${inApps("OLD.id")} OR ${inApps("NEW.id")})
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.claimable_work_details_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_details_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_details_update;
      CREATE TEMP TRIGGER claimable_work_details_insert AFTER INSERT ON main.application_details
        WHEN NEW.access_recheck = 2
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_details_delete AFTER DELETE ON main.application_details
        WHEN OLD.access_recheck = 2
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_details_update
        AFTER UPDATE OF application_id, access_recheck, rowid, _rowid_, oid ON main.application_details
        WHEN OLD.access_recheck = 2 OR NEW.access_recheck = 2
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.claimable_work_app_needs_you_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_app_needs_you_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_app_needs_you_update;
      CREATE TEMP TRIGGER claimable_work_app_needs_you_insert AFTER INSERT ON main.application_needs_you
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_app_needs_you_delete AFTER DELETE ON main.application_needs_you
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_app_needs_you_update AFTER UPDATE ON main.application_needs_you
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.claimable_work_needs_you_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_needs_you_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_needs_you_update;
      CREATE TEMP TRIGGER claimable_work_needs_you_insert AFTER INSERT ON main.needs_you
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_needs_you_delete AFTER DELETE ON main.needs_you
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_needs_you_update
        AFTER UPDATE OF id, kind, input, answer_key, resolved_at, parked_at, rowid, _rowid_, oid ON main.needs_you
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.claimable_work_needs_you_drafts_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_needs_you_drafts_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_needs_you_drafts_update;
      CREATE TEMP TRIGGER claimable_work_needs_you_drafts_insert AFTER INSERT ON main.needs_you_drafts
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_needs_you_drafts_delete AFTER DELETE ON main.needs_you_drafts
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_needs_you_drafts_update AFTER UPDATE ON main.needs_you_drafts
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.claimable_work_resumes_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_resumes_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_resumes_update;
      CREATE TEMP TRIGGER claimable_work_resumes_insert AFTER INSERT ON main.resumes
        WHEN ${inApps("NEW.job_id")}
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_resumes_delete AFTER DELETE ON main.resumes
        WHEN ${inApps("OLD.job_id")}
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_resumes_update
        AFTER UPDATE OF job_id, state, level, approved_at, recoverable_read, rowid, _rowid_, oid ON main.resumes
        WHEN ${inApps("OLD.job_id")} OR ${inApps("NEW.job_id")}
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.claimable_work_profile_settings_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_profile_settings_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_profile_settings_update;
      CREATE TEMP TRIGGER claimable_work_profile_settings_insert AFTER INSERT ON main.profile_settings
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_profile_settings_delete AFTER DELETE ON main.profile_settings
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_profile_settings_update AFTER UPDATE ON main.profile_settings
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.claimable_work_profile_goals_insert;
      DROP TRIGGER IF EXISTS temp.claimable_work_profile_goals_delete;
      DROP TRIGGER IF EXISTS temp.claimable_work_profile_goals_update;
      CREATE TEMP TRIGGER claimable_work_profile_goals_insert AFTER INSERT ON main.profile_goals
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_profile_goals_delete AFTER DELETE ON main.profile_goals
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER claimable_work_profile_goals_update AFTER UPDATE ON main.profile_goals
        BEGIN UPDATE claimable_work_revision SET revision = total_changes() + 1; END;
    `);
    claimableWorkEpochs.set(sql, nextClaimableWorkEpoch++);
  }
  const row = sql(
    "SELECT r.revision || ':' || data_version AS version FROM temp.claimable_work_revision r, pragma_data_version",
  ).get() as { version: string };
  const epoch = claimableWorkEpochs.get(sql) ?? 0;
  return `${epoch}:${row.version}`;
}

function loadClaimableWorkCache(store: JobStore): ClaimableWorkCache {
  const revision = claimableWorkRevision(store);
  let cached = claimableWorkCaches.get(store.sql);
  if (!cached || cached.revision !== revision) {
    cached = { revision, claimableByFilter: new Map() };
    claimableWorkCaches.set(store.sql, cached);
  }
  return cached;
}

function sortedUniqueNumericIds(
  first?: Iterable<number>,
  second?: Iterable<number>,
): number[] {
  const set = new Set<number>();
  if (first) {
    for (const id of first) set.add(id);
  }
  if (second) {
    for (const id of second) set.add(id);
  }
  if (set.size <= 1) return [...set];
  return [...set].sort((a, b) => a - b);
}

/**
 * A send the app could not confirm waits for proof on its row: as Uncertain,
 * or as a step the model then handed to the person (Lever refused Nestor's
 * browser after an unconfirmed press, R13 AiFi). Either way the person's
 * check on the employer site settles it.
 */
function settlesUncertainSend(
  row: ApplicationRow,
  receipt: SubmissionOutcomeRecord | null,
): boolean {
  return (
    row.submittedAt === null &&
    ((row.state === "uncertain" &&
      (!receipt || receipt.outcome === "outcome_uncertain")) ||
      // A hand-off, stopped, failed, or closed row still carrying an unconfirmed
      // send can still be settled by the person's check on the employer site.
      ((row.state === "needs_you" ||
        row.state === "blocked" ||
        row.state === "stopped" ||
        row.state === "failed" ||
        row.state === "skipped" ||
        row.state === "closed") &&
        receipt?.outcome === "outcome_uncertain"))
  );
}

function isOwnSendLineage(
  row: Pick<ApplicationRow, "id" | "jobId" | "attempt">,
  outcome: Pick<
    SubmissionOutcomeRecord,
    "jobId" | "applicationRecordId" | "runId" | "resultId"
  >,
  resultId = `application_${row.id}_attempt_${row.attempt}`,
): boolean {
  return (
    outcome.jobId === String(row.jobId) &&
    outcome.applicationRecordId === `application_${row.id}` &&
    outcome.runId === `application_run_${row.id}` &&
    outcome.resultId === resultId
  );
}

// A failed browser start increments applications.attempt but leaves the
// last successful review and the person's unanswered question together.
const FAILED_QUESTION_REVIEW = `state = 'failed' AND submitted_at IS NULL
  AND person_send = 0 AND EXISTS (
    SELECT 1 FROM application_details d
    JOIN application_needs_you n ON n.application_id = d.application_id AND n.attempt = d.attempt
    JOIN needs_you t ON t.id = n.task_id
    WHERE d.application_id = applications.id AND d.attempt < applications.attempt
      AND d.review_json IS NOT NULL AND json_extract(d.execution_json, '$.state') = 'paused'
      AND t.kind = 'question' AND t.input <> 'file' AND t.resolved_at IS NULL
  )`;

export function createApplicationStore(store: JobStore) {
  // Retired approvals must be revoked before any Apply reader can queue them,
  // including callers that have not opened Profile or the workspace yet.
  createProfileStore(store);
  rebaseApplicationResumeArtifacts(store);
  const { sql } = store;
  const dataDir = profileDataDirectory(store);
  const parseRebasedResumeArtifact = (
    rawJson: string,
  ): ApplicationResumeArtifact | null =>
    parseRebasedResumeArtifactWithDir(rawJson, dataDir);

  const getResumeArtifact = (
    id: number,
    attempt?: number,
  ): ApplicationResumeArtifact | null =>
    getResumeArtifactFromStore(sql, dataDir, id, attempt);

  // Keep the previous attempt's complete reference before replacing its work.
  const archivePreviousResume = (id: number, attempt: number): void => {
    sql(`INSERT OR IGNORE INTO application_resume_archive (application_id, attempt, resume_artifact_json)
      SELECT application_id, attempt, resume_artifact_json FROM application_details
      WHERE application_id = ? AND attempt < ?`).run(id, attempt);
  };

  const finalizeConfirmedSubmission = (
    jobId: number,
    applicationId: number,
    fallbackAttempt: number,
    receipt: SubmissionOutcomeRecord,
    submittedAtMs: number,
  ): void => {
    finalizeConfirmedSubmissionProjection({
      store,
      dataDir,
      jobId,
      applicationId,
      fallbackAttempt,
      receipt,
      submittedAtMs,
    });
  };
  const changed = (ids: number[] | null = null, deliveryChanged = false) =>
    store.notify({
      cause: "application",
      ...(deliveryChanged ? { deliveryChanged: true } : {}),
      stages: ["resume", "applied"],
      ids,
      searchId: null,
    });
  const deliveryChanged = (jobId: number) => changed([jobId], true);
  const modelWaits = applicationModelWaits(store);
  /**
   * Each row with where it stands. The status comes from the one rule in a
   * read of its own, for all the rows at once: the statements above stay
   * short, and the rule is compiled once however they are filtered.
   */
  const toRows = <T extends Row>(rows: readonly T[]): ApplicationRow[] => {
    // Read by job: a job has one application, and its tracker row is
    // looked up by the job's id.
    const statuses = readApplicationStatuses(
      sql,
      rows.map((row) => row.job_id),
    );
    return rows.map((row) => ({
      ...toStoredRow(row, statuses.get(row.job_id) ?? NO_TRACKER_ROW_STATUS),
      ...modelWaitFor(store, {
        id: row.id,
        state: row.state,
        attempt: row.attempt,
        receiptCheckPending: row.receipt_check_pending,
      }),
    }));
  };

  const getApplication = (id: number): ApplicationRow | null => {
    const row = sql(
      `SELECT ${COLUMNS} FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = ?`,
    ).get(id) as Row | undefined;
    return row ? (toRows([row])[0] ?? null) : null;
  };
  const needsYou = createNeedsYouStore(store, changed);
  /** A sent application waits for a reply, so it stands with the active ones. */
  const leaveArchive = (jobId: number) =>
    sql(
      "UPDATE tracker SET archived_at = NULL WHERE job_id = ? AND archived_at IS NOT NULL",
    ).run(jobId);

  return {
    applyHistory() {
      return applyHistorySnapshot(store, () => this.history(), historyOutcome);
    },

    /** All stored application and hiring history, without list-view limits. */
    history(): CandidateApplicationHistory {
      const steps = new Map<
        number,
        NonNullable<CandidateApplicationHistory["applications"][number]["openSteps"]>
      >();
      const tasks = activeEmployerTasks(store, true);
      const prompts = traceSafe(
        tasks.map((task) => prepareFitEvidenceText(task.prompt)),
      ) as string[];
      for (const [index, task] of tasks.entries()) {
        const open = steps.get(task.applicationId) ?? [];
        open.push({
          taskId: task.taskId,
          kind: task.kind,
          siteOrigin: task.siteOrigin
            ? normalizeHttpOrigin(task.siteOrigin)
            : null,
          prompt: finishFitEvidenceText(prompts[index]!),
          openedAt: task.openedAt,
          parked: task.parked,
        });
        steps.set(task.applicationId, open);
      }
      const reviews = applicationSendReviews(sql);
      const historyUrls = applicationHistoryUrls(store);
      const appRecords = sql(`SELECT ${COLUMNS}, j.url, j.apply_url, a.submission_outcome_json,
          COALESCE(h.revision, 0) AS journal_revision
        FROM applications a
        JOIN jobs j ON j.id = a.job_id
        LEFT JOIN temp.history_journals h ON h.id = a.id
        ORDER BY a.id`).all() as (Row & {
        url: string;
        apply_url: string | null;
        submission_outcome_json: string | null;
        journal_revision: number;
      })[];
      historyUrls.prefetch(appRecords);
      const appRows = toRows(appRecords);
      const applications = appRecords.map((record, index) => {
        const safeUrl = sanitizeRecordedUrl(record.url) ?? "";
        const safeApplyUrl = record.apply_url
          ? (sanitizeRecordedUrl(record.apply_url) ?? null)
          : null;
        const known = new Set(
          [safeUrl, safeApplyUrl]
            .filter((value): value is string => Boolean(value))
            .map(normalizeUrl),
        );
        const recordedUrls = historyUrls(record).filter(
          (url) => !known.has(normalizeUrl(url)),
        );
        return {
          ...appRows[index]!,
          source: "applications" as const,
          ...(steps.has(record.id) ? { openSteps: steps.get(record.id)! } : {}),
          url: safeUrl,
          applyUrl: safeApplyUrl,
          ...(recordedUrls.length ? { recordedUrls } : {}),
          submissionOutcome: historyOutcome(
            reviews.get(record.id)?.receipt ??
              (record.submission_outcome_json
                ? SubmissionOutcomeRecordSchema.parse(
                    JSON.parse(record.submission_outcome_json),
                  )
                : null),
          ),
        };
      });
      const events = new Map<number, TrackerEvent[]>();
      const eventRows = sql(
        "SELECT * FROM tracker_events ORDER BY at DESC, id DESC",
      ).all() as {
        job_id: number;
        id: number;
        kind: TrackerEvent["kind"];
        at: number;
        title: string;
        body: string | null;
        due_at: number | null;
        done_at: number | null;
        place: string | null;
      }[];
      // traceSafe builds its secret matchers once per call. Batch the fields
      // on each read so newly observed mailbox text is still redacted.
      const fields = traceSafe(
        eventRows.map(({ title, body, place }) => [
          prepareFitEvidenceText(title),
          body === null
            ? null
            : prepareFitEvidenceText(body, { trackerBody: true }),
          place === null ? null : prepareFitEvidenceText(place),
        ]),
      ) as [string, string | null, string | null][];
      for (const [index, event] of eventRows.entries()) {
        const [title, body, place] = fields[index]!;
        const recorded: TrackerEvent = {
          id: event.id,
          kind: event.kind,
          at: toIso(event.at),
          title: compactRedactedEvidence(title),
          body: body === null ? null : compactRedactedEvidence(body),
          place: place === null ? null : compactRedactedEvidence(place),
          dueAt: event.due_at === null ? null : toIso(event.due_at),
          doneAt: event.done_at === null ? null : toIso(event.done_at),
        };
        const entries = events.get(event.job_id) ?? [];
        entries.push(recorded);
        events.set(event.job_id, entries);
      }
      const tracker = (
        sql(`SELECT t.job_id, j.title, j.company,
        t.status, t.status_at, t.applied_at FROM tracker t
        JOIN jobs j ON j.id = t.job_id ORDER BY t.job_id`).all() as {
          job_id: number;
          title: string;
          company: string;
          status: CandidateApplicationHistory["tracker"][number]["status"];
          status_at: number;
          applied_at: number | null;
        }[]
      ).map((record) => ({
        source: "tracker" as const,
        jobId: record.job_id,
        title: record.title,
        company: record.company,
        status: record.status,
        statusAt: toIso(record.status_at),
        appliedAt: record.applied_at === null ? null : toIso(record.applied_at),
        events: events.get(record.job_id) ?? [],
      }));
      return { applications, tracker };
    },
    /** Resolves a chat instruction once, so later arrivals cannot widen it. */
    selectedJobIds(input: JobSelectionInput): number[] {
      const selection = JobSelectionSchema.parse(input);
      if ("ids" in selection) return [...new Set(selection.ids)];
      if (!APPLY_FILTER_STAGES.has(selection.filter.stage))
        throw new Error("Apply takes the To review or Approved filter.");
      const filter = toFilterSql(selection.filter);
      return (
        sql(`SELECT j.id FROM jobs j WHERE ${filter.where}
        AND j.id NOT IN (SELECT value FROM json_each(?)) ORDER BY j.id`).all(
          ...filter.params,
          JSON.stringify(selection.except),
        ) as { id: number }[]
      ).map((row) => row.id);
    },
    /** Queues jobs with a ready resume; the browser runner consumes these rows separately. */
    applyJobs(
      input: ApplyJobsInput,
      requestedMode: ApplicationApplyMode = DEFAULT_APPLICATION_APPLY_MODE,
      instruction?: { conversationId: string; mode: ApplicationAutomationMode },
      options?: { maxApplicationsPerEmployerPerWeek?: number | null },
    ): ApplyJobsQueueResult {
      const mode = ApplicationApplyModeSchema.parse(requestedMode);
      const { selection, bulk, skipEmployersWithOpenNeedsYou, quietNeedsYou } =
        ApplyJobsInputSchema.parse(input);
      if (
        !("ids" in selection) &&
        !APPLY_FILTER_STAGES.has(selection.filter.stage)
      ) {
        throw new Error("Apply takes the To review or Approved filter.");
      }
      const selected = "ids" in selection ? [...new Set(selection.ids)] : null;
      const isBulkWave = Boolean(bulk) || !("ids" in selection);
      const filter =
        "ids" in selection
          ? {
              where: "j.id IN (SELECT value FROM json_each(?))",
              params: [JSON.stringify(selected)],
            }
          : toFilterSql(selection.filter);
      const where =
        "ids" in selection
          ? filter.where
          : `${filter.where} AND j.id NOT IN (SELECT value FROM json_each(?))`;
      const params: SQLInputValue[] = [
        ...filter.params,
        ...("ids" in selection ? [] : [JSON.stringify(selection.except)]),
      ];
      const bulkWhere = `${where} AND ${CAN_QUEUE_BULK_APPLICATION}`;
      // Chat reports every requested id, including protected rows. Bulk queue
      // eligibility still applies to the write, regardless of how ids arrived.
      const reportAllIds = selected !== null && (!bulk || instruction !== undefined);
      const matchingWhere = bulk && !reportAllIds ? bulkWhere : where;
      // An explicit retry can include a job with a recorded stop.
      const queueWhere = selected && !bulk ? where : bulkWhere;
      return store.transaction(() => {
        const now = Date.now();
        const count = (condition: string) =>
          (
            sql(`SELECT count(*) AS n FROM jobs j WHERE ${condition}`).get(
              ...params,
            ) as { n: number }
          ).n;
        const total = reportAllIds ? selected.length : count(matchingWhere);
        const ready = count(`${matchingWhere} AND ${HAS_APPLY_READY_RESUME}`);
        const openEmployerRows = readEmployerRowsHoldingApply(store);
        const employerBlockedByJob = new Map<number, EmployerNeedsYouSummary>();
        const siteQuotaBlockedByJob = new Map<number, SiteQuotaCooldown>();
        const pacingBlockedByJob = new Map<
          number,
          { company: string; limit: number }
        >();
        const rawEmployerLimit = options?.maxApplicationsPerEmployerPerWeek;
        const employerLimit =
          isBulkWave &&
          typeof rawEmployerLimit === "number" &&
          Number.isInteger(rawEmployerLimit) &&
          rawEmployerLimit >= 1
            ? rawEmployerLimit
            : null;
        const activeCooldowns = isBulkWave
          ? readActiveSiteQuotaCooldowns(sql, now)
          : [];

        if (
          (skipEmployersWithOpenNeedsYou && openEmployerRows.length > 0) ||
          activeCooldowns.length > 0 ||
          employerLimit !== null
        ) {
          const candidates = sql(
            `SELECT j.id, j.company, j.url, j.apply_url, a.state AS app_state, a.submitted_at AS app_submitted_at,
                    json_extract(a.submission_outcome_json, '$.outcome') AS app_outcome
             FROM jobs j
             LEFT JOIN applications a ON a.job_id = j.id
             WHERE ${queueWhere} AND ${HAS_APPLY_READY_RESUME}
             ORDER BY j.id`,
          ).all(...params) as Array<{
            id: number;
            company: string;
            url: string;
            apply_url: string | null;
            app_state: string | null;
            app_submitted_at: number | null;
            app_outcome: string | null;
          }>;
          const usedByEmployer =
            employerLimit !== null
              ? readEmployerPacingUsageMap(sql, now)
              : new Map<string, number>();
          for (const candidate of candidates) {
            // Only apply bulk gating to candidates that would actually be inserted or re-queued.
            const canInsertOrRequeue =
              candidate.app_state === null ||
              ((candidate.app_state === "stopped" ||
                candidate.app_state === "failed") &&
                candidate.app_submitted_at === null &&
                candidate.app_outcome !== "outcome_uncertain");
            if (!canInsertOrRequeue) continue;
            if (skipEmployersWithOpenNeedsYou && openEmployerRows.length > 0) {
              const summary = buildEmployerNeedsYouSummaryForJob(
                openEmployerRows,
                candidate.id,
                candidate.company,
              );
              if (summary) {
                employerBlockedByJob.set(candidate.id, summary);
                continue;
              }
            }
            if (activeCooldowns.length > 0) {
              const targetOrigin =
                normalizeHttpOrigin(candidate.apply_url) ??
                normalizeHttpOrigin(candidate.url);
              const cooldown = findMatchingSiteQuotaCooldown(
                activeCooldowns,
                targetOrigin,
                candidate.company,
              );
              if (cooldown) {
                siteQuotaBlockedByJob.set(candidate.id, cooldown);
                continue;
              }
            }
            if (employerLimit !== null) {
              const key = normalizeEmployerKey(candidate.company);
              if (key) {
                const used = usedByEmployer.get(key) ?? 0;
                if (used >= employerLimit) {
                  pacingBlockedByJob.set(candidate.id, {
                    company: candidate.company,
                    limit: employerLimit,
                  });
                  continue;
                }
                usedByEmployer.set(key, used + 1);
              }
            }
          }
        }
        const excludedBlockedIds = [
          ...new Set([
            ...employerBlockedByJob.keys(),
            ...siteQuotaBlockedByJob.keys(),
            ...pacingBlockedByJob.keys(),
          ]),
        ];
        const insertWhere =
          excludedBlockedIds.length > 0
            ? `${queueWhere} AND ${HAS_APPLY_READY_RESUME} AND j.id NOT IN (SELECT value FROM json_each(?))`
            : `${queueWhere} AND ${HAS_APPLY_READY_RESUME}`;
        const insertParams: SQLInputValue[] =
          excludedBlockedIds.length > 0
            ? [...params, JSON.stringify(excludedBlockedIds)]
            : params;
        const queuedInBulkFlag = isBulkWave ? 1 : 0;
        const quietNeedsYouFlag = quietNeedsYou ? 1 : 0;
        const result = sql(
          `INSERT INTO applications (job_id, mode, state, queued_at, updated_at, queued_in_bulk, quiet_needs_you, daily_run_owned, site_quota_paused)
           SELECT j.id, ?, 'queued', ?, ?, ?, ?,
             CASE
               WHEN ? = 1 AND ? = 1 AND EXISTS (
                 SELECT 1 FROM daily_run_shortlist d
                 WHERE d.job_id = j.id AND d.cycle_id IS NOT NULL
               ) THEN 1
               ELSE 0
             END,
             0
           FROM jobs j
           WHERE ${insertWhere}
           ON CONFLICT(job_id) DO UPDATE SET
             prior_verdict_json = CASE
               WHEN applications.site_quota_paused = 1 AND applications.attempt = 0
                 THEN applications.prior_verdict_json
               WHEN applications.posting_closed = 1
                 OR applications.disposition IS NOT NULL
                 OR COALESCE(trim(applications.error), '') <> ''
               THEN json_object(
                 'state', CASE
                   WHEN applications.posting_closed = 1 THEN 'closed'
                   WHEN applications.disposition = 'skipped' THEN 'skipped'
                   ELSE applications.state
                 END,
                 'postingClosed', applications.posting_closed = 1,
                 'disposition', applications.disposition,
                 'error', applications.error
               )
               ELSE applications.prior_verdict_json
             END,
             mode = excluded.mode, state = 'queued', queued_at = excluded.queued_at,
             updated_at = excluded.updated_at, error = NULL, disposition = NULL, posting_closed = 0,
             queued_in_bulk = excluded.queued_in_bulk,
             quiet_needs_you = excluded.quiet_needs_you,
             daily_run_owned = excluded.daily_run_owned,
             site_quota_paused = 0
           WHERE applications.state IN ('stopped', 'failed')
             AND applications.submitted_at IS NULL
             AND COALESCE(json_extract(applications.submission_outcome_json, '$.outcome'), 'not_submitted') <> 'outcome_uncertain' RETURNING id, job_id`,
        ).all(
          mode,
          now,
          now,
          queuedInBulkFlag,
          quietNeedsYouFlag,
          queuedInBulkFlag,
          quietNeedsYouFlag,
          ...insertParams,
        ) as {
          id: number;
          job_id: number;
        }[];
        for (const { id, job_id } of result) {
          sql(
            `UPDATE jobs SET fit_stale = 0 WHERE id = ? AND fit_stale <> 0`,
          ).run(job_id);
          sql(
            `UPDATE tracker SET status = 'applying', status_at = ?, archived_at = NULL
             WHERE job_id = ? AND status IN ('withdrawn', 'not_sent') AND applied_at IS NULL`,
          ).run(now, job_id);
          if (instruction)
            sql(`INSERT INTO application_instructions (application_id, conversation_id, mode)
            VALUES (?, ?, ?) ON CONFLICT(application_id) DO UPDATE SET conversation_id = excluded.conversation_id, mode = excluded.mode`).run(
              id,
              instruction.conversationId,
              instruction.mode,
            );
          else
            sql(
              "DELETE FROM application_instructions WHERE application_id = ?",
            ).run(id);
        }
        const queued = result.length;
        const queuedJobIds = result.map((row) => row.job_id);
        const employerNeedsYouNotices: ApplyEmployerNeedsYouNotice[] = [];
        if (queuedJobIds.length > 0 && openEmployerRows.length > 0) {
          const queuedJobs = sql(
            `SELECT id, company FROM jobs WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`,
          ).all(JSON.stringify(queuedJobIds)) as Array<{
            id: number;
            company: string;
          }>;
          const noticeByEmployer = new Map<
            string,
            ApplyEmployerNeedsYouNotice
          >();
          for (const queuedJob of queuedJobs) {
            const employerKey = normalizeNeedsYouEmployerKey(queuedJob.company);
            if (!employerKey) continue;
            const summary = buildEmployerNeedsYouSummaryForJob(
              openEmployerRows,
              queuedJob.id,
              queuedJob.company,
            );
            if (!summary) continue;
            const existing = noticeByEmployer.get(employerKey);
            if (existing) {
              existing.queuedJobIds.push(queuedJob.id);
            } else {
              noticeByEmployer.set(employerKey, {
                ...summary,
                queuedJobIds: [queuedJob.id],
              });
            }
          }
          employerNeedsYouNotices.push(
            ...[...noticeByEmployer.values()].sort((a, b) => {
              if (b.openTaskCount !== a.openTaskCount)
                return b.openTaskCount - a.openTaskCount;
              return a.company.localeCompare(b.company);
            }),
          );
        }
        let skipped: ApplyJobSkip[] = [];
        if (queued < total) {
          const skippedRows = sql(`SELECT j.id AS jobId, j.title, j.company,
              CASE
                WHEN a.posting_closed = 1 OR a.submitted_at IS NOT NULL
                  OR json_extract(a.submission_outcome_json, '$.outcome') = 'outcome_uncertain'
                  THEN 'application_exists'
                WHEN j.stage NOT IN ('shortlisted', 'resume') THEN 'job_moved'
                WHEN r.state = 'failed' THEN 'resume_failed'
                WHEN (r.level = 'aggressive' AND r.state = 'ready' AND r.approved_at IS NULL)
                  OR (
                    NOT (${HAS_APPLY_READY_RESUME})
                    AND COALESCE((SELECT write_resumes_on_shortlist FROM profile_settings WHERE id = 1), 1) = 0
                    AND (r.level = 'aggressive' OR (r.job_id IS NULL AND ${DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE}))
                  )
                  THEN 'resume_approval_required'
                WHEN NOT (${HAS_APPLY_READY_RESUME}) THEN 'resume_waiting'
                ELSE 'application_exists'
              END AS reason,
              CASE WHEN a.posting_closed = 1 THEN 'closed'
                WHEN json_extract(a.submission_outcome_json, '$.outcome') = 'outcome_uncertain' THEN 'uncertain'
                WHEN a.submitted_at IS NOT NULL THEN 'submitted'
                ELSE COALESCE(a.disposition, a.state) END AS applicationState,
              r.posting_result_json,
              CASE
                WHEN r.level = 'aggressive' AND r.state = 'ready' AND r.approved_at IS NULL
                  THEN 'Review the proposed assumptions and approve this Aggressive resume before applying.'
                WHEN NOT (${HAS_APPLY_READY_RESUME})
                  AND COALESCE((SELECT write_resumes_on_shortlist FROM profile_settings WHERE id = 1), 1) = 0
                  AND (r.level = 'aggressive' OR (r.job_id IS NULL AND ${DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE}))
                  THEN 'Write, review, and approve this Aggressive resume before applying.'
                WHEN NOT (${HAS_APPLY_READY_RESUME}) THEN r.error
                ELSE a.error
              END AS detail
              FROM jobs j
              LEFT JOIN resumes r ON r.job_id = j.id
              LEFT JOIN applications a ON a.job_id = j.id
              WHERE ${matchingWhere} AND j.id NOT IN (SELECT value FROM json_each(?))
              ORDER BY j.id`).all(
            ...params,
            JSON.stringify(queuedJobIds),
          ) as (Omit<ApplyJobSkip, "postingResult"> & {
            posting_result_json: string | null;
          })[];
          skipped = skippedRows.map(({ posting_result_json, ...entry }) => {
            const postingResult =
              entry.reason === "resume_failed"
                ? readResumePostingResult(posting_result_json, entry.detail)
                : undefined;
            return postingResult ? { ...entry, postingResult } : entry;
          });
          if (
            employerBlockedByJob.size > 0 ||
            siteQuotaBlockedByJob.size > 0 ||
            pacingBlockedByJob.size > 0
          ) {
            skipped = skipped.map((entry) => {
              // Only insertable or requeueable candidates enter these maps.
              const blocker = employerBlockedByJob.get(entry.jobId);
              if (blocker) {
                return {
                  ...entry,
                  applicationState: null,
                  reason: "employer_needs_you" as const,
                  detail: formatEmployerNeedsYouSkipDetail(blocker),
                };
              }
              const cooldown = siteQuotaBlockedByJob.get(entry.jobId);
              if (cooldown) {
                return {
                  ...entry,
                  applicationState: null,
                  reason: "site_quota_cooldown" as const,
                  detail: formatSiteQuotaSkipDetail(cooldown),
                };
              }
              const pacing = pacingBlockedByJob.get(entry.jobId);
              if (pacing) {
                return {
                  ...entry,
                  applicationState: null,
                  reason: "employer_pacing_limit" as const,
                  detail: formatEmployerPacingSkipDetail(
                    pacing.company,
                    pacing.limit,
                  ),
                };
              }
              return entry;
            });
          }
          if (reportAllIds) {
            const handled = new Set([
              ...queuedJobIds,
              ...skipped.map(({ jobId }) => jobId),
            ]);
            for (const jobId of selected)
              if (!handled.has(jobId))
                skipped.push({
                  jobId,
                  title: null,
                  company: null,
                  reason: "job_missing",
                  applicationState: null,
                  detail: null,
                });
          }
        }
        if (queued > 0)
          changed(queuedJobIds.length <= 200 ? queuedJobIds : null);
        return {
          queued,
          unchanged: ready - queued,
          notReady: total - ready,
          queuedJobIds,
          skipped,
          ...(employerNeedsYouNotices.length > 0
            ? { employerNeedsYouNotices }
            : {}),
        };
      });
    },

    getApplication,

    instructionFor(
      id: number,
    ): { conversationId: string; mode: ApplicationAutomationMode } | null {
      const row = sql(
        "SELECT conversation_id, mode FROM application_instructions WHERE application_id = ?",
      ).get(id) as
        | { conversation_id: string; mode: ApplicationAutomationMode }
        | undefined;
      return row
        ? { conversationId: row.conversation_id, mode: row.mode }
        : null;
    },

    /**
     * What a running attempt's AI request waits on (null once the model
     * answers or the request ends). Memory only, so nothing is written.
     */
    setModelWait(
      id: number,
      attempt: number,
      wait: ApplicationModelWait | null,
    ): void {
      const current = modelWaits.get(id);
      if (current && current.attempt !== attempt && !wait) return;
      if (current?.attempt === attempt && current.wait === wait) return;
      if (!current && !wait) return;
      // A late provider event must not replace the next attempt's label.
      // Still release our own entry after the attempt ends or is removed.
      const row = sql(
        "SELECT job_id FROM applications WHERE id = ? AND attempt = ? AND state = 'running'",
      ).get(id, attempt) as { job_id: number } | undefined;
      if (!wait) modelWaits.delete(id);
      if (!row) return;
      if (wait) modelWaits.set(id, { attempt, wait });
      store.notify({
        cause: "application_progress",
        stages: [],
        ids: [row.job_id],
        searchId: null,
      });
    },

    forJobs(jobIds: readonly number[]): ApplicationRow[] {
      // A Daily run can span many UI pages. json_each uses one bound parameter.
      return toRows(
        sql(`SELECT ${COLUMNS} FROM applications a JOIN jobs j ON j.id = a.job_id
        WHERE a.job_id IN (SELECT value FROM json_each(?))`).all(
          JSON.stringify(jobIds),
        ) as Row[],
      );
    },

    /** Remember an interrupted or scheduled-release send, including across a quit before it settles. */
    scheduleReceiptCheck(
      id: number,
      attempt: number,
      options?: { checkAt?: number | null; reschedule?: boolean },
    ): boolean {
      const hasCheckAt =
        options?.checkAt !== undefined && options.checkAt !== null;
      const checkAt =
        hasCheckAt && Number.isFinite(options.checkAt)
          ? Math.trunc(options.checkAt!)
          : null;
      // A reopened send can belong to an earlier attempt of this same
      // application. Reconstruct its canonical identity before matching.
      const resultId = "json_extract(submission_outcome_json,'$.resultId')";
      const prefix = "('application_' || id || '_attempt_')";
      const sendAttempt = `CAST(substr(${resultId}, length(${prefix}) + 1) AS INTEGER)`;
      const eligible = `SELECT id, attempt FROM applications WHERE id=? AND attempt=?
        AND state IN ('running','submitting','uncertain') AND submitted_at IS NULL
        AND posting_closed=0 AND disposition IS NULL
        AND (state='running' OR submission_outcome_json IS NULL OR
          (json_extract(submission_outcome_json,'$.outcome') = 'outcome_uncertain'
            AND json_extract(submission_outcome_json,'$.applicationRecordId') = 'application_' || id
            AND ${sendAttempt} BETWEEN 1 AND attempt
            AND ${resultId} = ${prefix} || ${sendAttempt}
            AND json_extract(submission_outcome_json,'$.browserAction.reason') IS NOT 'awaiting_email_verification'))`;
      return store.transaction(() => {
        const inserted = sql(
          `INSERT OR IGNORE INTO application_receipt_checks (application_id, attempt, check_at)
           SELECT id, attempt, ? FROM (${eligible})`,
        ).run(checkAt, id, attempt);
        let updated = false;
        if (!inserted.changes && checkAt !== null) {
          const exists = sql(eligible).get(id, attempt);
          if (exists) {
            const update = options?.reschedule
              ? sql(
                  `UPDATE application_receipt_checks
                   SET check_at=?, interruption=NULL
                   WHERE application_id=? AND attempt=?
                     AND (interruption IS NOT NULL OR check_at IS NOT ?)`,
                ).run(checkAt, id, attempt, checkAt)
              : sql(
                  `UPDATE application_receipt_checks
                   SET check_at=?
                   WHERE application_id=? AND attempt=? AND interruption IS NULL
                     AND check_at IS NOT ?`,
                ).run(checkAt, id, attempt, checkAt);
            updated = Boolean(update.changes);
          }
        }
        if (inserted.changes || updated) deliveryChanged(getApplication(id)!.jobId);
        return Boolean(inserted.changes || updated);
      });
    },

    hasPendingReceiptCheck(): boolean {
      // An idle queue should never scan the person's past unconfirmed sends.
      return !!sql(`SELECT 1 FROM application_receipt_checks c
        CROSS JOIN applications a ON a.id=c.application_id AND a.attempt=c.attempt
        WHERE c.interruption IS NULL AND a.state='uncertain' LIMIT 1`).get();
    },

    hasDueReceiptCheck(now = Date.now()): boolean {
      return !!sql(`SELECT 1 FROM application_receipt_checks c
        CROSS JOIN applications a ON a.id=c.application_id AND a.attempt=c.attempt
        WHERE c.interruption IS NULL AND a.state='uncertain'
          AND (c.check_at IS NULL OR c.check_at <= ?) LIMIT 1`).get(now);
    },

    nextPendingReceiptCheckAt(now = Date.now()): number | null {
      const row = sql(`SELECT MIN(c.check_at) AS next_at FROM application_receipt_checks c
        CROSS JOIN applications a ON a.id=c.application_id AND a.attempt=c.attempt
        WHERE c.interruption IS NULL AND a.state='uncertain'
          AND c.check_at IS NOT NULL AND c.check_at > ?`).get(now) as
        | { next_at: number | null }
        | undefined;
      return row?.next_at ?? null;
    },

    pendingReceiptChecks(options?: { dueAt?: number }): ApplicationRow[] {
      const rows =
        options?.dueAt !== undefined
          ? (sql(`SELECT ${COLUMNS} FROM application_receipt_checks c
              JOIN applications a ON a.id=c.application_id AND a.attempt=c.attempt
              JOIN jobs j ON j.id=a.job_id
              WHERE c.interruption IS NULL AND a.state='uncertain'
                AND (c.check_at IS NULL OR c.check_at <= ?)
              ORDER BY COALESCE(c.check_at, 0), a.updated_at, a.id`).all(
              options.dueAt,
            ) as Row[])
          : (sql(`SELECT ${COLUMNS} FROM application_receipt_checks c
              JOIN applications a ON a.id=c.application_id AND a.attempt=c.attempt
              JOIN jobs j ON j.id=a.job_id WHERE c.interruption IS NULL AND a.state='uncertain'
              ORDER BY COALESCE(c.check_at, 0), a.updated_at, a.id`).all() as Row[]);
      return toRows(rows);
    },

    finishReceiptCheck(
      id: number,
      attempt: number,
      interruption?: "stopped" | "failed",
    ): boolean {
      return store.transaction(() => {
        const update = interruption
          ? sql(`UPDATE application_receipt_checks SET interruption=?
              WHERE application_id=? AND attempt=? AND interruption IS NULL`).run(
              interruption, id, attempt,
            )
          : sql(`DELETE FROM application_receipt_checks
              WHERE application_id=? AND attempt=?`).run(id, attempt);
        if (update.changes) deliveryChanged(getApplication(id)!.jobId);
        return Boolean(update.changes);
      });
    },

    getSendReview(id: number) {
      return applicationSendReviews(sql).get(id);
    },

    /**
     * Every ledger record for this application's sends, oldest first,
     * including records a later revision of the same call superseded (a
     * confirmation reopened for checking, then settled). Read-only history:
     * the effective outcome per call stays `getSendReview`'s.
     */
    getSendHistory(id: number): SubmissionOutcomeRecord[] {
      const row = getApplication(id);
      if (!row) return [];
      return (
        sql(
          `SELECT value FROM send_outcomes WHERE job_id = ? AND json_valid(value) ORDER BY rowid`,
        ).all(String(row.jobId)) as { value: string }[]
      ).flatMap(({ value }) => {
        const parsed = SubmissionOutcomeRecordSchema.safeParse(
          JSON.parse(value),
        );
        return parsed.success &&
          isOwnApplicationAttemptLineage(row, parsed.data)
          ? [parsed.data]
          : [];
      });
    },

    /**
     * Ids of the `getSendHistory` records the ledger holds in effect now: one
     * per send call (the `send_keys` pointer, or the latest record of a call
     * without a key). Every other record of that call was replaced by a later
     * revision of the same send and is history, not another send.
     */
    getSendHistoryInEffect(id: number): string[] {
      const row = getApplication(id);
      if (!row) return [];
      return effectiveLedgerOutcomes(sql, row.jobId).flatMap((entry) => {
        const parsed = SubmissionOutcomeRecordSchema.safeParse(
          JSON.parse(entry.value),
        );
        return parsed.success &&
          isOwnApplicationAttemptLineage(row, parsed.data)
          ? [parsed.data.id]
          : [];
      });
    },

    getMailboxReceipt(id: number) {
      const row = sql(`SELECT r.result, r.received_at, r.checked_at,
            ${employerMailAfterSend("e.at")} AS employer_mail_at,
            ${employerMailAfterSend(EVENT_PRECISION)} AS employer_mail_precision
          FROM applications a
          LEFT JOIN application_standing_sends p ON ${STANDING_SEND_OF_ROW}
          LEFT JOIN application_mailbox_receipts r
            ON r.application_id = a.id AND r.send_no = p.send_no
          WHERE a.id = ? AND a.state = 'submitted' AND a.submitted_at IS NOT NULL`).get(id) as
        | {
            result: "receipt_observed" | "no_receipt_observed" | null;
            received_at: number | null;
            checked_at: number | null;
            employer_mail_at: number | null;
            employer_mail_precision: "day" | "unknown" | null;
          }
        | undefined;
      if (!row) return undefined;
      if (row.result !== "receipt_observed" && row.employer_mail_at !== null)
        return {
          result: "receipt_observed" as const,
          // Only a full time is shown as one.
          receivedAt:
            row.employer_mail_precision === null
              ? toIso(row.employer_mail_at)
              : null,
          checkedAt: toIso(row.checked_at ?? row.employer_mail_at),
        };
      return row.result && row.checked_at !== null
        ? {
            result: row.result,
            receivedAt: row.received_at === null ? null : toIso(row.received_at),
            checkedAt: toIso(row.checked_at),
          }
        : undefined;
    },

    getSubmissionReceipt(id: number): SubmissionOutcomeRecord | null {
      const row = sql(
        `SELECT submission_outcome_json, (${REVIEWABLE_APPLICATION}) AS reviewable
         FROM applications WHERE id = ?`,
      ).get(id) as
        | { submission_outcome_json: string | null; reviewable: number }
        | undefined;
      if (row?.reviewable) {
        const projected = applicationSendReviews(sql).get(id);
        if (projected?.receipt) return projected.receipt;
      }
      return row?.submission_outcome_json
        ? SubmissionOutcomeRecordSchema.parse(
            JSON.parse(row.submission_outcome_json),
          )
        : null;
    },

    recordOrigin(id: number, origin: string): void {
      origin = new URL(origin).origin;
      if (!/^https?:/u.test(origin))
        throw new Error("An application site must use HTTP or HTTPS.");
      sql(
        "INSERT OR IGNORE INTO application_origins (application_id, origin) VALUES (?, ?)",
      ).run(id, origin);
    },

    originsForApplications(ids: readonly number[]): string[] {
      return (
        sql(
          "SELECT DISTINCT origin FROM application_origins WHERE application_id IN (SELECT value FROM json_each(?))",
        ).all(JSON.stringify(ids)) as Array<{ origin: string }>
      ).map((row) => row.origin);
    },

    /**
     * Whether an application not yet sent keeps its prepared form at this
     * exact address. Durable, so it still holds after a restart, when the
     * browser no longer knows which tabs it filled.
     */
    holdsFormAt(url: string): boolean {
      return Boolean(
        sql(
          `SELECT 1 FROM applications a JOIN application_details d ON d.application_id = a.id
           WHERE a.state NOT IN ('submitted', 'uncertain')
             AND json_extract(d.review_json, '$.pageUrl') = ? LIMIT 1`,
        ).get(url),
      );
    },

    /** Details for one application, never part of a list or workspace snapshot. */
    getWork(id: number): ApplicationWork | null {
      const row = sql(
        "SELECT * FROM application_details WHERE application_id = ?",
      ).get(id) as
        | {
            attempt: number;
            resume_artifact_json: string;
            execution_json: string | null;
            review_json: string | null;
            authority_envelope_id: string | null;
            access_recheck: number;
            profile_digest: string;
          }
        | undefined;
      const resumeArtifact = row?.execution_json
        ? parseRebasedResumeArtifact(row.resume_artifact_json)
        : null;
      return row?.execution_json && resumeArtifact
        ? {
            attempt: row.attempt,
            resumeArtifact,
            execution: ApplyExecutionResultSchema.parse(
              JSON.parse(row.execution_json),
            ),
            reviewCard: row.review_json
              ? ApplicationReviewCardSchema.parse(JSON.parse(row.review_json))
              : null,
            authorityEnvelopeId: row.authority_envelope_id,
            accessRecheck: row.access_recheck > 0,
            profileDigest: row.profile_digest,
          }
        : null;
    },

    getResumeArtifact,

    /** Find the catalog artifact that supplied a retained upload (PDF or companion DOCX). */
    findResumeArtifact(
      id: number,
      artifactId: string,
      throughAttempt: number,
      digest?: string,
    ): ApplicationResumeArtifact | null {
      const docxParentId = artifactId.endsWith("_docx")
        ? artifactId.slice(0, -"_docx".length)
        : null;
      const row = sql(`SELECT resume_artifact_json FROM (
        SELECT attempt, resume_artifact_json FROM application_details WHERE application_id = ?
        UNION ALL
        SELECT attempt, resume_artifact_json FROM application_resume_archive WHERE application_id = ?
      ) WHERE attempt <= ?
        AND json_valid(resume_artifact_json)
        AND (
          (
            json_extract(resume_artifact_json, '$.id') = ?
            AND (
              ? IS NULL
              OR json_extract(resume_artifact_json, '$.sha256') = ? COLLATE NOCASE
              OR json_extract(resume_artifact_json, '$.docx.sha256') = ? COLLATE NOCASE
            )
          )
          OR (
            ? IS NOT NULL
            AND json_extract(resume_artifact_json, '$.id') = ?
            AND json_extract(resume_artifact_json, '$.docx.sha256') IS NOT NULL
            AND (
              ? IS NULL
              OR json_extract(resume_artifact_json, '$.docx.sha256') = ? COLLATE NOCASE
            )
          )
        )
      ORDER BY attempt DESC LIMIT 1`).get(
        id,
        id,
        throughAttempt,
        artifactId,
        digest ?? null,
        digest ?? null,
        digest ?? null,
        docxParentId,
        docxParentId,
        digest ?? null,
        digest ?? null,
      );
      return row
        ? parseRebasedResumeArtifact(String(row.resume_artifact_json))
        : null;
    },

    /** Indexed reads of the selected send and historical PDF/DOCX copies for this job. */
    getSendResumeHash(receipt: SubmissionOutcomeRecord): string | null {
      const row = sql(`SELECT json_extract(value, '$.resumeSha256') AS digest
        FROM send_preflights WHERE id = ? AND idempotency_key = ?
        AND json_extract(value, '$.jobId') = ?`).get(
        receipt.preflightId,
        receipt.idempotencyKey,
        receipt.jobId,
      );
      return typeof row?.digest === "string" ? row.digest.toLowerCase() : null;
    },

    resumePathsByHash(jobId: number, digest: string): string[] {
      return sql(`SELECT path FROM resume_pdf_assets WHERE job_id = ? AND sha256 = ? COLLATE NOCASE
        UNION
        SELECT json_extract(d.resume_artifact_json, '$.filePath') AS path
        FROM applications a JOIN application_resume_archive d ON d.application_id = a.id
        WHERE a.job_id = ?
          AND json_valid(d.resume_artifact_json)
          AND json_extract(d.resume_artifact_json, '$.sha256') = ? COLLATE NOCASE
        UNION
        SELECT json_extract(d.resume_artifact_json, '$.filePath') AS path
        FROM applications a JOIN application_details d ON d.application_id = a.id
        WHERE a.job_id = ?
          AND json_valid(d.resume_artifact_json)
          AND json_extract(d.resume_artifact_json, '$.sha256') = ? COLLATE NOCASE
        UNION
        SELECT json_extract(d.resume_artifact_json, '$.docx.filePath') AS path
        FROM applications a JOIN application_resume_archive d ON d.application_id = a.id
        WHERE a.job_id = ?
          AND json_valid(d.resume_artifact_json)
          AND json_extract(d.resume_artifact_json, '$.docx.filePath') IS NOT NULL
          AND json_extract(d.resume_artifact_json, '$.docx.sha256') = ? COLLATE NOCASE
        UNION
        SELECT json_extract(d.resume_artifact_json, '$.docx.filePath') AS path
        FROM applications a JOIN application_details d ON d.application_id = a.id
        WHERE a.job_id = ?
          AND json_valid(d.resume_artifact_json)
          AND json_extract(d.resume_artifact_json, '$.docx.filePath') IS NOT NULL
          AND json_extract(d.resume_artifact_json, '$.docx.sha256') = ? COLLATE NOCASE`)
        .all(
          jobId,
          digest,
          jobId,
          digest,
          jobId,
          digest,
          jobId,
          digest,
          jobId,
          digest,
        )
        .map((row) =>
          rebaseResumePdfPath(String(row.path), dataDir, { sha256: digest }),
        );
    },

    /** Job-level fallbacks without a send digest must predate or coincide with the press. */
    resumePdfAssetsThrough(
      jobId: number,
      throughMs: number,
    ): { filePath: string; sha256: string }[] {
      const rows = sql(`SELECT path, sha256 FROM resume_pdf_assets
        WHERE job_id = ? AND approved_at <= ?
        ORDER BY approved_at DESC, path, sha256`).all(jobId, throughMs) as {
        path: string;
        sha256: string;
      }[];
      return rows.map((row) => ({
        filePath: rebaseResumePdfPath(row.path, dataDir, {
          sha256: row.sha256,
        }),
        sha256: row.sha256.toLowerCase(),
      }));
    },

    /** This survives crashes and is independent of a completed review card. */
    saveAttemptProgress(
      id: number,
      attempt: number,
      progress: ApplicationAttemptProgress,
      options?: { allowSubmittedOrStopped?: boolean },
    ): boolean {
      const allowedStateClause = options?.allowSubmittedOrStopped
        ? "state IN ('running', 'submitted', 'stopped')"
        : "state = 'running'";
      const result =
        sql(`INSERT INTO application_attempt_progress (application_id, attempt, progress_json)
        SELECT id, attempt, ? FROM applications WHERE id = ? AND attempt = ? AND ${allowedStateClause}
        ON CONFLICT (application_id, attempt) DO UPDATE SET progress_json = excluded.progress_json`).run(
          JSON.stringify(ApplicationAttemptProgressSchema.parse(progress)),
          id,
          attempt,
        );
      return Number(result.changes) > 0;
    },

    getAttemptProgress(
      id: number,
      attempt: number,
    ): ApplicationAttemptProgress | null {
      const row = sql(`SELECT progress_json FROM application_attempt_progress
        WHERE application_id = ? AND attempt = ?`).get(id, attempt) as
        | { progress_json: string }
        | undefined;
      return row
        ? ApplicationAttemptProgressSchema.parse(JSON.parse(row.progress_json))
        : null;
    },

    earlierAttemptProgress(id: number, attempt: number) {
      const rows =
        sql(`SELECT attempt, progress_json FROM application_attempt_progress
        WHERE application_id = ? AND attempt < ? ORDER BY attempt`).all(
          id,
          attempt,
        ) as { attempt: number; progress_json: string }[];
      return rows.map((row) => ({
        attempt: row.attempt,
        ...ApplicationAttemptProgressSchema.parse(
          JSON.parse(row.progress_json),
        ),
      }));
    },

    setResumeArtifact(
      id: number,
      attempt: number,
      artifact: ApplicationResumeArtifact,
      profileDigest: string,
    ): boolean {
      const parsed = ApplicationResumeArtifactSchema.parse(artifact);
      artifact = rebaseResumeArtifactPaths(parsed, dataDir);
      return store.transaction(() => {
        const row = getApplication(id);
        if (!row || row.attempt !== attempt || row.state !== "running")
          return false;
        if (artifact.jobId !== String(row.jobId))
          throw new Error("The application resume belongs to another job.");
        const existing = sql(
          "SELECT attempt, execution_json, review_json FROM application_details WHERE application_id = ?",
        ).get(id) as
          | {
              attempt: number;
              execution_json: string | null;
              review_json: string | null;
            }
          | undefined;
        if (
          existing &&
          existing.attempt < attempt &&
          (existing.execution_json !== null || existing.review_json !== null)
        ) {
          // Keep the prior attempt's committed execution, review card, envelope,
          // and accessRecheck intact until this attempt writes a checkpoint
          // (`saveWork` / `saveConfirmedSubmissionWork`), while staging this
          // attempt's resume in `application_resume_archive` so crash/send
          // recovery and `getResumeArtifact` see it immediately.
          sql(`INSERT INTO application_resume_archive (application_id, attempt, resume_artifact_json)
            VALUES (?, ?, ?)
            ON CONFLICT(application_id, attempt) DO UPDATE SET
              resume_artifact_json = excluded.resume_artifact_json`).run(
            id,
            attempt,
            JSON.stringify(artifact),
          );
          return true;
        }
        archivePreviousResume(id, attempt);
        sql(
          "DELETE FROM application_resume_archive WHERE application_id = ? AND attempt = ?",
        ).run(id, attempt);
        sql(`INSERT INTO application_details (application_id, attempt, resume_artifact_json, profile_digest)
          VALUES (?, ?, ?, ?) ON CONFLICT(application_id) DO UPDATE SET attempt = excluded.attempt,
          resume_artifact_json = excluded.resume_artifact_json, execution_json = NULL,
          review_json = NULL, authority_envelope_id = NULL, profile_digest = excluded.profile_digest`).run(
          id,
          attempt,
          JSON.stringify(artifact),
          profileDigest,
        );
        return true;
      });
    },

    /** Admit one access retry only after the watcher excludes a person-held page. */
    recheckAccess(id: number, attempt: number): boolean {
      return store.transaction(() => {
        const result =
          sql(`UPDATE application_details SET access_recheck=2 WHERE application_id=? AND attempt=? AND access_recheck=1
          AND EXISTS (SELECT 1 FROM applications a WHERE a.id=application_id AND a.attempt=application_details.attempt AND a.state='needs_you')`).run(
            id,
            attempt,
          );
        if (result.changes) changed([getApplication(id)!.jobId]);
        return !!result.changes;
      });
    },

    /**
     * The person pressed Check again on a sign-in they finished: the next run
     * re-enters this application from its own address with GET, under the
     * same sign-in item. A site that still asks stops it there again.
     */
    retryAccessForPerson(id: number, attempt: number): boolean {
      return store.transaction(() => {
        const result =
          sql(`UPDATE application_details SET access_recheck=2 WHERE application_id=? AND attempt=?
          AND EXISTS (SELECT 1 FROM applications a WHERE a.id=application_id AND a.attempt=application_details.attempt AND a.state='needs_you')`).run(
            id,
            attempt,
          );
        if (result.changes) {
          sql(
            "UPDATE applications SET quiet_needs_you = 0, daily_run_owned = 0 WHERE id = ? AND attempt = ?",
          ).run(id, attempt);
          changed([getApplication(id)!.jobId]);
        }
        return !!result.changes;
      });
    },

    saveWork(
      id: number,
      work: Omit<ApplicationWork, "accessRecheck">,
    ): boolean {
      const parsedArtifact = ApplicationResumeArtifactSchema.parse(
        work.resumeArtifact,
      );
      const resumeArtifact = rebaseResumeArtifactPaths(parsedArtifact, dataDir);
      const execution = ApplyExecutionResultSchema.parse(work.execution);
      const review = ApplicationReviewCardSchema.nullable().parse(
        work.reviewCard,
      );
      return store.transaction(() => {
        const current = getApplication(id);
        if (
          !current ||
          current.attempt !== work.attempt ||
          current.state !== "running"
        )
          return false;
        if (resumeArtifact.jobId !== String(current.jobId))
          throw new Error("The application resume belongs to another job.");
        archivePreviousResume(id, work.attempt);
        sql(
          "DELETE FROM application_resume_archive WHERE application_id = ? AND attempt = ?",
        ).run(id, work.attempt);
        const executionJson = JSON.stringify(execution);
        const reviewJson = review ? JSON.stringify(review) : null;
        sql(`INSERT INTO application_details
          (application_id, attempt, resume_artifact_json, execution_json, review_json, authority_envelope_id, profile_digest)
          VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(application_id) DO UPDATE SET
          attempt = excluded.attempt, resume_artifact_json = excluded.resume_artifact_json,
          execution_json = excluded.execution_json, review_json = excluded.review_json,
          authority_envelope_id = excluded.authority_envelope_id, profile_digest = excluded.profile_digest, access_recheck = 0`).run(
          id,
          work.attempt,
          JSON.stringify(resumeArtifact),
          executionJson,
          reviewJson,
          work.authorityEnvelopeId,
          work.profileDigest,
        );
        recordObservedApplicationTargets(sql, current.jobId, {
          executionJson,
          reviewJson,
        });
        changed([current.jobId]);
        return true;
      });
    },

    /**
     * Persists confirmed submission details for either the active attempt or
     * an earlier attempt whose send just confirmed, preserving any newer
     * attempt's draft resume in `application_resume_archive` separately.
     */
    saveConfirmedSubmissionWork(
      id: number,
      work: Omit<ApplicationWork, "accessRecheck"> & {
        currentAttempt: number;
      },
    ): boolean {
      const parsedArtifact = ApplicationResumeArtifactSchema.parse(
        work.resumeArtifact,
      );
      const resumeArtifact = rebaseResumeArtifactPaths(parsedArtifact, dataDir);
      const execution = ApplyExecutionResultSchema.parse(work.execution);
      const review = ApplicationReviewCardSchema.nullable().parse(
        work.reviewCard,
      );
      return store.transaction(() => {
        const current = getApplication(id);
        const allowedStates =
          execution.state === "submitted"
            ? ["running", "submitted", "stopped"]
            : ["running", "submitted"];
        if (
          !current ||
          current.attempt !== work.currentAttempt ||
          !allowedStates.includes(current.state)
        )
          return false;
        if (resumeArtifact.jobId !== String(current.jobId))
          throw new Error("The application resume belongs to another job.");
        if (work.attempt < work.currentAttempt) {
          const existingDetails = sql(
            "SELECT attempt, execution_json FROM application_details WHERE application_id = ?",
          ).get(id) as
            | { attempt: number; execution_json: string | null }
            | undefined;
          // Never let a late confirmation for an earlier attempt overwrite a
          // newer attempt that already persisted submitted details.
          if (
            existingDetails &&
            existingDetails.attempt > work.attempt &&
            isExecutionSubmitted(existingDetails.execution_json)
          ) {
            return false;
          }
          // Archive the newer attempt's draft PDF before restoring the
          // confirmed earlier attempt's resume and details.
          sql(`INSERT OR IGNORE INTO application_resume_archive (application_id, attempt, resume_artifact_json)
            SELECT application_id, attempt, resume_artifact_json FROM application_details
            WHERE application_id = ? AND attempt != ?`).run(id, work.attempt);
        } else {
          archivePreviousResume(id, work.attempt);
        }
        sql(
          "DELETE FROM application_resume_archive WHERE application_id = ? AND attempt = ?",
        ).run(id, work.attempt);
        const executionJson = JSON.stringify(execution);
        const reviewJson = review ? JSON.stringify(review) : null;
        sql(`INSERT INTO application_details
          (application_id, attempt, resume_artifact_json, execution_json, review_json, authority_envelope_id, profile_digest)
          VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(application_id) DO UPDATE SET
          attempt = excluded.attempt, resume_artifact_json = excluded.resume_artifact_json,
          execution_json = excluded.execution_json, review_json = excluded.review_json,
          authority_envelope_id = excluded.authority_envelope_id, profile_digest = excluded.profile_digest, access_recheck = 0`).run(
          id,
          work.attempt,
          JSON.stringify(resumeArtifact),
          executionJson,
          reviewJson,
          work.authorityEnvelopeId,
          work.profileDigest,
        );
        recordObservedApplicationTargets(sql, current.jobId, {
          executionJson,
          reviewJson,
        });
        changed([current.jobId]);
        return true;
      });
    },

    /** A refused answer must no longer appear as a filled answer in the review. */
    discardReviewAnswers(
      id: number,
      attempt: number,
      questions: readonly string[],
      refusedLetterText?: string,
    ): boolean {
      return store.transaction(() => {
        const current = getApplication(id);
        if (
          !current ||
          current.attempt !== attempt ||
          !["running", "ready", "needs_you"].includes(current.state)
        )
          return false;
        const row = sql(
          "SELECT review_json FROM application_details WHERE application_id=? AND attempt=?",
        ).get(id, attempt) as { review_json: string | null } | undefined;
        if (!row?.review_json) return false;
        const card = ApplicationReviewCardSchema.parse(
          JSON.parse(row.review_json),
        );
        const refused = new Set(questions);
        const answers = card.answers.filter(
          (answer) => !refused.has(answer.question),
        );
        const refusedLetter =
          card.letter &&
          ((card.letter.text === refusedLetterText &&
            ((card.letter.fields ?? []).some((field) => refused.has(field)) ||
              (refused.has("Cover letter") && !card.letter.fields?.length))) ||
            card.answers.some(
              (answer) =>
                refused.has(answer.question) &&
                answer.answer === card.letter!.text,
            ));
        const review = ApplicationReviewCardSchema.parse({
          ...card,
          answers,
          ...(refusedLetter ? { letter: null } : {}),
        });
        sql(
          "UPDATE application_details SET review_json=? WHERE application_id=? AND attempt=?",
        ).run(JSON.stringify(review), id, attempt);
        changed([current.jobId]);
        return true;
      });
    },

    /** Queues another preparation without asking the person. */
    continuePreparation(id: number, attempt: number, error?: string): boolean {
      return store.transaction(() => {
        const row =
          sql(`UPDATE applications SET state = 'queued', queued_at = ?, updated_at = ?, error = COALESCE(?, error)
          WHERE id = ? AND attempt = ? AND state = 'running' RETURNING job_id`).get(
            Date.now(),
            Date.now(),
            error ?? null,
            id,
            attempt,
          ) as { job_id: number } | undefined;
        if (row) changed([row.job_id]);
        return !!row;
      });
    },

    hasFailedQuestionReview(id: number, attempt: number): boolean {
      return !!sql(`SELECT 1 FROM applications
        WHERE id = ? AND attempt = ? AND ${FAILED_QUESTION_REVIEW}`).get(id, attempt);
    },

    /** Persist review permission so a retry cannot send the refilled form. */
    reprepareForReview(
      id: number,
      attempt: number,
      reason = "Restoring the form for your review.",
    ): boolean {
      return store.transaction(() => {
        const row = sql(`UPDATE applications SET state='queued',
          review_refill=1, mode='confirm_before_submit',
          queued_at=?, updated_at=?, error=?
          WHERE id=? AND attempt=? AND (state='ready' OR (${FAILED_QUESTION_REVIEW}) OR (state='needs_you' AND EXISTS (
            SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
            WHERE n.application_id=applications.id AND n.attempt=applications.attempt
              AND t.resolved_at IS NULL
          ))) AND submitted_at IS NULL RETURNING job_id`).get(
          Date.now(),
          Date.now(),
          reason,
          id,
          attempt,
        ) as { job_id: number } | undefined;
        if (row) changed([row.job_id]);
        return !!row;
      });
    },

    /** True while this application's run is a refill Open asked for. */
    isReviewRefill(id: number): boolean {
      return !!sql(
        "SELECT 1 FROM applications WHERE id = ? AND review_refill = 1",
      ).get(id);
    },

    /**
     * The person pressed Send on a Ready form (or the sidebar sent one, with
     * its call ID). This starts the next attempt now, as claimNext would,
     * and marks it as the person's send: that run is told to send the form
     * they reviewed, on its retained page. A sidebar call ID that already
     * started one never starts another.
     */
    claimPersonSend(
      id: number,
      attempt: number,
      callId: string | null,
    ): ApplicationRow | null {
      return store.transaction(() => {
        ensureFactsSnapshot(store);
        const row =
          sql(`UPDATE applications SET state='running', attempt=attempt+1,
          person_send=1, review_refill=0, send_request=COALESCE(?, send_request),
          error=NULL, updated_at=?, facts_revision=(SELECT revision FROM application_facts_revision WHERE id=1),
          answer_recheck_at=NULL, answer_recheck_revision=NULL
          WHERE id=? AND attempt=? AND submitted_at IS NULL
          AND (? IS NULL OR COALESCE(send_request,'')<>?)
          AND (state='ready' OR (state='uncertain' AND ? IS NOT NULL))
          RETURNING id, job_id`).get(
            callId,
            Date.now(),
            id,
            attempt,
            callId,
            callId,
            callId,
          ) as { id: number; job_id: number } | undefined;
        if (!row) return null;
        const application = getApplication(row.id)!;
        sql(`UPDATE application_needs_you SET attempt=? WHERE application_id=? AND attempt=?
          AND task_id IN (SELECT id FROM needs_you WHERE kind<>'question' AND resolved_at IS NULL)`).run(
          application.attempt,
          row.id,
          application.attempt - 1,
        );
        changed([row.job_id]);
        return application;
      });
    },

    /** True while this application's run is the one the person's Send started. */
    isPersonSend(id: number): boolean {
      return !!sql(
        "SELECT 1 FROM applications WHERE id = ? AND person_send = 1",
      ).get(id);
    },

    /** True when queued by an unattended wave (Daily run) that must not steal focus on Needs you. */
    isQuietNeedsYou(id: number): boolean {
      return !!sql(
        "SELECT 1 FROM applications WHERE id = ? AND quiet_needs_you = 1",
      ).get(id);
    },

    /** True when queued directly from an untouched Daily run shortlist. */
    isDailyRunOwned(id: number): boolean {
      return !!sql(
        "SELECT 1 FROM applications WHERE id = ? AND daily_run_owned = 1",
      ).get(id);
    },

    /** True when the person explicitly confirmed applying to this specific job despite a hard eligibility conflict. */
    isEligibilityConflictConfirmed(id: number): boolean {
      return !!sql(
        "SELECT 1 FROM applications WHERE id = ? AND eligibility_conflict_confirmed = 1",
      ).get(id);
    },

    /** Records a one-time confirmation for this specific application only. */
    confirmEligibilityConflict(id: number): void {
      store.transaction(() => {
        sql(
          "UPDATE applications SET eligibility_conflict_confirmed = 1 WHERE id = ?",
        ).run(id);
      });
    },

    /** Only an explicit Try again / Apply again queues another preparation. */
    retryPreparation(
      id: number,
      attempt: number,
      options?: { automatic?: boolean; mode?: ApplicationApplyMode },
    ): boolean {
      const nextMode =
        options?.automatic !== true && options?.mode !== undefined
          ? ApplicationApplyModeSchema.parse(options.mode)
          : null;
      return store.transaction(() => {
        const now = Date.now();
        const automatic = options?.automatic === true;
        const row = sql(`UPDATE applications SET
          prior_verdict_json = CASE
            WHEN site_quota_paused = 1 AND attempt = 0
              THEN prior_verdict_json
            WHEN posting_closed = 1
              OR disposition IS NOT NULL
              OR COALESCE(trim(error), '') <> ''
            THEN json_object(
              'state', CASE
                WHEN posting_closed = 1 THEN 'closed'
                WHEN disposition = 'skipped' THEN 'skipped'
                ELSE state
              END,
              'postingClosed', posting_closed = 1,
              'disposition', disposition,
              'error', error
            )
            ELSE prior_verdict_json
          END,
          mode = COALESCE(?, mode),
          state='queued', review_refill=0,
          queued_in_bulk=CASE WHEN ? = 1 THEN queued_in_bulk ELSE 0 END,
          quiet_needs_you=CASE WHEN ? = 1 THEN quiet_needs_you ELSE 0 END,
          daily_run_owned=CASE WHEN ? = 1 THEN daily_run_owned ELSE 0 END,
          site_quota_paused=0,
          queued_at=?, updated_at=?, error=NULL, disposition=NULL, posting_closed=0,
          answer_recheck_at=NULL, answer_recheck_revision=NULL
          WHERE id=? AND attempt=? AND state IN ('ready','needs_you','stopped','failed')
          AND submitted_at IS NULL
          AND COALESCE(json_extract(submission_outcome_json,'$.outcome'),'not_submitted')='not_submitted'
          RETURNING job_id`).get(
          nextMode,
          automatic ? 1 : 0,
          automatic ? 1 : 0,
          automatic ? 1 : 0,
          now,
          now,
          id,
          attempt,
        ) as { job_id: number } | undefined;
        if (row) {
          if (!automatic) {
            if (nextMode !== null) {
              sql(
                "DELETE FROM application_instructions WHERE application_id = ?",
              ).run(id);
            }
            const job = sql(
              "SELECT company, url, apply_url FROM jobs WHERE id = ?",
            ).get(row.job_id) as
              | { company: string; url: string; apply_url: string | null }
              | undefined;
            const targetOrigin = job
              ? (normalizeHttpOrigin(job.apply_url) ??
                normalizeHttpOrigin(job.url))
              : null;
            const visitedOrigins = (
              sql(
                "SELECT origin FROM application_origins WHERE application_id = ?",
              ).all(id) as Array<{ origin: string }>
            )
              .map((entry) => normalizeHttpOrigin(entry.origin))
              .filter((entry): entry is string => entry !== null);
            const clearOrigins = new Set<string>([
              ...(targetOrigin ? [targetOrigin] : []),
              ...visitedOrigins,
            ]);
            const employerKey = job?.company
              ? normalizeEmployerKey(job.company)
              : "";
            for (const clearOrigin of clearOrigins) {
              if (employerKey) {
                sql(
                  `DELETE FROM site_quota_cooldowns
                   WHERE origin = ? AND (scope = 'platform' OR employer_key = ?)`,
                ).run(clearOrigin, employerKey);
              } else {
                sql(
                  `DELETE FROM site_quota_cooldowns
                   WHERE origin = ? AND scope = 'platform'`,
                ).run(clearOrigin);
              }
            }
          }
          sql(
            `UPDATE tracker SET status = 'applying', status_at = ?, archived_at = NULL
             WHERE job_id = ? AND status IN ('withdrawn', 'not_sent') AND applied_at IS NULL`,
          ).run(now, row.job_id);
          changed([row.job_id]);
        }
        return !!row;
      });
    },

    /**
     * A consumed send that is not settled yet stays on its live row: one
     * waiting on its email step, or one the model followed with a step it
     * handed to the person on the open page. Never failed.
     */
    recordUnsettledSend(
      id: number,
      attempt: number,
      receipt: SubmissionOutcomeRecord,
    ): boolean {
      receipt = SubmissionOutcomeRecordSchema.parse(receipt);
      return store.transaction(() => {
        const current = getApplication(id);
        if (
          !current ||
          current.attempt !== attempt ||
          current.state !== "running"
        )
          return false;
        if (
          receipt.applicationRecordId !== `application_${id}` ||
          receipt.jobId !== String(current.jobId)
        )
          throw new Error("The send receipt belongs to another application.");
        sql(
          `UPDATE applications SET submission_outcome_id=?, submission_outcome_json=?, error=?, updated_at=? WHERE id=? AND attempt=?`,
        ).run(
          receipt.id,
          JSON.stringify(receipt),
          receipt.browserAction?.reason === "awaiting_email_verification"
            ? "Waiting for the emailed verification step on the open form."
            : current.error,
          Date.now(),
          id,
          attempt,
        );
        changed([current.jobId]);
        return true;
      });
    },

    /** Checking a past press must never transition a stopped job through submitting. */
    recordStoppedCheck(
      id: number,
      attempt: number,
      receipt: SubmissionOutcomeRecord,
    ): boolean {
      const row = sql(
        "SELECT job_id FROM applications WHERE id=? AND attempt=? AND state='stopped'",
      ).get(id, attempt);
      if (!row) return false;
      receipt = SubmissionOutcomeRecordSchema.parse(receipt);
      if (
        !isOwnApplicationAttemptLineage(
          { id, jobId: Number(row.job_id), attempt },
          receipt,
        )
      )
        throw new Error("The receipt belongs to another application attempt.");
      if (receipt.outcome === "submitted")
        return this.followSendLedger(id, attempt, receipt);
      // The ledger already holds revisions of sibling keys. Update only the
      // matching row-only receipt and retain a separate settled pointer.
      sql(`UPDATE applications SET submission_outcome_id=?, submission_outcome_json=?
        WHERE id=? AND json_extract(submission_outcome_json,'$.idempotencyKey')=?`).run(
        receipt.id,
        JSON.stringify(receipt),
        id,
        receipt.idempotencyKey,
      );
      deliveryChanged(Number(row.job_id));
      return true;
    },

    /** The state is written before the existing guarded send can be armed. */
    beginSubmission(
      id: number,
      attempt: number,
      options?: { newSendDecision?: boolean; settleUnsettled?: boolean },
    ): boolean {
      return store.transaction(() => {
        const settleUnsettled = options?.settleUnsettled ? 1 : 0;
        const row = sql(`UPDATE applications SET state = 'submitting',
            disposition = CASE WHEN ? = 1 THEN NULL ELSE disposition END,
            updated_at = ?
          WHERE id = ? AND attempt = ? AND (
            state IN ('running', 'ready')
            OR (state = 'uncertain' AND ? = 1)
            OR (state IN ('uncertain', 'needs_you', 'blocked', 'stopped', 'failed') AND submitted_at IS NULL AND ? = 1)
          ) RETURNING job_id`).get(
          settleUnsettled,
          Date.now(),
          id,
          attempt,
          options?.newSendDecision ? 1 : 0,
          settleUnsettled,
        ) as { job_id: number } | undefined;
        if (row) changed([row.job_id]);
        return !!row;
      });
    },

    /** A failed check before any send retains the work and offers explicit retry. */
    failBeforeSubmission(id: number, attempt: number, reason: string): boolean {
      const normalizedReason =
        reason.trim() || FAILED_APPLICATION_FALLBACK_ERROR;
      return store.transaction(() => {
        const row =
          sql(`UPDATE applications SET state = 'failed', error = ?, updated_at = ?
          WHERE id = ? AND attempt = ? AND state IN ('running', 'ready')
          AND submitted_at IS NULL
          AND CASE
            WHEN submission_outcome_json IS NULL THEN 1
            WHEN NOT json_valid(submission_outcome_json) THEN 0
            ELSE COALESCE(json_extract(submission_outcome_json, '$.outcome'), 'outcome_uncertain') = 'not_submitted'
          END = 1
          RETURNING job_id`).get(
            normalizedReason,
            Date.now(),
            id,
            attempt,
          ) as { job_id: number } | undefined;
        if (row) {
          invalidateEmployerFits(store, getApplication(id)!.company, id);
          changed([row.job_id]);
        }
        return !!row;
      });
    },

    /** A refusal before a send was issued can return the filled form for review. */
    submissionRefused(id: number, attempt: number, reason: string): void {
      store.transaction(() => {
        const row =
          sql(`UPDATE applications SET state = 'ready', error = ?, updated_at = ?
          WHERE id = ? AND attempt = ? AND state IN ('ready', 'submitting') RETURNING job_id`).get(
            reason,
            Date.now(),
            id,
            attempt,
          ) as { job_id: number } | undefined;
        if (row) changed([row.job_id]);
      });
    },

    submissionUnknown(id: number, attempt: number): void {
      store.transaction(() => {
        const row =
          sql(`UPDATE applications SET state = 'uncertain', error = ?, updated_at = ?
          WHERE id = ? AND attempt = ? AND state = 'submitting' RETURNING job_id`).get(
            "The app closed while this application was being sent. Check the site before taking another submission action.",
            Date.now(),
            id,
            attempt,
          ) as { job_id: number } | undefined;
        if (row) deliveryChanged(row.job_id);
      });
    },

    /** Only a validated employer receipt can move a job out of Approved. */
    recordSubmission(
      id: number,
      attempt: number,
      receipt: SubmissionOutcomeRecord,
      fallbackError?: string | null,
      options?: { stopOnNotSubmitted?: boolean },
    ): boolean {
      receipt = SubmissionOutcomeRecordSchema.parse(receipt);
      return store.transaction(() => {
        const current = getApplication(id);
        const rawRow = sql("SELECT state FROM applications WHERE id = ?").get(
          id,
        ) as { state: string } | undefined;
        const rawState = rawRow?.state ?? current?.state ?? "";
        if (
          !current ||
          current.attempt !== attempt ||
          !["ready", "needs_you", "submitting"].includes(rawState)
        )
          return false;
        if (
          receipt.jobId !== String(current.jobId) ||
          receipt.applicationRecordId !== `application_${id}` ||
          receipt.runId !== `application_run_${id}`
        )
          throw new Error(
            "The submission receipt belongs to another application attempt.",
          );
        const stopOnNotSubmitted =
          options?.stopOnNotSubmitted === true &&
          receipt.outcome === "not_submitted";
        const state =
          receipt.outcome === "submitted"
            ? "submitted"
            : receipt.outcome === "outcome_uncertain"
              ? "uncertain"
              : stopOnNotSubmitted
                ? "stopped"
                : receipt.browserAction?.reason === "model_observed_outcome" ||
                    receipt.browserAction?.reason ===
                      "model_reported_send_without_prior_intent"
                  ? "failed"
                  : "ready";
        const error =
          state === "stopped"
            ? (fallbackError?.trim() ||
                receipt.evidence.map((entry) => entry.summary.trim()).find(Boolean) ||
                receipt.browserAction?.detail?.trim() ||
                null)
            : state === "failed"
              ? (receipt.evidence
                  .map((entry) => entry.summary.trim())
                  .find(Boolean) ??
                (fallbackError?.trim() || null) ??
                (receipt.browserAction?.detail?.trim() || null) ??
                FAILED_APPLICATION_FALLBACK_ERROR)
              : null;
        const submittedAtMs =
          receipt.outcome === "submitted"
            ? Date.parse(receipt.verifiedAt!)
            : null;
        const clearDisposition =
          state === "submitted" ||
          state === "uncertain" ||
          state === "failed" ||
          state === "stopped";
        // Preserve posting_closed when settling a closed posting to not_submitted
        // so closed postings never re-offer Apply.
        const clearPostingClosed =
          state === "submitted" || state === "uncertain";
        sql(`UPDATE applications SET state = ?, disposition = CASE WHEN ? = 1 THEN NULL ELSE disposition END,
          posting_closed = CASE WHEN ? = 1 THEN 0 ELSE posting_closed END, submitted_at = ?, updated_at = ?,
          submission_outcome_id = ?, submission_outcome_json = ?, error = ? WHERE id = ?`).run(
          state,
          clearDisposition ? 1 : 0,
          clearPostingClosed ? 1 : 0,
          submittedAtMs,
          Date.now(),
          receipt.id,
          JSON.stringify(receipt),
          error,
          id,
        );
        if (state === "submitted") {
          finalizeConfirmedSubmission(
            current.jobId,
            id,
            attempt,
            receipt,
            submittedAtMs ?? Date.now(),
          );
        }
        if (
          state === "submitted" ||
          state === "uncertain" ||
          state === "failed"
        ) {
          invalidateEmployerFits(store, current.company, id);
        }
        deliveryChanged(current.jobId);
        return true;
      });
    },

    /**
     * The send ledger recorded a send for this application (from this attempt
     * or an earlier attempt) as submitted or uncertain, but the run stopped
     * before its row said so (a crash/restart mid-send, a result it could not
     * save, or an error after the send). The row follows the ledger: Applied
     * or Uncertain, never re-queued or Failed with Apply again on offer.
     */
    followSendLedger(
      id: number,
      attempt: number,
      receipt: SubmissionOutcomeRecord,
    ): boolean {
      receipt = SubmissionOutcomeRecordSchema.parse(receipt);
      if (!["submitted", "outcome_uncertain"].includes(receipt.outcome))
        return false;
      return store.transaction(() => {
        const current = getApplication(id);
        if (
          !current ||
          current.attempt !== attempt ||
          current.submittedAt !== null ||
          ["submitted", "uncertain"].includes(current.state)
        )
          return false;
        if (!isOwnApplicationAttemptLineage(current, receipt))
          throw new Error(
            "The submission receipt belongs to another application attempt.",
          );
        const submitted = receipt.outcome === "submitted";
        const submittedAtMs = submitted
          ? Date.parse(receipt.verifiedAt ?? receipt.attemptedAt)
          : null;
        sql(`UPDATE applications SET state = ?, disposition = NULL, posting_closed = 0,
          submitted_at = ?, updated_at = ?,
          submission_outcome_id = ?, submission_outcome_json = ?, error = NULL WHERE id = ?`).run(
          submitted ? "submitted" : "uncertain",
          submittedAtMs,
          Date.now(),
          receipt.id,
          JSON.stringify(receipt),
          id,
        );
        if (submitted) {
          finalizeConfirmedSubmission(
            current.jobId,
            id,
            attempt,
            receipt,
            submittedAtMs ?? Date.now(),
          );
        }
        invalidateEmployerFits(store, current.company, id);
        deliveryChanged(current.jobId);
        return true;
      });
    },

    /**
     * Whether this outcome is the person's word on this row's uncertain
     * send: same job, application, run and attempt. Checked before anything
     * else records the resolution, so a mismatch changes nothing.
     */
    canResolveUncertainSend(
      id: number,
      outcome: Pick<
        SubmissionOutcomeRecord,
        "jobId" | "applicationRecordId" | "runId" | "resultId"
      >,
    ): boolean {
      const current = getApplication(id);
      const receipt = this.getSubmissionReceipt(id);
      return (
        !!current &&
        settlesUncertainSend(current, receipt) &&
        isOwnSendLineage(
          current,
          outcome,
          receipt?.outcome === "outcome_uncertain"
            ? receipt.resultId
            : undefined,
        )
      );
    },

    /**
     * Fresh employer proof or the person's checked outcome settles this
     * attempt. The original guarded-send history and consumed key remain
     * intact; this projection never grants another send.
     */
    resolveUncertainSend(
      id: number,
      outcome: SubmissionOutcomeRecord,
    ): boolean {
      outcome = SubmissionOutcomeRecordSchema.parse(outcome);
      const current = getApplication(id);
      if (!current) return false;
      // Resolving a ledger key changes the preferred receipt before this
      // callback. Do not mistake the next sibling for the one just checked.
      const review = this.getSendReview(id);
      const recorded =
        review &&
        [review.receipt, ...review.others].find((r) => r?.id === outcome.id);
      if (recorded && this.recordStoppedCheck(id, current.attempt, recorded))
        return true;
      if (!settlesUncertainSend(current, this.getSubmissionReceipt(id)))
        return false;
      if (!this.canResolveUncertainSend(id, outcome))
        throw new Error("The outcome belongs to another application attempt.");
      return this.reportSendByPerson(id, outcome);
    },

    /** Record the person's report in any unsent state, without executing a send. */
    reportSendByPerson(id: number, outcome: SubmissionOutcomeRecord): boolean {
      outcome = SubmissionOutcomeRecordSchema.parse(outcome);
      return store.transaction(() => {
        const current = getApplication(id);
        if (!current) return false;
        const sent = outcome.outcome === "submitted";
        const submittedAtMs =
          sent && outcome.verifiedAt ? Date.parse(outcome.verifiedAt) : null;
        if (current.state === "submitted" || current.submittedAt !== null) {
          // `resolveSubmissionOutcome` in send-guards can project an uncertain
          // row directly to `submitted` before `reportSendByPerson` runs.
          // Confirm the projection matches this exact outcome and return true
          // so callers still abort controllers and close the retained page.
          const currentOutcomeId = (
            sql(
              "SELECT submission_outcome_id FROM applications WHERE id = ?",
            ).get(id) as { submission_outcome_id: string | null } | undefined
          )?.submission_outcome_id;
          if (sent && currentOutcomeId === outcome.id) {
            finalizeConfirmedSubmission(
              current.jobId,
              id,
              current.attempt,
              outcome,
              submittedAtMs ?? Date.now(),
            );
            leaveArchive(current.jobId);
            invalidateEmployerFits(store, current.company, id);
            deliveryChanged(current.jobId);
            return true;
          }
          return false;
        }
        if (
          !isOwnApplicationAttemptLineage(current, outcome) &&
          !this.canResolveUncertainSend(id, outcome)
        )
          throw new Error(
            "The outcome belongs to another application attempt.",
          );
        // Their own send on a row Apply had left unsent: keep what this
        // report replaces, so they can take it back.
        const keepForUndo = sent
          ? beginOwnSendReport(store, id, outcome)
          : null;
        // Preserve posting_closed when settling to not_submitted so closed jobs
        // never reopen to stopped/Apply.
        sql(`UPDATE applications SET state = ?, disposition = NULL,
          posting_closed = CASE WHEN ? = 1 THEN 0 ELSE posting_closed END,
          submitted_at = ?, updated_at = ?,
          submission_outcome_id = ?, submission_outcome_json = ?, error = ? WHERE id = ?`).run(
          sent ? "submitted" : "stopped",
          sent ? 1 : 0,
          submittedAtMs,
          Date.now(),
          outcome.id,
          JSON.stringify(outcome),
          sent ? null : APPLICATION_NOT_SENT_BY_PERSON,
          id,
        );
        if (sent) {
          finalizeConfirmedSubmission(
            current.jobId,
            id,
            current.attempt,
            outcome,
            submittedAtMs ?? Date.now(),
          );
          leaveArchive(current.jobId);
        }
        keepForUndo?.();
        invalidateEmployerFits(store, current.company, id);
        deliveryChanged(current.jobId);
        return true;
      });
    },

    /** Whether the person can still take back their own "sent" report. */
    ownSendReport(id: number): OwnSendReport {
      return readOwnSendReport(store, id);
    },

    /**
     * The person takes back their own "sent" report: the row goes back as it
     * was before it. Never a send, a retry or a change to the send ledger.
     */
    undoOwnSendReport(id: number): UndoOwnSendReportResult {
      return undoOwnSendReport(store, id, needsYou);
    },

    /** A crash in preparation is retryable; an interrupted send requires proof. */
    recoverPreparation(): void {
      store.transaction(() => {
        const result = sql(
          "UPDATE applications SET state = 'queued', updated_at = ? WHERE state = 'running'",
        ).run(Date.now());
        if (result.changes) changed();
      });
    },

    /** Leave answered forms queued. Their next attempt can pick up a new approval. */
    unstartedAwaitingApproval(changedJobIds: readonly number[] | null): number[] {
      const filter = changedJobIds === null
        ? ""
        : "AND a.job_id IN (SELECT value FROM json_each(?))";
      return sql(`SELECT a.id FROM applications a JOIN jobs j ON j.id=a.job_id
          WHERE a.state='queued' AND a.attempt=0 AND a.posting_closed=0
            AND a.disposition IS NULL AND a.submitted_at IS NULL
            ${filter} AND ${APPLICATION_AWAITS_APPROVAL}`)
        .all(...(changedJobIds === null ? [] : [JSON.stringify(changedJobIds)]))
        .map((row) => Number(row.id));
    },

    /** A prepared form is tied to its own attachment. Earlier attempts are history. */
    preparedForResumeReview(changedJobIds: readonly number[] | null) {
      const filter = changedJobIds === null
        ? ""
        : "AND a.job_id IN (SELECT value FROM json_each(?))";
      const attachment = "COALESCE(d.resume_artifact_json,h.resume_artifact_json)";
      return sql(`SELECT a.id, a.job_id AS jobId, a.attempt
        FROM applications a
        LEFT JOIN resumes r ON r.job_id=a.job_id
        LEFT JOIN application_details d ON d.application_id=a.id AND d.attempt=a.attempt
        LEFT JOIN application_resume_archive h ON h.application_id=a.id AND h.attempt=a.attempt
        WHERE a.state='ready' AND a.posting_closed=0 AND a.disposition IS NULL AND a.submitted_at IS NULL
          ${filter}
          AND (r.level='aggressive' OR (r.job_id IS NULL AND ${DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE})
            OR CASE WHEN json_valid(${attachment}) THEN json_extract(${attachment},'$.level')='aggressive' END)`)
        .all(...(changedJobIds === null ? [] : [JSON.stringify(changedJobIds)])) as {
          id: number; jobId: number; attempt: number;
        }[];
    },

    listWorkInState(
      state: ApplicationRow["state"],
      limit: number | null = null,
    ): ApplicationRow[] {
      const where =
        state === "closed"
          ? "a.posting_closed = 1"
          : "a.state = ? AND a.posting_closed <> 1";
      const params: SQLInputValue[] = state === "closed" ? [] : [state];
      if (limit === null || limit < 0) {
        return toRows(
          sql(`SELECT ${COLUMNS} FROM applications a JOIN jobs j ON j.id = a.job_id
          WHERE ${where} ORDER BY a.updated_at, a.id`).all(...params) as Row[],
        );
      }
      return toRows(
        sql(`SELECT ${COLUMNS} FROM applications a JOIN jobs j ON j.id = a.job_id
        WHERE ${where} ORDER BY a.updated_at, a.id LIMIT ?`).all(
          ...params,
          limit,
        ) as Row[],
      );
    },

    hasActiveExecution(): boolean {
      const cache = loadClaimableWorkCache(store);
      if (cache.hasActiveExecution === undefined) {
        const row = sql(`SELECT (
          EXISTS(SELECT 1 FROM applications a JOIN jobs j ON j.id = a.job_id
            WHERE a.state = 'running' AND a.posting_closed <> 1)
          OR EXISTS(SELECT 1 FROM applications a JOIN jobs j ON j.id = a.job_id
            WHERE a.state = 'submitting' AND a.posting_closed <> 1)
        ) AS active`).get() as { active: number } | undefined;
        cache.hasActiveExecution = Boolean(row?.active);
      }
      return cache.hasActiveExecution;
    },

    /** How many applications sit in each state; for diagnostics. */
    stateCounts(): Partial<Record<ApplicationRow["state"], number>> {
      return Object.fromEntries(
        (
          sql(
            "SELECT CASE WHEN posting_closed=1 THEN 'closed' ELSE state END AS state, COUNT(*) AS n FROM applications GROUP BY CASE WHEN posting_closed=1 THEN 'closed' ELSE state END",
          ).all() as { state: ApplicationRow["state"]; n: number }[]
        ).map((row) => [row.state, row.n]),
      );
    },

    listApplications(input: ApplicationListQuery = {}): ApplicationListPage {
      const query = ApplicationListQuerySchema.parse(input);
      const clauses: string[] = [];
      const params: SQLInputValue[] = [];
      // The two lists Needs you shows beside its cards are lanes: the filled
      // forms to send, and the sends only the person can settle.
      const lane =
        query.state === "ready"
          ? "ready"
          : query.state === "uncertain"
            ? "unconfirmed"
            : null;
      if (lane) {
        clauses.push(applicationIsLiveInLane(lane));
      } else if (query.state !== null) {
        clauses.push(
          "CASE WHEN a.posting_closed=1 THEN 'closed' ELSE COALESCE(a.disposition,a.state) END = ?",
        );
        params.push(query.state);
      }
      if (query.cursor !== null) {
        let cursor: unknown;
        try {
          cursor = JSON.parse(
            Buffer.from(query.cursor, "base64url").toString(),
          );
        } catch {
          throw new Error("Invalid applications page position.");
        }
        if (
          !Array.isArray(cursor) ||
          cursor.length !== 3 ||
          !Number.isSafeInteger(cursor[0]) ||
          !Number.isSafeInteger(cursor[1]) ||
          cursor[1] <= 0 ||
          cursor[2] !== query.state
        )
          throw new Error("Invalid applications page position.");
        clauses.push("(a.updated_at, a.id) < (?, ?)");
        params.push(cursor[0] as number, cursor[1] as number);
      }
      const records = sql(
        fixedPlan(`SELECT ${COLUMNS}
         FROM applications a JOIN jobs j ON j.id = a.job_id
         ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
         ORDER BY a.updated_at DESC, a.id DESC LIMIT ?`),
      ).all(...params, query.limit + 1) as Row[];
      const page = records.slice(0, query.limit);
      const last = page.at(-1);
      const reviews = lane === "unconfirmed" ? applicationSendReviews(sql) : null;
      return {
        rows: toRows(page).map((row) => {
          const review = reviews?.get(row.id);
          if (review?.uncertainCount) {
            const finding = review.receipt?.evidence.find((entry) => entry.receiptCheck);
            return {
              ...row, uncertainSendCount: review.uncertainCount,
              ...(finding?.receiptCheck ? {
                receiptCheck: finding.receiptCheck,
                receiptCheckNote: finding.summary,
              } : {}),
            };
          }
          return row;
        }),
        nextCursor:
          records.length > query.limit && last
            ? Buffer.from(
                JSON.stringify([last.updated_at, last.id, query.state]),
              ).toString("base64url")
            : null,
      };
    },

    hasClaimableWork(
      rejectedIds: ReadonlySet<number>,
      factsRecheck: FactsRecheck,
      deferredIds?: ReadonlySet<number>,
    ): boolean {
      const cache = loadClaimableWorkCache(store);
      const skipIds = sortedUniqueNumericIds(
        factsRecheck.activeIds,
        deferredIds,
      );
      const rejectedList =
        rejectedIds.size === 0 ? [] : sortedUniqueNumericIds(rejectedIds);
      const filterKey =
        skipIds.length === 0 && rejectedList.length === 0
          ? "|"
          : `${skipIds.join(",")}|${rejectedList.join(",")}`;
      let status = cache.claimableByFilter.get(filterKey);
      if (!status) {
        const skipJson = skipIds.length ? JSON.stringify(skipIds) : "[]";
        const rejectedJson = rejectedList.length
          ? JSON.stringify(rejectedList)
          : "[]";
        const alwaysClaimable =
          Boolean(
            sql(`SELECT 1 FROM applications a JOIN jobs j ON j.id=a.job_id
              WHERE a.state = 'queued'
                AND ${HAS_APPLY_READY_RESUME}
                AND a.id NOT IN (SELECT value FROM json_each(?))
                AND (a.error IS NOT ? OR a.id NOT IN (SELECT value FROM json_each(?)))
              LIMIT 1`).get(
              skipJson,
              NESTOR_REQUEST_REJECTED_MESSAGE,
              rejectedJson,
            ),
          ) ||
          Boolean(
            sql(`SELECT 1 FROM application_details d
              CROSS JOIN applications a ON a.id = d.application_id
              JOIN jobs j ON j.id = a.job_id
              WHERE d.access_recheck = 2
                AND a.state = 'needs_you'
                AND ${HAS_APPLY_READY_RESUME}
                AND a.id NOT IN (SELECT value FROM json_each(?))
                AND (a.error IS NOT ? OR a.id NOT IN (SELECT value FROM json_each(?)))
              LIMIT 1`).get(
              skipJson,
              NESTOR_REQUEST_REJECTED_MESSAGE,
              rejectedJson,
            ),
          );
        let minAnswerRecheckAt: number | null = null;
        if (!alwaysClaimable) {
          const row = sql(`SELECT MIN(a.answer_recheck_at) AS min_at
            FROM applications a JOIN jobs j ON j.id = a.job_id
            WHERE a.state = 'needs_you'
              AND a.posting_closed = 0 AND a.disposition IS NULL AND a.submitted_at IS NULL
              AND a.answer_recheck_at IS NOT NULL
              AND NOT ${HAS_OPEN_ELIGIBILITY_CONFLICT_CONFIRM}
              AND NOT ${HAS_OPEN_ACCESS_HANDOFF}
              AND EXISTS (SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id = n.task_id
                WHERE n.application_id = a.id AND n.attempt = a.attempt
                  AND t.kind = 'question' AND t.input <> 'file'
                  AND t.resolved_at IS NULL AND ${NOT_ELIGIBILITY_CONFLICT_CONFIRM})
              AND NOT ${HAS_PENDING_PERSONAL_WORK}
              AND ${HAS_APPLY_READY_RESUME}
              AND a.id NOT IN (SELECT value FROM json_each(?))
              AND (a.error IS NOT ? OR a.id NOT IN (SELECT value FROM json_each(?)))`).get(
            skipJson,
            NESTOR_REQUEST_REJECTED_MESSAGE,
            rejectedJson,
          ) as { min_at: number | null } | undefined;
          minAnswerRecheckAt =
            typeof row?.min_at === "number" ? row.min_at : null;
        }
        status = { alwaysClaimable, minAnswerRecheckAt };
        if (cache.claimableByFilter.size >= 32) {
          cache.claimableByFilter.clear();
        }
        cache.claimableByFilter.set(filterKey, status);
      }
      return (
        status.alwaysClaimable ||
        (status.minAnswerRecheckAt !== null &&
          status.minAnswerRecheckAt <= factsRecheck.settledBy)
      );
    },

    /** In claim order, with exactly the same eligibility and exclusions as claimNext. */
    *claimableWork(
      rejectedIds: ReadonlySet<number>,
      factsRecheck: FactsRecheck,
      deferredIds?: ReadonlySet<number>,
    ): Iterable<ClaimableApplication> {
      yield* sql(`SELECT a.id, a.attempt, a.mode, a.state, a.queued_at AS queuedAt,
          a.queued_in_bulk AS queuedInBulk, a.person_send AS personSend,
          j.company, j.title, j.url, j.apply_url AS applyUrl
        FROM applications a JOIN jobs j ON j.id=a.job_id
        WHERE ${CLAIMABLE_APPLICATION} ORDER BY a.queued_at, a.id`).iterate(
        ...claimParameters(rejectedIds, factsRecheck, deferredIds),
      ) as Iterable<ClaimableApplication>;
    },

    /** Claims one queued row or a parked form due to be read again. */
    claimNext(
      excludedIds: ReadonlySet<number> = new Set(),
      factsRecheck?: FactsRecheck,
      deferredIds?: ReadonlySet<number>,
    ): ApplicationRow | null {
      return store.transaction(() => {
        // The facts this attempt reads, for telling it later what changed.
        ensureFactsSnapshot(store);
        const row = sql(
          `UPDATE applications SET state = 'running', attempt = attempt + 1, updated_at = ?,
           facts_revision = (SELECT revision FROM application_facts_revision WHERE id=1),
           answer_recheck_at = NULL, answer_recheck_revision = NULL,
           error = CASE WHEN error = ? THEN NULL ELSE error END
           WHERE id = (
             SELECT a.id FROM applications a JOIN jobs j ON j.id = a.job_id
             WHERE ${CLAIMABLE_APPLICATION}
             ORDER BY a.queued_at, a.id LIMIT 1
           ) RETURNING id, job_id`,
        ).get(
          Date.now(),
          NESTOR_REQUEST_REJECTED_MESSAGE,
          ...claimParameters(excludedIds, factsRecheck, deferredIds),
        ) as { id: number; job_id: number } | undefined;
        if (!row) return null;
        const application = getApplication(row.id)!;
        sql(`UPDATE application_needs_you SET attempt=? WHERE application_id=? AND attempt=?
          AND task_id IN (SELECT id FROM needs_you WHERE kind<>'question' AND resolved_at IS NULL)`).run(
          application.attempt,
          row.id,
          application.attempt - 1,
        );
        changed([row.job_id]);
        return application;
      });
    },

    /**
     * True while a file this application needs is still open in Needs you,
     * from this attempt or an earlier one: a refused upload stays the
     * person's until they settle it, whatever a later run observed.
     */
    waitsOnFile(id: number): boolean {
      return !!sql(`SELECT 1 FROM applications WHERE id = ? AND EXISTS (
            SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id = n.task_id
            WHERE n.application_id = applications.id AND t.kind = 'question'
              AND t.input = 'file' AND t.resolved_at IS NULL)`).get(id);
    },

    /** Preparation only. This API cannot mark an application sent or arm a send. */
    finishPreparation(input: ApplicationPreparationUpdate): boolean {
      input = ApplicationPreparationUpdateSchema.parse(input);
      const nextState = input.state === "closed" ? "stopped" : input.state;
      const nextError =
        nextState === "failed"
          ? input.error?.trim() || FAILED_APPLICATION_FALLBACK_ERROR
          : (input.error ?? null);
      return store.transaction(() => {
        // An open file item keeps the form in Needs you, never Ready.
        const row = sql(
          `UPDATE applications SET state = CASE WHEN ? = 'ready' AND EXISTS (
            SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id = n.task_id
            WHERE n.application_id = applications.id AND t.kind = 'question'
              AND t.input = 'file' AND t.resolved_at IS NULL) THEN 'needs_you' ELSE ? END,
           error = ?, updated_at = ?, posting_closed = ?
           WHERE id = ? AND attempt = ? AND (state = 'running' OR (? IN ('failed', 'closed') AND state = 'needs_you')) RETURNING job_id, state`,
        ).get(
          nextState,
          nextState,
          nextError,
          Date.now(),
          input.state === "closed" ? 1 : 0,
          input.id,
          input.attempt,
          input.state,
        ) as { job_id: number; state: string } | undefined;
        // A Ready form waits on nothing: an earlier attempt's open questions
        // that this attempt never asked again (a press handed over on a page
        // the refill got past) close. The delete trigger resolves each task
        // once no application waits on it.
        if (row?.state === "ready") {
          const stale = sql(`DELETE FROM application_needs_you
            WHERE application_id = ? AND attempt < ? AND task_id IN (
              SELECT id FROM needs_you WHERE kind = 'question' AND resolved_at IS NULL)
            RETURNING task_id`).all(input.id, input.attempt) as {
            task_id: number;
          }[];
          for (const { task_id } of stale)
            sql(`DELETE FROM needs_you_drafts WHERE task_id = ? AND EXISTS (
              SELECT 1 FROM needs_you WHERE id = ? AND resolved_at IS NOT NULL)`).run(
              task_id,
              task_id,
            );
        }
        if (row && input.state === "closed") {
          const existingJob = sql("SELECT stage FROM jobs WHERE id = ?").get(
            row.job_id,
          ) as { stage: JobStage } | undefined;
          const retired = sql(
            `UPDATE jobs
             SET closed_from_stage = CASE
                   WHEN stage IN ('found', 'shortlisted', 'resume') THEN stage
                   ELSE 'found'
                 END,
                 stage = 'hidden',
                 hide_owner = 'closed_listing',
                 stage_at = ?,
                 stage_note = 'Closed: this vacancy is no longer accepting applications.'
             WHERE id = ?
               AND (stage IN ('found', 'shortlisted', 'resume')
                 OR (stage = 'hidden' AND hide_owner IN ('age_retention', 'ineligible_listing')))`,
          ).run(Date.now(), row.job_id);
          if (retired.changes && existingJob) {
            store.notify({
              cause: "stage",
              stages:
                existingJob.stage === "hidden"
                  ? ["hidden"]
                  : [existingJob.stage, "hidden"],
              ids: [row.job_id],
              searchId: null,
            });
          }
        }
        if (row) {
          if (
            input.state === "closed" ||
            input.state === "failed" ||
            (input.state === "stopped" && nextError?.trim()) ||
            (row.state === "needs_you" && nextError?.trim())
          )
            invalidateEmployerFits(
              store,
              getApplication(input.id)!.company,
              input.id,
            );
          changed([row.job_id]);
        }
        return !!row;
      });
    },

    skip(id: number, attempt: number, reason: string): boolean {
      return store.transaction(() => {
        const row = sql(
          "UPDATE applications SET state='stopped', disposition='skipped', error=?, updated_at=? WHERE id=? AND attempt=? AND state IN ('running','needs_you') RETURNING job_id",
        ).get(reason, Date.now(), id, attempt) as
          | { job_id: number }
          | undefined;
        if (row) {
          const detached = sql(
            "DELETE FROM application_needs_you WHERE application_id=? RETURNING task_id",
          ).all(id) as { task_id: number }[];
          for (const task of detached)
            sql(`UPDATE needs_you SET resolved_at=? WHERE id=? AND resolved_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM application_needs_you n JOIN applications a ON a.id=n.application_id WHERE n.task_id=needs_you.id AND n.attempt=a.attempt)
            AND NOT EXISTS (SELECT 1 FROM source_needs_you s WHERE s.task_id=needs_you.id)`).run(
              Date.now(),
              task.task_id,
            );
          sql(
            "UPDATE jobs SET location_fit_pending = 1 WHERE id = ?",
          ).run(row.job_id);
          invalidateEmployerFits(store, getApplication(id)!.company, id);
          changed([row.job_id]);
        }
        return !!row;
      });
    },

    block(id: number, attempt: number, reason: string): boolean {
      return store.transaction(() => {
        const row = sql(
          "UPDATE applications SET state='needs_you',disposition='blocked',error=?,updated_at=? WHERE id=? AND attempt=? AND state IN ('running','needs_you') RETURNING job_id",
        ).get(reason, Date.now(), id, attempt) as
          | { job_id: number }
          | undefined;
        if (row) {
          if (reason.trim())
            invalidateEmployerFits(store, getApplication(id)!.company, id);
          changed([row.job_id]);
        }
        return !!row;
      });
    },

    stop(id: number, reason?: string): boolean {
      return store.transaction(() => {
        const row =
          reason === undefined
            ? (sql(
                `UPDATE applications
                 SET state = 'stopped', updated_at = ?, answer_recheck_at = NULL,
                     daily_run_owned = 0, site_quota_paused = 0
                 WHERE id = ? AND state IN ('queued', 'running', 'needs_you', 'ready')
                 RETURNING job_id, error`,
              ).get(Date.now(), id) as
                | { job_id: number; error: string | null }
                | undefined)
            : (sql(
                `UPDATE applications
                 SET state = 'stopped', error = ?, updated_at = ?, answer_recheck_at = NULL,
                     daily_run_owned = 0, site_quota_paused = 0
                 WHERE id = ? AND state IN ('queued', 'running', 'needs_you', 'ready')
                   AND submitted_at IS NULL
                   AND COALESCE(json_extract(submission_outcome_json, '$.outcome'), 'not_submitted') = 'not_submitted'
                 RETURNING job_id, error`,
              ).get(reason, Date.now(), id) as
                | { job_id: number; error: string | null }
                | undefined);
        if (row) {
          if (
            row.error?.trim() &&
            row.error.trim() !== AGGRESSIVE_APPROVAL_REQUIRED_ERROR
          )
            invalidateEmployerFits(store, getApplication(id)!.company, id);
          changed([row.job_id]);
        }
        return !!row;
      });
    },

    /**
     * Stop, recording who stopped it as the caller knows it. Also cancel
     * work waiting for AI access. The row's reason becomes the stop's cause, so
     * the next start never backfills it as unrecorded. The attempt's earlier
     * summary stays in its execution record.
     */
    stopByCause(id: number, cause: ApplicationStopCause): boolean {
      return store.transaction(() => {
        const prior = sql(
          `SELECT state, error FROM applications
           WHERE id = ? AND (state IN ('queued', 'running', 'needs_you', 'ready')
             OR (state = 'failed' AND submitted_at IS NULL AND
               COALESCE(json_extract(submission_outcome_json, '$.outcome'), 'not_submitted') = 'not_submitted'))`,
        ).get(id) as { state: string; error: string | null } | undefined;
        if (!prior || (prior.state === "failed" && !isAiProviderAccessMessage(prior.error)))
          return false;
        const row = sql(
          `UPDATE applications
           SET state = 'stopped', error = ?, updated_at = ?, answer_recheck_at = NULL,
               daily_run_owned = 0, site_quota_paused = 0
           WHERE id = ? AND state = ?
           RETURNING job_id`,
        ).get(APPLICATION_STOP_REASONS[cause], Date.now(), id, prior.state) as
          | { job_id: number }
          | undefined;
        if (!row) return false;
        // As with a bare stop: only a row that already carried an outcome
        // changes what fit assessments know about the employer.
        if (
          prior.error?.trim() &&
          prior.error.trim() !== AGGRESSIVE_APPROVAL_REQUIRED_ERROR
        )
          invalidateEmployerFits(store, getApplication(id)!.company, id);
        changed([row.job_id]);
        return true;
      });
    },

    /**
     * A send the ledger recorded as not sent, kept on the still-running row
     * before the model's own finish (a skip, a closed posting) settles it.
     * Nothing else about the row changes.
     */
    retainNotSubmittedSend(
      id: number,
      attempt: number,
      receipt: SubmissionOutcomeRecord,
    ): boolean {
      receipt = SubmissionOutcomeRecordSchema.parse(receipt);
      if (receipt.outcome !== "not_submitted") return false;
      return store.transaction(() => {
        const current = getApplication(id);
        if (
          !current ||
          current.attempt !== attempt ||
          current.state !== "running"
        )
          return false;
        if (!isOwnApplicationAttemptLineage(current, receipt))
          throw new Error(
            "The send receipt belongs to another application attempt.",
          );
        sql(
          "UPDATE applications SET submission_outcome_id = ?, submission_outcome_json = ?, updated_at = ? WHERE id = ? AND attempt = ?",
        ).run(receipt.id, JSON.stringify(receipt), Date.now(), id, attempt);
        changed([current.jobId]);
        return true;
      });
    },

    ...createPacingAndQuotaMethods(store, sql, changed),

    needsYou,
    /** The model's review of waiting forms after the person's facts change. */
    factsRecheck: {
      ensureSnapshot: () => store.transaction(() => ensureFactsSnapshot(store)),
      review: (settledBy: number) => factsRecheckReview(store, settledBy),
      record: (
        revision: number,
        considered: readonly number[],
        reopen: readonly number[],
      ) => recordFactsRecheck(store, revision, considered, reopen),
    },
  };
}

export type ApplicationStore = ReturnType<typeof createApplicationStore>;

/** The single reusable-answer bank, also used by Needs you. */
export function createSavedAnswersStore(store: JobStore) {
  const memory = createNeedsYouStore(store, () =>
    store.notify({
      cause: "application",
      stages: ["resume", "applied"],
      ids: null,
      searchId: null,
    }),
  );
  return {
    list: (input: SavedFormAnswersQuery = {}) => memory.listAnswers(input),
    get: (input: SavedFormAnswerKey) => memory.getAnswerByKey(input),
    upsert(input: UpsertSavedFormAnswerInput) {
      return memory.remember(UpsertSavedFormAnswerInputSchema.parse(input));
    },
  };
}
export type SavedAnswersStore = ReturnType<typeof createSavedAnswersStore>;

const MAX_FIT_EVIDENCE_CHARS = 300;
const RAW_MAILBOX_BLOCK_PATTERN =
  /(?:^|\n)\s*(?:[-_]{3,}\s*(?:original message|forwarded message)\s*[-_]{3,}|on\s+.{3,80}\bwrote\s*:|(?:from|sender|reply-to)\s*:[^\n]*@[^\n]*\n\s*(?:to|cc|date|subject)\s*:)/iu;
const EXTRA_EMAIL_HEADER_PATTERN =
  /(^|[\r\n|;(]\s*)(to|cc|bcc|delivered-to|return-path|message-id)\s*:\s*([^\r\n|;]+)/giu;
const EMBEDDED_URL_PATTERN = /\bhttps?:\/\/[^\s"'<>\\`]+/giu;
const EMAIL_ADDRESS_PATTERN =
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu;
const VERIFICATION_CODE_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [
    /\b((?:verification|security|confirmation|sign[- ]?in|login|auth(?:entication)?|access|one[- ]?time|2fa|mfa|email)\s+(?:code|passcode|pin|token))\s*(?:is|:|=|#|-)?\s*(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,15}\b/giu,
    "$1 [code omitted]",
  ],
  [
    /\b(otp|passcode|pin)\s*(?:code\s*)?(?:is|:|=|#|-)?\s*(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,15}\b/giu,
    "$1 [code omitted]",
  ],
  [
    /\b(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,11}\s+(is\s+your\s+(?:verification|security|confirmation|one[- ]?time|sign[- ]?in|login|otp)\s+(?:code|passcode|pin))\b/giu,
    "[code omitted] $1",
  ],
  [
    /\b(enter|use|type)\s+(?:the\s+)?(?:(?:\d+[- ]digit\s+)?(?:verification|security|one[- ]?time|confirmation)\s+)?(code|otp|passcode|pin)\s*(?:is|:|=)?\s*(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,15}\b/giu,
    "$1 $2 [code omitted]",
  ],
  [/\b(code)\s*(?:is|:|=)\s*\d{4,8}\b/giu, "$1 [code omitted]"],
];

function prepareFitEvidenceText(
  value: string,
  options?: { trackerBody?: boolean },
): string {
  const withoutScripts = value
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/giu, " ")
    .replace(/<[^>]+>/gu, " ");
  let text = withoutScripts;
  // Drop quoted mailbox reply lines (`> ...`) and raw pasted email/forwarded
  // message blocks in tracker bodies so mailbox excerpts never reach Fit.
  if (options?.trackerBody && RAW_MAILBOX_BLOCK_PATTERN.test(text)) {
    return "[mailbox text omitted]";
  }
  text = text.replace(/^\s*>.*$/gmu, "[mailbox text omitted]");
  text = text.replace(EMBEDDED_URL_PATTERN, (rawUrl) => {
    const trailing = rawUrl.match(/[.,;:!?)]+$/u)?.[0] ?? "";
    const candidate = trailing ? rawUrl.slice(0, -trailing.length) : rawUrl;
    const sanitized = sanitizeRecordedUrl(candidate);
    return sanitized
      ? `${sanitized}${trailing}`
      : `[mailbox address omitted]${trailing}`;
  });
  return sanitizeDurableMailboxEvidence(text);
}

function finishFitEvidenceText(value: string): string {
  let text = value.replace(
    EXTRA_EMAIL_HEADER_PATTERN,
    "$1$2: [mailbox text omitted]",
  );
  for (const [pattern, replacement] of VERIFICATION_CODE_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  text = text.replace(EMAIL_ADDRESS_PATTERN, "[email omitted]");
  text = text.replace(
    /(?:\[mailbox text omitted\]\s*){2,}/gu,
    "[mailbox text omitted] ",
  );
  return text;
}

function compactFitEvidenceText(
  value: string,
  options?: { trackerBody?: boolean },
): string {
  return compactRedactedEvidence(
    String(traceSafe(prepareFitEvidenceText(value, options))),
  );
}

function compactRedactedEvidence(value: string): string {
  const collapsed = finishFitEvidenceText(value).replace(/\s+/gu, " ").trim();
  if (collapsed.length <= MAX_FIT_EVIDENCE_CHARS) return collapsed;
  const cutoff = MAX_FIT_EVIDENCE_CHARS - 1;
  const trimmed = collapsed
    .slice(0, cutoff)
    .replace(/\s+\S*$/u, "")
    .trimEnd();
  return `${trimmed || collapsed.slice(0, cutoff).trimEnd()}…`;
}

function sanitizeTrackerEventForFit(event: {
  kind: string;
  title: string;
  body: string | null;
}): string {
  const title = compactFitEvidenceText(event.title);
  if (!event.body?.trim()) return title;
  const body = compactFitEvidenceText(event.body, { trackerBody: true });
  if (!body) return title;
  return compactFitEvidenceText(title ? `${title}: ${body}` : body);
}

function parseFitOutcomeJson(raw: string | null): ParsedFitOutcome | null {
  return parseFitOutcomeJsonWithCompact(raw, compactFitEvidenceText);
}

function buildFitCompanyApplicationHistoryMap(
  store: JobStore,
  filterNames?: ReadonlySet<string>,
): Map<string, FitCompanyApplicationHistory> {
  type MutableFitHistory = {
    priorPostingReads: Array<
      NonNullable<FitCompanyApplicationHistory["priorPostingReads"]>[number]
    >;
    priorSends: Array<{
      company: string;
      title: string;
      url?: string;
      applyUrl: string | null;
      recordedUrls?: string[];
      submittedAt: string | null;
      evidence?: string[];
    }>;
    priorStops: Array<{
      company: string;
      title: string;
      url?: string;
      applyUrl: string | null;
      recordedUrls?: string[];
      updatedAt: string;
      reason: string;
      disposition?: string | null;
      evidence?: string[];
    }>;
    recordedOutcomes: Array<{
      company: string;
      title: string;
      url?: string;
      applyUrl: string | null;
      recordedUrls?: string[];
      state: string;
      outcome?: string;
      disposition?: string | null;
      postingClosed?: boolean;
      updatedAt: string;
      attemptedAt?: string | null;
      submittedAt?: string | null;
      reason?: string | null;
      evidence?: string[];
    }>;
  };
  const working = new Map<string, MutableFitHistory>();
  const matchesCompany = (name: string): boolean =>
    Boolean(name) && (!filterNames || filterNames.has(name));

  const getFacts = (name: string): MutableFitHistory => {
    let facts = working.get(name);
    if (!facts) {
      facts = {
        priorPostingReads: [],
        priorSends: [],
        priorStops: [],
        recordedOutcomes: [],
      };
      working.set(name, facts);
    }
    return facts;
  };

  const safePostingUrl = (url: string): string | undefined =>
    sanitizeRecordedUrl(url) ?? undefined;
  const safeApplyPostingUrl = (url: string | null): string | null =>
    url ? (sanitizeRecordedUrl(url) ?? null) : null;

  const sendByJobId = new Map<
    number,
    MutableFitHistory["priorSends"][number]
  >();
  const stopByJobId = new Map<
    number,
    MutableFitHistory["priorStops"][number]
  >();
  const outcomeByJobId = new Map<
    number,
    MutableFitHistory["recordedOutcomes"][number]
  >();
  const representedLedgerKeysByJobId = new Map<number, Set<string>>();
  const markRepresentedLedgerKey = (
    jobId: number,
    parsed: ParsedFitOutcome | null,
  ) => {
    if (!parsed) return;
    let keys = representedLedgerKeysByJobId.get(jobId);
    if (!keys) {
      keys = new Set<string>();
      representedLedgerKeysByJobId.set(jobId, keys);
    }
    if (parsed.idempotencyKey) keys.add(`idem:${parsed.idempotencyKey}`);
    if (parsed.preflightId) keys.add(`pf:${parsed.preflightId}`);
  };
  const isRepresentedLedgerKey = (
    jobId: number,
    parsed: ParsedFitOutcome,
  ): boolean => {
    const keys = representedLedgerKeysByJobId.get(jobId);
    if (!keys) return false;
    return Boolean(
      (parsed.idempotencyKey && keys.has(`idem:${parsed.idempotencyKey}`)) ||
      (parsed.preflightId && keys.has(`pf:${parsed.preflightId}`)),
    );
  };
  const knownJobUrls = new Map<number, Set<string>>();
  const registerKnownUrls = (
    jobId: number,
    url: string | undefined,
    applyUrl: string | null,
  ): Set<string> => {
    let set = knownJobUrls.get(jobId);
    if (!set) {
      set = new Set(
        [url, applyUrl]
          .filter((value): value is string => Boolean(value))
          .map(normalizeUrl),
      );
      knownJobUrls.set(jobId, set);
    }
    return set;
  };

  const settledIdempotencyKeys = new Set<string>();
  const settledPreflightIds = new Set<string>();

  const historyUrls = applicationHistoryUrls(store);
  const rows = store
    .sql(
      `SELECT a.id, a.job_id, j.company, j.title, j.url, j.apply_url,
              a.state, a.disposition, a.posting_closed, a.submitted_at, a.updated_at,
              a.error, a.submission_outcome_json,
              COALESCE(h.revision, 0) AS journal_revision
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN temp.history_journals h ON h.id = a.id
       WHERE a.state IN ('submitted', 'stopped', 'failed', 'uncertain', 'needs_you')
          OR a.submitted_at IS NOT NULL
          OR a.disposition IS NOT NULL
          OR a.posting_closed = 1
          OR a.submission_outcome_json IS NOT NULL
       ORDER BY a.updated_at DESC, a.id DESC`,
    )
    .all() as {
    id: number;
    job_id: number;
    company: string;
    title: string;
    url: string;
    apply_url: string | null;
    state: string;
    disposition: string | null;
    posting_closed: number;
    submitted_at: number | null;
    updated_at: number;
    error: string | null;
    submission_outcome_json: string | null;
    journal_revision: number;
  }[];

  const matchingRows: Array<{ row: (typeof rows)[number]; name: string }> = [];
  for (const row of rows) {
    const name = normalizeEmployerKey(row.company);
    if (!matchesCompany(name)) continue;
    matchingRows.push({ row, name });
  }
  if (matchingRows.length > 0) {
    historyUrls.prefetch(matchingRows.map((entry) => entry.row));
  }

  for (const { row, name } of matchingRows) {
    const safeUrl = safePostingUrl(row.url);
    const safeApplyUrl = safeApplyPostingUrl(row.apply_url);
    const known = registerKnownUrls(row.job_id, safeUrl, safeApplyUrl);
    const parsedOutcome = parseFitOutcomeJson(row.submission_outcome_json);
    if (parsedOutcome && parsedOutcome.outcome !== "outcome_uncertain") {
      if (parsedOutcome.idempotencyKey) {
        settledIdempotencyKeys.add(parsedOutcome.idempotencyKey);
      } else if (parsedOutcome.preflightId) {
        settledPreflightIds.add(parsedOutcome.preflightId);
      }
    }
    const recordedUrls = mergeRecordedUrls(undefined, historyUrls(row), known);
    const reason = row.error?.trim() ? compactFitEvidenceText(row.error) : null;
    const sent =
      row.state === "submitted" ||
      row.submitted_at !== null ||
      parsedOutcome?.outcome === "submitted";
    const hasStopReason =
      !sent && row.state === "stopped" && row.posting_closed === 0 && !!reason;
    const hasRecordedOutcome =
      !sent &&
      !hasStopReason &&
      (row.posting_closed === 1 ||
        row.state === "failed" ||
        row.state === "uncertain" ||
        row.disposition !== null ||
        (row.state === "needs_you" && !!reason) ||
        parsedOutcome !== null);
    if (!sent && !hasStopReason && !hasRecordedOutcome) continue;

    const facts = getFacts(name);
    const posting = {
      company: row.company,
      title: row.title,
      ...(safeUrl ? { url: safeUrl } : {}),
      applyUrl: safeApplyUrl,
      ...(recordedUrls ? { recordedUrls } : {}),
    };
    if (sent) {
      markRepresentedLedgerKey(row.job_id, parsedOutcome);
      const entry = {
        ...posting,
        submittedAt:
          row.submitted_at !== null
            ? toIso(row.submitted_at)
            : (parsedOutcome?.verifiedAt ?? parsedOutcome?.attemptedAt ?? null),
        ...(parsedOutcome?.summaries.length
          ? { evidence: parsedOutcome.summaries }
          : {}),
      };
      facts.priorSends.push(entry);
      if (!sendByJobId.has(row.job_id)) sendByJobId.set(row.job_id, entry);
    } else if (hasStopReason && reason) {
      markRepresentedLedgerKey(row.job_id, parsedOutcome);
      const entry = {
        ...posting,
        updatedAt: toIso(row.updated_at),
        reason,
        ...(row.disposition ? { disposition: row.disposition } : {}),
        ...(parsedOutcome?.summaries.length
          ? { evidence: parsedOutcome.summaries }
          : {}),
      };
      facts.priorStops.push(entry);
      if (!stopByJobId.has(row.job_id)) stopByJobId.set(row.job_id, entry);
    } else if (hasRecordedOutcome) {
      markRepresentedLedgerKey(row.job_id, parsedOutcome);
      const entry: MutableFitHistory["recordedOutcomes"][number] = {
        ...posting,
        state:
          row.posting_closed === 1 ? "closed" : (row.disposition ?? row.state),
        ...(row.disposition ? { disposition: row.disposition } : {}),
        ...(row.posting_closed === 1 ? { postingClosed: true } : {}),
        updatedAt: toIso(row.updated_at),
        ...(reason ? { reason } : {}),
        ...(parsedOutcome?.summaries.length
          ? { evidence: parsedOutcome.summaries }
          : {}),
      };
      facts.recordedOutcomes.push(entry);
      if (!outcomeByJobId.has(row.job_id))
        outcomeByJobId.set(row.job_id, entry);
    }
  }

  // Include effective recorded send_outcomes (submitted, not_submitted, and
  // unresolved uncertain sends) for matching employers, skipping historical
  // revisions superseded in send_keys and stale uncertain rows.
  const effectiveOutcomes = effectiveLedgerOutcomes(store.sql);
  const ledgerJobIds = new Set<number>();
  for (const entry of effectiveOutcomes) {
    const jobId = parseCanonicalJobId(entry.jobId);
    if (jobId !== null) ledgerJobIds.add(jobId);
  }
  const ledgerJobsById = new Map<
    number,
    {
      id: number;
      company: string;
      title: string;
      url: string;
      apply_url: string | null;
    }
  >();
  if (ledgerJobIds.size > 0) {
    const fetched = store
      .sql(
        `SELECT id, company, title, url, apply_url
         FROM jobs
         WHERE id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify([...ledgerJobIds])) as {
      id: number;
      company: string;
      title: string;
      url: string;
      apply_url: string | null;
    }[];
    for (const job of fetched) ledgerJobsById.set(job.id, job);
  }
  const ledgerRows = effectiveOutcomes.flatMap((entry) => {
    const jobId = parseCanonicalJobId(entry.jobId);
    if (jobId === null) return [];
    const job = ledgerJobsById.get(jobId);
    if (!job) return [];
    const name = normalizeEmployerKey(job.company);
    if (!matchesCompany(name)) return [];
    const parsed = parseFitOutcomeJson(entry.value);
    if (!parsed) return [];
    if (parsed.outcome !== "outcome_uncertain") {
      if (parsed.idempotencyKey) {
        settledIdempotencyKeys.add(parsed.idempotencyKey);
      } else if (parsed.preflightId) {
        settledPreflightIds.add(parsed.preflightId);
      }
    }
    return [
      {
        row: {
          job_id: job.id,
          company: job.company,
          title: job.title,
          url: job.url,
          apply_url: job.apply_url,
          outcome_json: entry.value,
        },
        name,
        parsed,
      },
    ];
  });

  const seenLedgerOutcomes = new Set<string>();
  for (const { row, name, parsed } of ledgerRows) {
    if (
      parsed.outcome === "outcome_uncertain" &&
      ((parsed.idempotencyKey &&
        settledIdempotencyKeys.has(parsed.idempotencyKey)) ||
        (!parsed.idempotencyKey &&
          parsed.preflightId &&
          settledPreflightIds.has(parsed.preflightId)))
    ) {
      continue;
    }
    const safeUrl = safePostingUrl(row.url);
    const safeApplyUrl = safeApplyPostingUrl(row.apply_url);
    const known = registerKnownUrls(row.job_id, safeUrl, safeApplyUrl);
    const extraUrls = extractRecordedApplicationUrls({
      outcomeJson: row.outcome_json,
    });
    const facts = getFacts(name);
    if (parsed.outcome === "submitted") {
      const existing = sendByJobId.get(row.job_id);
      if (existing) {
        const mergedUrls = mergeRecordedUrls(
          existing.recordedUrls,
          extraUrls,
          known,
        );
        if (mergedUrls) existing.recordedUrls = mergedUrls;
        if (parsed.summaries.length) {
          existing.evidence = uniqueFitStrings([
            ...(existing.evidence ?? []),
            ...parsed.summaries,
          ]);
        }
      } else {
        const recordedUrls = mergeRecordedUrls(undefined, extraUrls, known);
        const entry = {
          company: row.company,
          title: row.title,
          ...(safeUrl ? { url: safeUrl } : {}),
          applyUrl: safeApplyUrl,
          ...(recordedUrls ? { recordedUrls } : {}),
          submittedAt: parsed.verifiedAt ?? parsed.attemptedAt ?? null,
          ...(parsed.summaries.length ? { evidence: parsed.summaries } : {}),
        };
        facts.priorSends.push(entry);
        sendByJobId.set(row.job_id, entry);
      }
      continue;
    }
    const ledgerDedupKey = parsed.idempotencyKey
      ? `${row.job_id}|${parsed.outcome}|idem:${parsed.idempotencyKey}`
      : parsed.preflightId
        ? `${row.job_id}|${parsed.outcome}|pf:${parsed.preflightId}`
        : null;
    if (ledgerDedupKey) {
      if (seenLedgerOutcomes.has(ledgerDedupKey)) continue;
      seenLedgerOutcomes.add(ledgerDedupKey);
    }
    const existingEntry = isRepresentedLedgerKey(row.job_id, parsed)
      ? (outcomeByJobId.get(row.job_id) ?? stopByJobId.get(row.job_id))
      : undefined;
    if (existingEntry) {
      const mergedUrls = mergeRecordedUrls(
        existingEntry.recordedUrls,
        extraUrls,
        known,
      );
      if (mergedUrls) existingEntry.recordedUrls = mergedUrls;
      if (parsed.summaries.length) {
        existingEntry.evidence = uniqueFitStrings([
          ...(existingEntry.evidence ?? []),
          ...parsed.summaries,
        ]);
      }
    } else {
      const recordedUrls = mergeRecordedUrls(undefined, extraUrls, known);
      const entry: MutableFitHistory["recordedOutcomes"][number] = {
        company: row.company,
        title: row.title,
        ...(safeUrl ? { url: safeUrl } : {}),
        applyUrl: safeApplyUrl,
        ...(recordedUrls ? { recordedUrls } : {}),
        state:
          parsed.outcome === "outcome_uncertain" ? "uncertain" : parsed.outcome,
        outcome: parsed.outcome,
        updatedAt: parsed.verifiedAt ?? parsed.attemptedAt ?? toIso(Date.now()),
        ...(parsed.attemptedAt ? { attemptedAt: parsed.attemptedAt } : {}),
        ...(parsed.summaries.length ? { evidence: parsed.summaries } : {}),
      };
      facts.recordedOutcomes.push(entry);
    }
  }

  // Include recorded tracker outcomes (e.g. applied without an application row,
  // rejected, interview, offer, withdrawn, replied, assessment, or dated employer events).
  const trackerRows = store
    .sql(
      `SELECT t.job_id, j.company, j.title, j.url, j.apply_url,
              t.status, t.status_at, t.applied_at
       FROM tracker t
       JOIN jobs j ON j.id = t.job_id
       WHERE t.status IN ('applied', 'interview', 'interviewing', 'offer', 'rejected', 'withdrawn', 'replied', 'assessment', 'no_reply')
          OR EXISTS (SELECT 1 FROM tracker_events e WHERE e.job_id = t.job_id)
       ORDER BY t.status_at DESC, t.job_id DESC`,
    )
    .all() as {
    job_id: number;
    company: string;
    title: string;
    url: string;
    apply_url: string | null;
    status: string;
    status_at: number;
    applied_at: number | null;
  }[];

  const matchingTrackerRows = trackerRows.filter((row) =>
    matchesCompany(normalizeEmployerKey(row.company)),
  );
  const trackerEventsByJobId = new Map<
    number,
    Array<{ kind: string; title: string; body: string | null }>
  >();
  if (matchingTrackerRows.length > 0) {
    const trackerJobIds = [...new Set(matchingTrackerRows.map((row) => row.job_id))];
    const allTrackerEvents = store
      .sql(
        `SELECT job_id, kind, title, body
         FROM tracker_events
         WHERE job_id IN (SELECT value FROM json_each(?))
         ORDER BY at DESC, id DESC`,
      )
      .all(JSON.stringify(trackerJobIds)) as {
      job_id: number;
      kind: string;
      title: string;
      body: string | null;
    }[];
    for (const ev of allTrackerEvents) {
      const list = trackerEventsByJobId.get(ev.job_id);
      if (list) list.push(ev);
      else trackerEventsByJobId.set(ev.job_id, [ev]);
    }
  }

  for (const row of matchingTrackerRows) {
    const name = normalizeEmployerKey(row.company);
    const events = (trackerEventsByJobId.get(row.job_id) ?? [])
      .map(sanitizeTrackerEventForFit)
      .filter(Boolean);
    const facts = getFacts(name);
    const safeUrl = safePostingUrl(row.url);
    const safeApplyUrl = safeApplyPostingUrl(row.apply_url);
    if (row.status === "applied") {
      if (!sendByJobId.has(row.job_id)) {
        const entry = {
          company: row.company,
          title: row.title,
          ...(safeUrl ? { url: safeUrl } : {}),
          applyUrl: safeApplyUrl,
          submittedAt: row.applied_at === null ? null : toIso(row.applied_at),
          ...(events.length ? { evidence: uniqueFitStrings(events) } : {}),
        };
        facts.priorSends.push(entry);
        sendByJobId.set(row.job_id, entry);
      } else if (events.length) {
        const existing = sendByJobId.get(row.job_id)!;
        existing.evidence = uniqueFitStrings([
          ...(existing.evidence ?? []),
          ...events,
        ]);
      }
      continue;
    }
    if (
      row.status === "rejected" ||
      row.status === "interview" ||
      row.status === "interviewing" ||
      row.status === "offer" ||
      row.status === "withdrawn" ||
      row.status === "replied" ||
      row.status === "assessment" ||
      row.status === "no_reply" ||
      events.length > 0
    ) {
      facts.recordedOutcomes.push({
        company: row.company,
        title: row.title,
        ...(safeUrl ? { url: safeUrl } : {}),
        applyUrl: safeApplyUrl,
        state: `tracker:${row.status}`,
        updatedAt: toIso(row.status_at),
        ...(row.applied_at !== null
          ? { submittedAt: toIso(row.applied_at) }
          : {}),
        ...(events.length ? { evidence: uniqueFitStrings(events) } : {}),
      });
    }
  }

  // A posting can be checked before Apply ever creates a row. Keep the
  // reader's dated observation distinct from attempts and send outcomes.
  const reads = store
    .sql(
      `SELECT j.company, j.title, j.url, j.apply_url, r.updated_at,
              r.posting_result_json, r.error
         FROM resumes r JOIN jobs j ON j.id = r.job_id
        WHERE r.state = 'failed' AND r.recoverable_read = 0
        ORDER BY r.updated_at DESC, r.job_id DESC`,
    )
    .all() as {
    company: string;
    title: string;
    url: string;
    apply_url: string | null;
    updated_at: number;
    posting_result_json: string | null;
    error: string | null;
  }[];
  for (const row of reads) {
    const name = normalizeEmployerKey(row.company);
    if (!matchesCompany(name)) continue;
    const result = readResumePostingResult(row.posting_result_json, row.error);
    if (!result) continue;
    const url = safePostingUrl(row.url);
    getFacts(name).priorPostingReads.push({
      company: row.company,
      title: row.title,
      ...(url ? { url } : {}),
      applyUrl: safeApplyPostingUrl(row.apply_url),
      updatedAt: toIso(row.updated_at),
      category: result.category,
      reason: finishFitEvidenceText(
        String(traceSafe(prepareFitEvidenceText(result.reason))),
      ),
    });
  }

  const history = new Map<string, FitCompanyApplicationHistory>();
  for (const [name, facts] of working) {
    history.set(name, {
      ...(facts.priorPostingReads.length
        ? { priorPostingReads: facts.priorPostingReads }
        : {}),
      priorSends: facts.priorSends,
      priorStops: facts.priorStops,
      ...(facts.recordedOutcomes.length
        ? {
            recordedOutcomes:
              facts.recordedOutcomes as readonly FitCompanyRecordedOutcome[],
          }
        : {}),
    });
  }
  return history;
}

/**
 * Confirmed sends, stopped attempts, and recorded application/send/tracker
 * outcomes for the employers in a fit batch, including recorded form URLs
 * from application_details and send_outcomes.
 */
export function readFitCompanyApplicationHistory(
  store: JobStore,
  companies: readonly string[],
) {
  const names = new Set(companies.map(normalizeEmployerKey).filter(Boolean));
  if (!names.size) return new Map<string, FitCompanyApplicationHistory>();

  return readCachedFitCompanyApplicationHistory(
    store,
    names,
    buildFitCompanyApplicationHistoryMap,
  );
}

export function readSameUrlSendLedgerMatches(
  store: JobStore,
  input: {
    urls: readonly (string | null | undefined)[];
    excludeApplicationId?: number;
  },
): PriorPostingSendMatch[] {
  return querySameUrlSendLedgerMatches(store, input, compactFitEvidenceText);
}

/** Search needs only confirmed, global country-list mappings, not saved answer text. */
export function readSavedCountryOptionFallbacks(
  store: JobStore,
  currentCountry: string | null,
): SavedOptionFallback[] {
  if (!currentCountry) return [];
  const rows = store
    .sql(
      `SELECT option_fallback_json FROM form_answers
    WHERE needs_confirmation=0 AND country='' AND site_origin=''
      AND option_fallback_json IS NOT NULL ORDER BY id`,
    )
    .all() as Array<{
    option_fallback_json: string;
  }>;
  return rows.flatMap((row) => {
    const rule = SavedOptionFallbackSchema.parse(
      JSON.parse(row.option_fallback_json) as unknown,
    );
    return sameSavedChoice(rule.primary, currentCountry) ? [rule] : [];
  });
}

/**
 * The person's own global or country-scoped saved answers for fit judgments:
 * work authorization, citizenship, sponsorship and the rest. Site-specific
 * per-application answers (e.g. "How did you hear about us?" or employer
 * privacy consents) and unconfirmed suggestions stay out so routine form
 * answers never invalidate the found catalog's fit scores.
 */
export function readSavedFitAnswers(store: JobStore): SavedFitAnswer[] {
  const rows = store
    .sql(
      `SELECT label, prompt, answer, country, updated_at FROM form_answers
       WHERE needs_confirmation=0 AND answer <> '' AND site_origin = '' ORDER BY id`,
    )
    .all() as Array<{
    label: string;
    prompt: string;
    answer: string;
    country: string;
    updated_at: number;
  }>;
  return rows.map((row) => ({
    question: row.prompt || row.label,
    savedAt: row.updated_at,
    answer: row.answer,
    ...(row.country ? { country: row.country } : {}),
  }));
}

/** Full saved-answer records for the model, retaining their original context. */
export function readSavedApplicationAnswers(
  store: JobStore,
  _kinds?: readonly CandidateAnswerKind[],
  _siteOrigin?: string,
): CandidateReusableAnswer[] {
  void _kinds;
  void _siteOrigin;
  const rows = store
    .sql(
      `SELECT id,kind,label,prompt,answer,country,site_origin,options_json,updated_at,needs_confirmation,role_families_json,proof_entry_ids_json,option_fallback_json,fact_key FROM form_answers ORDER BY id`,
    )
    .all() as Array<{
    id: number;
    kind: CandidateAnswerKind;
    label: string;
    prompt: string;
    answer: string;
    country: string;
    site_origin: string;
    options_json: string;
    updated_at: number;
    needs_confirmation: number;
    option_fallback_json: string | null;
    role_families_json: string;
    proof_entry_ids_json: string;
    fact_key: string | null;
  }>;
  // Previously answered forms identify context for the question. The
  // saved value itself may have been corrected since it was first asked.
  const asked = new Map<number, { company: string; title: string; askedAt: number }[]>();
  const forms = store.sql(
    `SELECT DISTINCT f.id AS answerId, j.company, j.title, t.opened_at AS askedAt
     FROM needs_you t
     JOIN application_needs_you l ON l.task_id = t.id
     JOIN applications a ON a.id = l.application_id
     JOIN jobs j ON j.id = a.job_id
     JOIN form_answers f ON (f.answer_key IN (t.answer_key, t.answer_key || '#fact:' || t.fact_key)
       AND f.country = t.country
       AND (f.site_origin = '' OR f.site_origin = t.site_origin)
       AND (f.fact_key IS NULL OR t.fact_key IS NULL OR f.fact_key = t.fact_key))
       -- A form on the same card, in other words, that this answer resolved.
       OR json_extract(l.question_context_json, '$.resolvedByAnswerId') = f.id
     WHERE t.kind = 'question' AND t.answer IS NOT NULL
     ORDER BY t.opened_at DESC, j.company, j.title`,
  ).all() as { answerId: number; company: string; title: string; askedAt: number }[];
  for (const { answerId, ...form } of forms) {
    const list = asked.get(answerId) ?? [];
    list.push(form);
    asked.set(answerId, list);
  }
  return rows.map((row) => ({
    context: {
      options: JSON.parse(row.options_json) as string[],
      siteOrigin: row.site_origin,
      scope: row.site_origin ? "site" : "global",
      savedAt: row.updated_at,
      givenBy: row.needs_confirmation ? "unconfirmed suggestion" : "person",
      country: row.country,
      // The asking model's name for the fact, with its conditions.
      ...(row.fact_key ? { factKey: row.fact_key } : {}),
      ...(asked.has(row.id) ? { askedBy: asked.get(row.id) } : {}),
    },
    needsConfirmation: row.needs_confirmation === 1,
    id: `form_answer_${row.id}`,
    kind: row.kind,
    label: row.label || row.prompt,
    question: row.prompt,
    answer: row.answer,
    ...(row.country
      ? {
          applicationScope: {
            location: row.country,
            applicationRecordId: null,
            resultId: null,
          },
        }
      : {}),
    optionFallback: row.option_fallback_json
      ? SavedOptionFallbackSchema.parse(
          JSON.parse(row.option_fallback_json) as unknown,
        )
      : null,
    roleFamilies: JSON.parse(row.role_families_json) as string[],
    proofEntryIds: JSON.parse(row.proof_entry_ids_json) as string[],
  }));
}
