import {
  SubmissionOutcomeRecordSchema,
  type ApplicationRow,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { effectiveLedgerOutcomes, sentPostingRevision } from "./sent-postings";
import type { Statements } from "./statements";

export function isOwnApplicationAttemptLineage(
  row: Pick<ApplicationRow, "id" | "jobId" | "attempt">,
  outcome: Pick<
    SubmissionOutcomeRecord,
    "jobId" | "applicationRecordId" | "runId" | "resultId"
  >,
): boolean {
  if (
    outcome.jobId !== String(row.jobId) ||
    outcome.applicationRecordId !== `application_${row.id}` ||
    outcome.runId !== `application_run_${row.id}`
  ) {
    return false;
  }
  const match = /^application_(\d+)_attempt_(\d+)$/u.exec(outcome.resultId);
  if (!match) return false;
  const attempt = Number(match[2]);
  return (
    Number(match[1]) === row.id &&
    Number.isSafeInteger(attempt) &&
    attempt >= 0 &&
    attempt <= row.attempt
  );
}

export interface SendReview {
  id: number;
  /** The application's state: only an `uncertain` one is still open work. */
  state: string;
  receipt: SubmissionOutcomeRecord | null;
  others: SubmissionOutcomeRecord[];
  uncertainCount: number;
}

const REVIEW_STATES = "('stopped','failed','uncertain')";
export const REVIEWABLE_APPLICATION = `submitted_at IS NULL AND state IN ${REVIEW_STATES}`;

const REVIEW_TRIGGERS = ["send_keys", "send_outcomes", "applications"]
  .flatMap((table) =>
    ["insert", "delete", "update"].map((event) => {
      const action =
        table === "applications" && event === "update"
          ? `UPDATE OF id, rowid, _rowid_, oid, job_id, attempt, state, submitted_at,
              submission_outcome_id, submission_outcome_json ON main.applications
            WHEN OLD.state IN ${REVIEW_STATES} OR NEW.state IN ${REVIEW_STATES}
              OR OLD.id != NEW.id OR OLD.job_id != NEW.job_id
              OR OLD.submission_outcome_id IS NOT NEW.submission_outcome_id`
          : `${event} ON main.${table}`;
      return `DROP TRIGGER IF EXISTS temp.send_review_${table}_${event};
        CREATE TEMP TRIGGER send_review_${table}_${event}
          AFTER ${action} BEGIN
            UPDATE send_review_revision SET revision = total_changes()+1;
          END;`;
    }),
  )
  .join("\n");

/**
 * Updating the running form's journal changes sent posting URLs, but cannot
 * change which presses need review. Track just the review inputs. As with
 * sentPostingRevision, TEMP writes roll back and data_version covers peers.
 * Installed with the schema, never on first read: the status rule reads the
 * reviews from inside a running query, where nothing may be created.
 */
export const SEND_REVIEW_REVISION_SCHEMA = `
  CREATE TEMP TABLE IF NOT EXISTS send_review_revision (revision INTEGER NOT NULL);
  DELETE FROM temp.send_review_revision;
  INSERT INTO temp.send_review_revision VALUES (total_changes()+1);
  ${REVIEW_TRIGGERS}
`;

function reviewRevision(sql: Statements) {
  // Raw ledger readers without store schema tracking always read through.
  if (
    sentPostingRevision(sql) === undefined ||
    !sql(`SELECT 1 FROM sqlite_temp_master WHERE type='trigger'
      AND name='send_review_applications_update'`).get()
  )
    return undefined;
  return String(
    sql(`SELECT revision || ':' || data_version AS version
    FROM temp.send_review_revision, pragma_data_version`).get()!.version,
  );
}

const cache = new WeakMap<
  Statements,
  {
    version: string;
    reviews: Map<number, SendReview>;
  }
>();

/**
 * Stop and Close describe the work, not the outcome of a previous press.
 * Read one current revision per key, including Undo. The row is a fallback
 * for sends without ledger records, never a second vote for a stale revision.
 * Keep this projection separate from the queue and recovery state machines.
 */
export function applicationSendReviews(sql: Statements) {
  const version = reviewRevision(sql);
  const cached = cache.get(sql);
  if (cached && cached.version === version) return cached.reviews;

  const rows = sql(`SELECT id, job_id AS jobId, attempt, state,
      CASE WHEN json_valid(submission_outcome_json) THEN submission_outcome_json END AS receipt
    FROM applications WHERE ${REVIEWABLE_APPLICATION}`).all() as Array<{
    id: number;
    jobId: number;
    attempt: number;
    state: string;
    receipt: string | null;
  }>;
  const byJob = new Map(rows.map((row) => [String(row.jobId), row]));
  const receipts = new Map<number, Map<string, SubmissionOutcomeRecord>>();
  for (const entry of rows.length ? effectiveLedgerOutcomes(sql) : []) {
    const row = byJob.get(entry.jobId);
    if (!row) continue;
    const parsed = SubmissionOutcomeRecordSchema.safeParse(
      JSON.parse(entry.value),
    );
    if (!parsed.success || !isOwnApplicationAttemptLineage(row, parsed.data))
      continue;
    const sends =
      receipts.get(row.id) ?? new Map<string, SubmissionOutcomeRecord>();
    sends.set(parsed.data.idempotencyKey, parsed.data);
    receipts.set(row.id, sends);
  }
  const reviews = new Map<number, SendReview>();
  for (const row of rows) {
    const sends =
      receipts.get(row.id) ?? new Map<string, SubmissionOutcomeRecord>();
    const saved = row.receipt
      ? SubmissionOutcomeRecordSchema.safeParse(JSON.parse(row.receipt)).data
      : undefined;
    if (saved && !sends.has(saved.idempotencyKey))
      sends.set(saved.idempotencyKey, saved);
    const all = [...sends.values()].sort((a, b) =>
      b.attemptedAt.localeCompare(a.attemptedAt),
    );
    const uncertain = all.filter(
      (r) =>
        r.outcome === "outcome_uncertain" &&
        r.browserAction?.reason !== "awaiting_email_verification",
    );
    const confirmed = all.find((r) => r.outcome === "submitted");
    const current = saved && sends.get(saved.idempotencyKey);
    const receipt = confirmed ?? uncertain[0] ?? current ?? all[0] ?? null;
    // Interrupted legacy sends can have a state but no receipt at all.
    const uncertainCount = confirmed
      ? 0
      : uncertain.length || Number(row.state === "uncertain" && !receipt);
    if (receipt || uncertainCount)
      reviews.set(row.id, {
        id: row.id,
        state: row.state,
        receipt,
        uncertainCount,
        others: all.filter((r) => r !== receipt),
      });
  }
  if (version !== undefined) cache.set(sql, { version, reviews });
  return reviews;
}

/**
 * One action per application, even when several presses need checking.
 * Only applications still waiting on their send's outcome (`uncertain`) are
 * open work: a stopped or failed one was settled as work, and asking about it
 * again made Needs you count sends Home and Applications' Unconfirmed filter
 * no longer did (6 against 3). Its uncertain press stays in its send history
 * and in duplicate checks; only the prompt goes.
 */
export function reviewQueue(sql: Statements) {
  const reviews = applicationSendReviews(sql);
  if (!reviews.size) return "[]";
  // Keep the original uncertainty for deduplication and the send history.
  // Only the person's work queue waits for the automatic check to finish.
  const pending = new Set(
    sql("SELECT application_id FROM application_receipt_checks WHERE interruption IS NULL")
      .all()
      .map((row) => Number(row.application_id)),
  );
  const ids = [...reviews.values()]
    .filter(
      (review) =>
        review.state === "uncertain" &&
        review.uncertainCount > 0 &&
        !pending.has(review.id),
    )
    .map((review) => review.id);
  return JSON.stringify(ids);
}

export const IN_SEND_REVIEW = `a.id IN (SELECT value FROM json_each(?))
  AND NOT EXISTS (SELECT 1 FROM tracker t WHERE t.job_id=a.job_id AND t.archived_at IS NOT NULL)`;

const DECLINED_TEXT_SQL = (expr: string) =>
  `(lower(trim(coalesce(${expr}, ''))) LIKE 'did not apply%' OR lower(trim(coalesce(${expr}, ''))) LIKE 'the model finished without sending%')`;

const HAS_FILLED_REVIEW_SQL = `(
  d.execution_json IS NOT NULL
  AND d.review_json IS NOT NULL
  AND (
    json_array_length(d.review_json, '$.answers') > 0
    OR json_array_length(d.review_json, '$.attachments') > 0
    OR json_extract(d.review_json, '$.letter') IS NOT NULL
    OR json_extract(d.review_json, '$.intermediateSaved')
  )
)`;

/**
 * Legacy blank runs that declined to apply before `state = 'stopped'` was
 * saved directly. Legitimate ready preparations with no form answers on the
 * listing page (such as an email-only application whose draft is ready in
 * webmail) have no error and no decline narrative, so they stay actionable.
 */
export const UNFILLED_DECLINED_READY_SQL = `(
  a.state = 'ready'
  AND a.submission_outcome_json IS NULL
  AND (
    ${DECLINED_TEXT_SQL("a.error")}
    OR (
      NOT EXISTS (
        SELECT 1 FROM application_details d
        WHERE d.application_id = a.id AND ${HAS_FILLED_REVIEW_SQL}
      )
      AND (
        trim(coalesce(a.error, '')) <> ''
        OR EXISTS (
          SELECT 1 FROM application_details d
          WHERE d.application_id = a.id
            AND d.review_json IS NOT NULL
            AND d.execution_json IS NOT NULL
            AND (
              ${DECLINED_TEXT_SQL("json_extract(d.execution_json, '$.detail')")}
              OR ${DECLINED_TEXT_SQL("json_extract(d.execution_json, '$.summary')")}
            )
        )
      )
    )
  )
)`;

/**
 * Ready applications that actually wait on the person to review or send:
 * excludes closed, disposed, archived, and legacy declined blank runs so
 * Needs you counts, Workbench lists, Home, and Applications always agree.
 */
export const ACTIONABLE_READY_APPLICATION = `(
  a.state = 'ready'
  AND a.posting_closed = 0
  AND a.disposition IS NULL
  AND NOT EXISTS (SELECT 1 FROM tracker t WHERE t.job_id = a.job_id AND t.archived_at IS NOT NULL)
  AND NOT ${UNFILLED_DECLINED_READY_SQL}
)`;
