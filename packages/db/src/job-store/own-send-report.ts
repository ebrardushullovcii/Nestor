import {
  SubmissionOutcomeRecordSchema,
  type JobStage,
  type OwnSendReport,
  type SubmissionOutcomeRecord,
  type UndoOwnSendReportResult,
} from "@nestor/contracts";

import { isOwnApplicationAttemptLineage } from "./application-send-review";
import { invalidateEmployerFits } from "./confirmed-submission-details";
import type { JobStore } from "./job-store";
import { STANDING_SEND_OF_ROW } from "./send-identity";
import {
  invalidateProfileResumes,
  PROFILE_RESUME_STALE_REASON,
} from "./profile-effects";
import { effectiveLedgerOutcomes } from "./sent-postings";

/**
 * Keeping and taking back the person's own "I sent it myself" report
 * (`application_own_send_reports`, see `own-send-report-schema.ts`).
 *
 * The report moves a row Apply had left unsent to Applied on the person's
 * word. Undo puts the row, its job and its tracker entry back as they were,
 * has the row wait again on the Needs you items it waited on, and leaves the
 * report in its table with a correction. Undo never queues, claims or sends
 * anything, and it writes nothing to the send ledger: every key, marker and
 * outcome there stays as it is.
 */

/** What the correction says in the report's own record. */
export const OWN_SEND_REPORT_UNDONE_SUMMARY =
  "You took back your report that you sent this application yourself.";

type Cells = Record<string, string | number | null>;

interface Before {
  application: Cells;
  details: Cells | null;
  resumeArchive: Cells[];
  /**
   * The job's resume when the report was made. A confirmed send calls a
   * draft that still waits to be rewritten ready, since it is not needed
   * any more. Absent on a report kept by an earlier build.
   */
  resume?: Cells | null;
  /** The Profile's revision when the report was made. */
  profileRevision?: number;
  job: Cells;
  tracker: Cells | null;
  /** The newest tracker event when the report was made. */
  lastTrackerEventId: number;
  /**
   * The fields that waited on an open Needs you item when the report was
   * made. An item closes only once nothing waits on it, so one shared with
   * another application closes later than this report, or not at all.
   */
  openFields?: string[];
  /** As an earlier build kept them: only the items the report itself closed. */
  resolvedTasks?: { id: number }[];
}

/**
 * What a confirmed send rewrites on the job: where it stands, and the
 * application address (the page the report named replaces the listing's).
 */
const JOB_COLUMNS =
  "stage, stage_at, stage_note, hide_owner, closed_from_stage, fit_stale, apply_url";
/** The tracker's own facts. Its next date follows its events, as always. */
const TRACKER_COLUMNS = [
  "status",
  "status_at",
  "status_change_id",
  "status_source",
  "manual_status_at",
  "applied_at",
  "archived_at",
  "status_reply_source",
];
const EMPLOYER_REPLY_STATUSES = new Set([
  "replied",
  "assessment",
  "interview",
  "offer",
  "rejected",
]);

const profileRevision = (store: JobStore): number =>
  Number(
    (
      store.sql("SELECT version FROM profile_revision WHERE id = 1").get() as
        | { version: number }
        | undefined
    )?.version ?? 0,
  );

const resumeOf = (store: JobStore, jobId: number): Cells | undefined =>
  store
    .sql("SELECT state, level FROM resumes WHERE job_id = ?")
    .get(jobId) as Cells | undefined;

function columnsOf(store: JobStore, table: string): Set<string> {
  return new Set(
    (
      store.sql(`SELECT name FROM pragma_table_info('${table}')`).all() as {
        name: string;
      }[]
    ).map((column) => column.name),
  );
}

/** The saved cells this table still has, other than its key. */
function savedColumns(
  store: JobStore,
  table: string,
  key: string,
  cells: Cells,
  only?: readonly string[],
): string[] {
  const known = columnsOf(store, table);
  return Object.keys(cells).filter(
    (column) =>
      column !== key &&
      known.has(column) &&
      (only === undefined || only.includes(column)),
  );
}

/** Writes back the saved cells this table still has, and nothing else. */
function restoreRow(
  store: JobStore,
  table: string,
  key: string,
  id: number,
  cells: Cells,
  only?: readonly string[],
): void {
  const columns = savedColumns(store, table, key, cells, only);
  if (!columns.length) return;
  store
    .sql(
      `UPDATE ${table} SET ${columns.map((column) => `${column} = ?`).join(", ")} WHERE ${key} = ?`,
    )
    .run(...columns.map((column) => cells[column] ?? null), id);
}

