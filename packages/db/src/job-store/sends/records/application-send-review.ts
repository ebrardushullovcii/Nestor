import {
  SubmissionOutcomeRecordSchema,
  type ApplicationRow,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { Statements } from "../../shared/statements";

import { effectiveLedgerOutcomes } from "../ledger/effective-ledger-outcomes";
import { sentPostingRevision } from "../ledger/send-ledger-revisions";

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

/**
 * The ledger holds a confirmed send for this application, so no press of
 * its is left unsure: it is sent, whatever its row still says.
 */
export const ledgerConfirmsSend = (review: SendReview) =>
  review.uncertainCount === 0 && review.receipt?.outcome === "submitted";

/**
 * The states whose sends the ledger reviews (application-send-review.ts): an
 * application that stopped, failed or was left unsure of a send. Kept here
 * for the same reason as the version above.
 */
export const SEND_REVIEW_STATES_SQL = "('stopped','failed','uncertain')";

const REVIEW_STATES = SEND_REVIEW_STATES_SQL;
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
    sql(`SELECT ${SEND_REVIEW_VERSION_SQL} AS version`).get()!.version,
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
 * The reviews at a version the running query has already read
 * (`SEND_REVIEW_VERSION_SQL`): a query that asks row by row reads the
 * version once and hands it over, instead of checking it for every row.
 */
export function applicationSendReviewsAt(sql: Statements, version: unknown) {
  const cached = cache.get(sql);
  return cached && cached.version === version
    ? cached.reviews
    : applicationSendReviews(sql);
}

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
 * The version of the send reviews (application-send-review.ts) as one SQL
 * value: its revision table, plus what another connection committed. Kept in
 * this leaf file so the reviews and the status rule, which import each
 * other's neighbours, read the very same expression.
 */
export const SEND_REVIEW_VERSION_SQL = `(SELECT revision || ':' || data_version
  FROM temp.send_review_revision, pragma_data_version)`;