/** Whether the row now holds every saved cell again. */
function holds(
  store: JobStore,
  table: string,
  key: string,
  id: number,
  cells: Cells,
  only?: readonly string[],
): boolean {
  const columns = savedColumns(store, table, key, cells, only);
  if (!columns.length) return true;
  const current = store
    .sql(`SELECT ${columns.join(", ")} FROM ${table} WHERE ${key} = ?`)
    .get(id) as Cells | undefined;
  return (
    !!current &&
    columns.every(
      (column) => (current[column] ?? null) === (cells[column] ?? null),
    )
  );
}

/**
 * A row Apply left unsent and is not working on: Could not apply, Stopped,
 * Skipped or Blocked. Putting one back starts nothing.
 */
function wasLeftUnsent(application: Cells): boolean {
  return (
    application.submitted_at === null &&
    application.posting_closed === 0 &&
    (application.state === "failed" ||
      application.state === "stopped" ||
      (application.state === "needs_you" &&
        application.disposition === "blocked"))
  );
}

/**
 * A send of ours that is confirmed or still unconfirmed for this application.
 * The person's word then settles that send, which is not a report of their
 * own send and keeps its own checking controls.
 */
function hasSendToSettle(store: JobStore, application: Cells): boolean {
  const unsettled = (outcome: unknown) =>
    outcome === "submitted" || outcome === "outcome_uncertain";
  if (typeof application.submission_outcome_json === "string") {
    try {
      const saved = JSON.parse(application.submission_outcome_json) as {
        outcome?: unknown;
      };
      if (unsettled(saved.outcome)) return true;
    } catch {
      return true;
    }
  }
  const row = {
    id: Number(application.id),
    jobId: Number(application.job_id),
    attempt: Number(application.attempt),
  };
  return effectiveLedgerOutcomes(store.sql, row.jobId).some((entry) => {
    if (!unsettled(entry.outcome)) return false;
    const parsed = SubmissionOutcomeRecordSchema.safeParse(
      JSON.parse(entry.value),
    );
    return parsed.success && isOwnApplicationAttemptLineage(row, parsed.data);
  });
}

/**
 * Call before a person's "sent" report is written. Returns what to call once
 * the report stands, or null when it is not their own send on a row Apply
 * had left unsent (it settles a send of ours, or the row was still in work).
 */
export function beginOwnSendReport(
  store: JobStore,
  id: number,
  report: SubmissionOutcomeRecord,
): (() => void) | null {
  const { sql } = store;
  if (
    report.outcome !== "submitted" ||
    !report.evidence.some((entry) => entry.kind === "operator_confirmation")
  )
    return null;
  const application = sql("SELECT * FROM applications WHERE id = ?").get(id) as
    | Cells
    | undefined;
  if (
    !application ||
    !wasLeftUnsent(application) ||
    sql("SELECT 1 FROM send_outcomes WHERE id = ?").get(report.id) ||
    hasSendToSettle(store, application)
  )
    return null;
  const jobId = Number(application.job_id);
  const job = sql(`SELECT ${JOB_COLUMNS} FROM jobs WHERE id = ?`).get(jobId) as
    | Cells
    | undefined;
  if (!job) return null;
  const before: Before = {
    application,
    details:
      (sql("SELECT * FROM application_details WHERE application_id = ?").get(
        id,
      ) as Cells | undefined) ?? null,
    resumeArchive: sql(
      "SELECT * FROM application_resume_archive WHERE application_id = ? ORDER BY attempt",
    ).all(id) as Cells[],
    resume:
      (sql(
        "SELECT state, error, updated_at FROM resumes WHERE job_id = ?",
      ).get(jobId) as Cells | undefined) ?? null,
    profileRevision: profileRevision(store),
    job,
    tracker:
      (sql("SELECT * FROM tracker WHERE job_id = ?").get(jobId) as
        | Cells
        | undefined) ?? null,
    lastTrackerEventId: Number(
      (
        sql(
          "SELECT COALESCE(MAX(id), 0) AS id FROM tracker_events WHERE job_id = ?",
        ).get(jobId) as { id: number }
      ).id,
    ),
    openFields: (
      sql(`SELECT n.field_key FROM application_needs_you n
        JOIN needs_you t ON t.id = n.task_id
        WHERE n.application_id = ? AND t.resolved_at IS NULL
        ORDER BY n.field_key`).all(id) as { field_key: string }[]
    ).map((link) => link.field_key),
  };
  return () => {
    // An earlier report this row moved on from can no longer be taken back.
    sql(
      "DELETE FROM application_own_send_reports WHERE application_id = ? AND undone_at IS NULL",
    ).run(id);
    sql(`INSERT INTO application_own_send_reports
      (application_id, outcome_id, reported_at, report_json, before_json)
      VALUES (?, ?, ?, ?, ?)`).run(
      id,
      report.id,
      Date.now(),
      JSON.stringify(report),
      JSON.stringify(before),
    );
  };
}

type Standing =
  | { reason: "not_reported" | "moved_on" | "employer_replied" }
  | { reason: null; journalId: number; report: string; before: Before };

/** The report as it stands now, or why it can no longer be taken back. */
function standing(store: JobStore, id: number): Standing {
  const { sql } = store;
  const journal = sql(`SELECT id, outcome_id, report_json, before_json
    FROM application_own_send_reports
    WHERE application_id = ? AND undone_at IS NULL ORDER BY id DESC LIMIT 1`).get(
    id,
  ) as
    | {
        id: number;
        outcome_id: string;
        report_json: string;
        before_json: string;
      }
    | undefined;
  if (!journal) return { reason: "not_reported" };
  const current = sql(
    "SELECT job_id, state, submission_outcome_id FROM applications WHERE id = ?",
  ).get(id) as
    | { job_id: number; state: string; submission_outcome_id: string | null }
    | undefined;
  // Reopened for checking, settled again or sent since: that is the row's
  // own later history, and this report no longer stands on it.
  if (
    !current ||
    current.state !== "submitted" ||
    current.submission_outcome_id !== journal.outcome_id
  )
    return { reason: "moved_on" };
  const before = JSON.parse(journal.before_json) as Before;
  // A posting merged into another since: what was saved names the old job.
  if (
    !before.application ||
    !before.job ||
    before.application.job_id !== current.job_id
  )
    return { reason: "moved_on" };
  const tracker = sql("SELECT status FROM tracker WHERE job_id = ?").get(
    current.job_id,
  ) as { status: string } | undefined;
  if (
    (tracker && EMPLOYER_REPLY_STATUSES.has(tracker.status)) ||
    sql(`SELECT 1 FROM tracker_events WHERE job_id = ? AND id > ?
      AND kind IN ('reply', 'interview', 'assessment') LIMIT 1`).get(
      current.job_id,
      before.lastTrackerEventId,
    ) ||
    sql(`SELECT 1 FROM applications a
      JOIN application_standing_sends p ON ${STANDING_SEND_OF_ROW}
      JOIN application_mailbox_receipts r
        ON r.application_id = a.id AND r.send_no = p.send_no
      WHERE a.id = ? AND r.result = 'receipt_observed'`).get(id)
  )
    return { reason: "employer_replied" };
  return {
    reason: null,
    journalId: journal.id,
    report: journal.report_json,
    before,
  };
}

/** Whether the person can still take back their own "sent" report here. */
export function readOwnSendReport(store: JobStore, id: number): OwnSendReport {
  return { undoable: standing(store, id).reason === null };
}

/**
 * The fields this report found waiting on an open Needs you item. A report
 * kept by an earlier build names only the items it closed itself.
 */
function waitingFields(store: JobStore, id: number, before: Before): string[] {
  if (before.openFields) return before.openFields;
  return (
    store
      .sql(
        `SELECT field_key FROM application_needs_you
        WHERE application_id = ? AND task_id IN (SELECT value FROM json_each(?))
        ORDER BY field_key`,
      )
      .all(
        id,
        JSON.stringify((before.resolvedTasks ?? []).map((task) => task.id)),
      ) as { field_key: string }[]
  ).map((link) => link.field_key);
}

/**
 * Takes back the person's own "sent" report: the row, its job and its
 * tracker entry go back as they were, the row waits again on its Needs you
 * items (`waitAgain`, the Needs you store's own rule for that), and the
 * report keeps a correction. Nothing is queued, claimed or sent, and the
 * send ledger is not touched.
 */
export function undoOwnSendReport(
  store: JobStore,
  id: number,
  needsYou: { waitAgain(applicationId: number, fieldKey: string): void },
  now: Date = new Date(),
): UndoOwnSendReportResult {
  const { sql } = store;
  return store.transaction(() => {
    const open = standing(store, id);
    if (open.reason !== null) return { undone: false, reason: open.reason };
    const { before } = open;
    const jobId = Number(before.application.job_id);
    const job = sql("SELECT stage, company FROM jobs WHERE id = ?").get(
      jobId,
    ) as { stage: JobStage; company: string };

    // The job and its application move each other through their triggers
    // (a send taken back returns its job to Shortlisted; a moved job ends
    // Daily's ownership). Write both until both hold what was saved.
    const restoreJob = job.stage === "applied";
    const resumeWas = resumeOf(store, jobId)?.state;
    const settled = () =>
      (!restoreJob || holds(store, "jobs", "id", jobId, before.job)) &&
      holds(store, "applications", "id", id, before.application);
    for (let pass = 0; pass < 3 && (pass === 0 || !settled()); pass++) {
      if (restoreJob) restoreRow(store, "jobs", "id", jobId, before.job);
      restoreRow(store, "applications", "id", id, before.application);
    }
    // Rolls the whole Undo back: a row put back only in part is worse than
    // the report still standing.
    if (!settled())
      throw new Error("The application could not be put back as it was.");
    if (before.details) {
      const known = columnsOf(store, "application_details");
      // A recheck that was about to run is not armed again by an Undo.
      const cells: Cells = { ...before.details, access_recheck: 0 };
      const columns = Object.keys(cells).filter((column) => known.has(column));
      sql(`INSERT INTO application_details (${columns.join(", ")})
        VALUES (${columns.map(() => "?").join(", ")})
        ON CONFLICT(application_id) DO UPDATE SET ${columns
          .filter((column) => column !== "application_id")
          .map((column) => `${column} = excluded.${column}`)
          .join(", ")}`).run(...columns.map((column) => cells[column] ?? null));
    } else {
      sql("DELETE FROM application_details WHERE application_id = ?").run(id);
    }
    const archived = sql(
      "SELECT * FROM application_resume_archive WHERE application_id = ? ORDER BY attempt",
    ).all(id) as Cells[];
    if (JSON.stringify(archived) !== JSON.stringify(before.resumeArchive)) {
      sql(
        "DELETE FROM application_resume_archive WHERE application_id = ?",
      ).run(id);
      for (const row of before.resumeArchive)
        sql(`INSERT INTO application_resume_archive (application_id, attempt, resume_artifact_json)
          VALUES (?, ?, ?)`).run(
          id,
          row.attempt ?? 0,
          row.resume_artifact_json ?? "{}",
        );
    }
    // After the application, whose triggers move the tracker on their own
    // (and take a Blocked row out of the archive).
    if (before.tracker)
      restoreRow(
        store,
        "tracker",
        "job_id",
        jobId,
        before.tracker,
        TRACKER_COLUMNS,
      );
    // The report called a draft that was still to be rewritten ready. It
    // waits for that again, or Apply could take the outdated one. One
    // written or changed since stands.
    const { resume } = before;
    if (resume && (resume.state === "queued" || resume.state === "writing"))
      sql(`UPDATE resumes SET state = 'queued', error = ?
        WHERE job_id = ? AND state IN ('ready', 'queued') AND updated_at = ?`).run(
        resume.error ?? null,
        jobId,
        resume.updated_at ?? 0,
      );
    // A Profile edit leaves the resume of a sent job alone. This one is not
    // sent, so an edit made while the report stood reaches it now.
    if (
      before.profileRevision !== undefined &&
      before.profileRevision !== profileRevision(store) &&
      resumeOf(store, jobId)?.level !== "original"
    )
      invalidateProfileResumes(store, PROFILE_RESUME_STALE_REASON, [jobId]);
    const resumeWaits =
      resumeWas !== "queued" && resumeOf(store, jobId)?.state === "queued";
    // Last, once the row and its job stand as they did: a row that waits
    // again has its unanswered items open again, whichever report or other
    // change closed them, and Needs you decides which open item each joins.
    for (const fieldKey of waitingFields(store, id, before))
      needsYou.waitAgain(id, fieldKey);

    const report = SubmissionOutcomeRecordSchema.parse(JSON.parse(open.report));
    const at = new Date(
      Math.max(
        now.getTime(),
        Date.parse(report.attemptedAt),
        ...(report.verifiedAt ? [Date.parse(report.verifiedAt)] : []),
        ...report.evidence.map((entry) => Date.parse(entry.observedAt)),
      ),
    ).toISOString();
    const correction = SubmissionOutcomeRecordSchema.parse({
      ...report,
      id: `${report.id}_undone`,
      outcome: "not_submitted",
      verifiedAt: at,
      evidence: [
        {
          id: `${report.id}_undone`,
          kind: "operator_confirmation",
          observedAt: at,
          destination: report.evidence[0]!.destination,
          artifactRefId: null,
          summary: OWN_SEND_REPORT_UNDONE_SUMMARY,
        },
      ],
      retry: { eligible: false, blockReason: "policy_decision" },
    });
    sql(`UPDATE application_own_send_reports
      SET undone_at = ?, correction_json = ?, before_json = '{}' WHERE id = ?`).run(
      Date.parse(at),
      JSON.stringify(correction),
      open.journalId,
    );

    invalidateEmployerFits(store, job.company, id);
    const restored = sql("SELECT stage FROM jobs WHERE id = ?").get(jobId) as {
      stage: JobStage;
    };
    if (restored.stage !== job.stage)
      store.notify({
        cause: "stage",
        stages: [job.stage, restored.stage],
        ids: [jobId],
        searchId: null,
      });
    if (resumeWaits)
      store.notify({
        cause: "resume",
        stages: [restored.stage],
        ids: [jobId],
        searchId: null,
      });
    store.notify({
      cause: "application",
      deliveryChanged: true,
      stages: ["shortlisted", "resume", "applied"],
      ids: [jobId],
      searchId: null,
    });
    return { undone: true };
  });
}
