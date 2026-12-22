import {
  AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
  APPLICATION_NOT_SENT_BY_PERSON,
  APPLICATION_STATUS_WORDS,
  APPLICATION_STOP_REASONS,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  aiProviderAccessReasonFromMessage,
  applicationLaneValues,
  applicationReasonValues,
  emptyApplicationStatusCounts,
  isAiProviderAccessMessage,
  laneOfReason,
  type ApplicationLane,
  type ApplicationLaneStatus,
  type ApplicationReason,
  type ApplicationStatusCounts,
} from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";

import { RECEIPT_CHECK_PENDING } from "./application-schema";
import { applicationSendReviews } from "./application-send-review";
import type { Statements } from "./statements";

/**
 * The one rule for where an application stands.
 *
 * Every screen, count, filter and Assistant read asks this module. It is
 * worked out on read from stored facts and never stored: `application_status`
 * is a view built on each connection, so there is no copy to drift. It covers
 * jobs that have an application (a tracker row), never found or hidden jobs
 * without one.
 *
 * It reads recorded facts only and decides what screens say. It never decides
 * what Apply or the model may do: the predicates the worker claims by
 * (`HAS_APPLY_READY_RESUME` here, `CLAIMABLE_APPLICATION` in applications.ts)
 * are shared with it, not derived from it.
 */

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** Whether the profile's default resume level resolves to Aggressive. */
export const DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE = `(
  COALESCE((SELECT resume_application_mode FROM profile_settings WHERE id = 1), 'tailored_per_job') <> 'original_resume'
  AND COALESCE((SELECT tailoring_mode FROM profile_goals WHERE id = 1), 'balanced') = 'aggressive'
)`;

/**
 * An application (alias `a`, its job `j`) that keeps its questions or its
 * place in line until the person approves the Aggressive draft.
 */
export const APPLICATION_AWAITS_APPROVAL = `CASE WHEN a.state IN ('queued', 'needs_you') AND j.stage IN ('shortlisted', 'resume')
    THEN COALESCE((SELECT r.level='aggressive' AND (r.state<>'ready' OR r.approved_at IS NULL)
      FROM resumes r WHERE r.job_id=a.job_id), ${DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE})
    ELSE 0 END`;

/**
 * The worker's own test for a job (alias `j`) it may pick up: Apply takes a
 * ready resume from either Shortlisted tab, including Original.
 * Aggressive resumes are the explicit owner-directed exception: they require
 * personal approval of the exact outgoing draft before Apply can queue or send
 * them, and cannot bypass review through on-demand generation.
 * When `writeResumesOnShortlist` is off (0), a shortlisted job whose effective
 * level is Original, Light, or Tailored with no written resume yet (or a queued
 * one) is also claimable so Apply can verify the live posting first and
 * generate the resume on demand.
 */
export const HAS_APPLY_READY_RESUME = `j.stage IN ('shortlisted', 'resume') AND (
  EXISTS (
    SELECT 1 FROM resumes r
    WHERE r.job_id = j.id
      AND r.state = 'ready'
      AND (r.level <> 'aggressive' OR r.approved_at IS NOT NULL)
  )
  OR (
    COALESCE((SELECT write_resumes_on_shortlist FROM profile_settings WHERE id = 1), 1) = 0
    AND NOT EXISTS (
      SELECT 1 FROM resumes r
      WHERE r.job_id = j.id
        AND (
          r.level = 'aggressive'
          OR r.state = 'writing'
          OR (r.state = 'failed' AND r.recoverable_read = 0)
        )
    )
    AND (
      EXISTS (SELECT 1 FROM resumes r WHERE r.job_id = j.id AND r.level <> 'aggressive')
      OR NOT ${DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE}
    )
  )
  OR EXISTS (
    SELECT 1 FROM resumes r
    WHERE r.job_id = j.id
      AND r.state = 'failed'
      AND r.recoverable_read = 1
      AND r.level <> 'aggressive'
  )
)`;

// The worker stores a failed attempt even though the application is still
// waiting for its automatic retry. Project that same state on every read.
// Keep the stored attempt and older rows intact, including the original error.
export const APPLICATION_AWAITS_AI = `(a.state = 'failed' AND a.disposition IS NULL
  AND a.posting_closed = 0 AND a.submitted_at IS NULL
  AND COALESCE(json_extract(a.submission_outcome_json,'$.outcome'),'not_submitted') = 'not_submitted'
  AND _ai_access_wait(a.error))`;

/*
 * Where a reason can still only be read from the sentence a run recorded, the
 * matching lives here and nowhere else. A stored reason code replaces it later.
 */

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
const UNFILLED_DECLINED_READY = `(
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

/** Why a stopped application (alias `a`) stopped. */
const STOPPED_REASON = `CASE
  WHEN a.disposition = 'blocked' THEN 'blocked'
  WHEN a.error = ${quote(APPLICATION_NOT_SENT_BY_PERSON)} THEN 'reported_not_sent'
  WHEN a.error = ${quote(APPLICATION_STOP_REASONS.person)} THEN 'stopped_by_you'
  WHEN a.error = ${quote(APPLICATION_STOP_REASONS.assistant)} THEN 'stopped_by_assistant'
  WHEN a.error = ${quote(APPLICATION_STOP_REASONS.daily_run_stop)} THEN 'stopped_daily_run'
  WHEN a.error = ${quote(AGGRESSIVE_APPROVAL_REQUIRED_ERROR)} THEN 'approval_required'
  WHEN (a.site_quota_paused = 1 AND a.attempt = 0)
    OR a.error LIKE 'Paused by site application quota%' THEN 'paused_by_site_limit'
  WHEN a.error LIKE 'Paused by your per-employer pacing limit%' THEN 'paused_by_pacing'
  ELSE 'stopped' END`;

/** Why a failed application (alias `a`) that nothing will continue did not send. */
const FAILED_REASON = `CASE
  WHEN a.disposition = 'blocked' THEN 'blocked'
  WHEN a.error = ${quote(APPLICATION_NOT_SENT_BY_PERSON)} THEN 'reported_not_sent'
  WHEN _send_review(a.id, a.submission_outcome_id) = 'checked_not_sent' THEN 'checked_not_sent'
  ELSE 'failed' END`;

/**
 * An application (alias `a`) waits on an open Needs you item (alias `nt`,
 * linked by `n`): the item belongs to its current attempt, and the
 * application is paused on it. A sign-in, check or page step also holds an
 * application that is still queued or running; a question does not.
 * Answering continues each one, a failed one included.
 */
export const APPLICATION_WAITS_ON_ITEM = `n.attempt = a.attempt AND nt.resolved_at IS NULL
  AND (a.state IN ('needs_you', 'failed')
    OR (nt.kind <> 'question' AND a.state IN ('queued', 'running')))`;

const waitsOnItem = (parked: boolean) => `EXISTS (
  SELECT 1 FROM main.application_needs_you n JOIN main.needs_you nt ON nt.id = n.task_id
  WHERE n.application_id = a.id AND ${APPLICATION_WAITS_ON_ITEM}
    AND nt.parked_at IS ${parked ? "NOT NULL" : "NULL"})`;

/** What the first open, unparked item asks for: a page to finish first, then a sign-in, a check, a step, a question. */
const OPEN_ITEM_REASON = `COALESCE((
  SELECT CASE
    WHEN nt.blocked_url IS NOT NULL THEN 'own_browser'
    WHEN nt.kind IN ('captcha', 'mfa') THEN 'site_check'
    WHEN nt.kind = 'other' THEN 'page_step'
    ELSE nt.kind END
  FROM main.application_needs_you n JOIN main.needs_you nt ON nt.id = n.task_id
  WHERE n.application_id = a.id AND ${APPLICATION_WAITS_ON_ITEM} AND nt.parked_at IS NULL
  ORDER BY nt.blocked_url IS NULL,
    CASE nt.kind WHEN 'sign_in' THEN 0 WHEN 'captcha' THEN 1 WHEN 'mfa' THEN 2 WHEN 'other' THEN 3 ELSE 4 END,
    nt.id
  LIMIT 1), 'waiting_on_you')`;

/**
 * The rule. One reason per application, first match wins, for a tracker row
 * `t`, its job `j` and its application `a` (absent on a row with no Apply
 * run). The lane follows from the reason (`APPLICATION_STATUS_WORDS`).
 *
 * 1. Sent: a confirmed send, or the person says they applied.
 * 2. A send still open: Nestor is checking it or continuing an emailed code
 *    step (the person has nothing to do), or only the person can settle it.
 *    A send settled as not sent is over.
 * 3. Ended: the posting closed, Apply skipped it, or it was stopped. An older
 *    uncertain press on an attempt that has since stopped is history.
 * 4. Waiting on the person: an open, unparked question or step on this
 *    attempt; then the same, parked; then a resume to approve; then a filled
 *    form to send.
 * 5. Working: running, sending, or queued and claimable by the worker's own
 *    test. A queued row the worker cannot claim says what it waits for.
 * 6. Otherwise it did not send, with the reason.
 */
export const APPLICATION_REASON_SQL = `CASE
  WHEN a.state = 'submitted' OR t.status NOT IN ('applying', 'not_sent') THEN 'sent'
  WHEN a.id IS NULL THEN 'stopped'
  WHEN a.state = 'uncertain' THEN CASE
    WHEN ${RECEIPT_CHECK_PENDING} THEN 'checking_send'
    ELSE CASE _send_review(a.id, a.submission_outcome_id)
      WHEN 'email_code' THEN 'email_code'
      WHEN 'not_sent' THEN 'stopped'
      WHEN 'checked_not_sent' THEN 'checked_not_sent'
      ELSE 'check_send' END END
  WHEN a.posting_closed = 1 THEN 'closed'
  WHEN a.disposition = 'skipped' THEN 'skipped'
  WHEN a.state = 'stopped' THEN ${STOPPED_REASON}
  WHEN j.hide_owner IS 'closed_listing' THEN CASE WHEN a.state = 'failed' THEN ${FAILED_REASON} ELSE 'closed' END
  WHEN ${waitsOnItem(false)} THEN CASE WHEN a.disposition = 'blocked' THEN 'own_browser' ELSE ${OPEN_ITEM_REASON} END
  WHEN ${waitsOnItem(true)} THEN 'parked'
  WHEN a.state = 'needs_you' THEN CASE WHEN a.disposition = 'blocked' THEN 'own_browser' ELSE 'waiting_on_you' END
  WHEN a.state = 'queued' AND (${APPLICATION_AWAITS_APPROVAL}) THEN 'resume_approval'
  WHEN a.state = 'ready' THEN CASE
    WHEN a.disposition = 'blocked' THEN 'blocked'
    WHEN ${UNFILLED_DECLINED_READY} THEN 'declined'
    ELSE 'ready_to_send' END
  WHEN a.state = 'running' THEN 'filling'
  WHEN a.state = 'submitting' THEN 'sending'
  WHEN a.state = 'queued' THEN CASE
    WHEN a.error IS ${quote(NESTOR_REQUEST_REJECTED_MESSAGE)} THEN 'waiting_for_restart'
    WHEN ${HAS_APPLY_READY_RESUME} THEN 'queued'
    WHEN j.stage NOT IN ('shortlisted', 'resume') THEN 'left_shortlist'
    WHEN EXISTS (SELECT 1 FROM main.resumes r WHERE r.job_id = j.id AND r.state = 'failed') THEN 'resume_failed'
    ELSE 'writing_resume' END
  WHEN ${APPLICATION_AWAITS_AI} THEN 'ai_' || _ai_access_reason(a.error)
  WHEN a.state = 'failed' THEN ${FAILED_REASON}
  ELSE 'stopped'
END`;

const reasonsIn = (lanes: readonly ApplicationLane[]) =>
  applicationReasonValues
    .filter((reason) => lanes.includes(laneOfReason(reason)))
    .map(quote)
    .join(", ");

/** The lane of a reason expression, from the same table the screens word it by. */
export const laneOfReasonSql = (reason: string) =>
  `CASE ${reason} ${applicationReasonValues
    .map((value) => `WHEN ${quote(value)} THEN ${quote(laneOfReason(value))}`)
    .join(" ")} END`;

const LIVE_REASONS = reasonsIn(
  applicationLaneValues.filter((lane) => lane !== "sent" && lane !== "not_sent"),
);

/**
 * `application_status`: one row per job that has an application.
 *
 * - `job_id`, `application_id` (null on a row with no Apply run)
 * - `tracker_status`: the stored hiring stage, so a read of unsent rows
 *   (`'applying'`, `'not_sent'`) stays on the tracker's status index.
 * - `reason`, `lane`
 * - `archived`: the person archived it. Separate from the lane.
 * - `live`: not archived, not sent, and still going somewhere.
 *
 * Join it inside a query (`JOIN application_status s ON s.job_id = ...`) or
 * look one row up (`WHERE s.application_id = a.id`); SQLite folds it into the
 * outer query, so only the rows a query visits are worked out.
 */
export const APPLICATION_STATUS_VIEW = "application_status";

const VIEW_DDL = `CREATE TEMP VIEW IF NOT EXISTS ${APPLICATION_STATUS_VIEW} AS
SELECT job_id, application_id, tracker_status, archived, reason,
  ${laneOfReasonSql("reason")} AS lane,
  (archived = 0 AND reason IN (${LIVE_REASONS})) AS live
FROM (
  SELECT t.job_id AS job_id, a.id AS application_id, t.status AS tracker_status,
    (t.archived_at IS NOT NULL) AS archived,
    ${APPLICATION_REASON_SQL} AS reason
  FROM main.tracker t
  JOIN main.jobs j ON j.id = t.job_id
  LEFT JOIN main.applications a ON a.job_id = t.job_id
)`;

/** A live application (alias `a`): not archived, not sent, still going somewhere. */
export const APPLICATION_IS_LIVE = `EXISTS (
  SELECT 1 FROM ${APPLICATION_STATUS_VIEW} live_status
  WHERE live_status.application_id = a.id AND live_status.live)`;

/** An application (alias `a`) the person has not archived. */
export const APPLICATION_NOT_ARCHIVED = `NOT EXISTS (
  SELECT 1 FROM tracker archived_tracker
  WHERE archived_tracker.job_id = a.job_id AND archived_tracker.archived_at IS NOT NULL)`;

/**
 * A Needs you item (alias `t`) that still has someone waiting: one with no
 * application at all, a job site's own item, or one a live application waits
 * on. An item whose every application is archived, closed, skipped, stopped
 * or sent holds nothing up, so it is neither listed nor counted.
 */
export const NEEDS_YOU_ITEM_IS_OPEN_WORK = `(
  NOT EXISTS (SELECT 1 FROM application_needs_you n WHERE n.task_id = t.id)
  OR EXISTS (SELECT 1 FROM source_needs_you sn WHERE sn.task_id = t.id)
  OR EXISTS (SELECT 1 FROM application_needs_you n
    JOIN applications a ON a.id = n.application_id
    JOIN needs_you nt ON nt.id = n.task_id
    WHERE n.task_id = t.id AND ${APPLICATION_WAITS_ON_ITEM} AND ${APPLICATION_IS_LIVE})
)`;

/**
 * Builds the status view and its two readers on a connection. The send
 * ledger keeps its one derivation (`applicationSendReviews`); the rule asks
 * it through `_send_review` instead of each caller binding a list.
 */
export function registerApplicationStatus(db: DatabaseSync, sql: Statements) {
  db.function("_ai_access_wait", { deterministic: true }, (error) =>
    typeof error === "string" && isAiProviderAccessMessage(error) ? 1 : 0,
  );
  db.function("_ai_access_reason", { deterministic: true }, (error) =>
    typeof error === "string" && isAiProviderAccessMessage(error)
      ? (aiProviderAccessReasonFromMessage(error) ?? "unavailable")
      : null,
  );
  /**
   * What the ledger holds for an unsent application's sends:
   * - `uncertain`: a press with no settled outcome.
   * - `email_code`: the press turned out to be an emailed verification step.
   * - `checked_not_sent`: a receipt check on this row's own outcome found it
   *   was not sent.
   * - `not_sent`: settled as not sent.
   * - `sent`: a confirmed send the row does not show yet.
   * - null: no send on record.
   */
  db.function("_send_review", { deterministic: false }, (id, outcomeId) => {
    const review = applicationSendReviews(sql).get(Number(id));
    if (!review) return null;
    if (review.uncertainCount > 0) return "uncertain";
    const receipt = review.receipt;
    if (!receipt) return null;
    if (receipt.outcome === "submitted") return "sent";
    // Only an emailed code step is left out of the uncertain count.
    if (receipt.outcome === "outcome_uncertain") return "email_code";
    return receipt.id === outcomeId &&
      receipt.evidence.some((entry) => entry.receiptCheck)
      ? "checked_not_sent"
      : "not_sent";
  });
  db.exec(VIEW_DDL);
}

interface StatusRecord {
  job_id: number;
  application_id: number | null;
  reason: ApplicationReason;
  archived: number;
}

function toStatus(record: Pick<StatusRecord, "reason" | "archived">): ApplicationLaneStatus {
  // The words table is the contract: a reason it does not name is a defect
  // in the rule above, never a status to show.
  if (!(record.reason in APPLICATION_STATUS_WORDS))
    throw new Error(`Unknown application status reason: ${String(record.reason)}`);
  const lane = laneOfReason(record.reason);
  const archived = record.archived === 1;
  return {
    lane,
    reason: record.reason,
    archived,
    live: !archived && lane !== "sent" && lane !== "not_sent",
  };
}

/** A status from a `reason` and `archived` a query selected itself. */
export function applicationStatusFrom(
  reason: string,
  archived: number | boolean,
): ApplicationLaneStatus {
  return toStatus({
    reason: reason as ApplicationReason,
    archived: archived ? 1 : 0,
  });
}

/** The status of each of these jobs' applications; jobs without one are left out. */
export function readApplicationStatuses(
  sql: Statements,
  jobIds: readonly number[],
): Map<number, ApplicationLaneStatus> {
  const statuses = new Map<number, ApplicationLaneStatus>();
  if (!jobIds.length) return statuses;
  for (const record of sql(
    `SELECT s.job_id, s.application_id, s.reason, s.archived
     FROM ${APPLICATION_STATUS_VIEW} s
     WHERE s.job_id IN (SELECT value FROM json_each(?))`,
  ).all(JSON.stringify(jobIds)) as unknown as StatusRecord[])
    statuses.set(record.job_id, toStatus(record));
  return statuses;
}

/** One application's status, or null when it is not recorded. */
export function readApplicationStatus(
  sql: Statements,
  applicationId: number,
): ApplicationLaneStatus | null {
  const record = sql(
    `SELECT s.reason, s.archived FROM ${APPLICATION_STATUS_VIEW} s
     WHERE s.application_id = ?`,
  ).get(applicationId) as Pick<StatusRecord, "reason" | "archived"> | undefined;
  return record ? toStatus(record) : null;
}

/** A tracker status (alias column) that is not yet a sent stage. */
const UNSENT_TRACKER_STATUS = "('applying', 'not_sent')";

/**
 * Every count of applications by status, read once. Each number is named by
 * what it counts and is the size of a list a screen can open:
 * `lanes.unconfirmed` is the Unconfirmed filter's rows, `lanes.ready` the
 * Ready ones, and so on.
 *
 * Sent applications are counted from the tracker's own stage counters and
 * status index, so only unsent, unarchived rows are worked out: the read
 * stays as fast with thousands of sent or archived applications as with ten.
 */
export function readApplicationStatusCounts(
  sql: Statements,
): ApplicationStatusCounts {
  const counts = emptyApplicationStatusCounts();
  const { sent, sentInAll, archived } = sql(
    `SELECT
       (SELECT COALESCE(SUM(n), 0) FROM tracker_counts
        WHERE status NOT IN ${UNSENT_TRACKER_STATUS}) AS sent,
       (SELECT COUNT(*) FROM tracker
        WHERE status NOT IN ${UNSENT_TRACKER_STATUS}) AS sentInAll,
       (SELECT COUNT(*) FROM tracker WHERE archived_at IS NOT NULL) AS archived`,
  ).get() as { sent: number; sentInAll: number; archived: number };
  counts.lanes.sent = sent;
  counts.sentInAll = sentInAll;
  counts.archived = archived;
  if (sent) counts.reasons.sent = sent;
  for (const row of sql(
    `SELECT s.reason, COUNT(*) AS n FROM ${APPLICATION_STATUS_VIEW} s
     WHERE s.tracker_status IN ${UNSENT_TRACKER_STATUS} AND s.archived = 0
     GROUP BY s.reason`,
  ).all() as unknown as { reason: ApplicationReason; n: number }[]) {
    const { lane } = toStatus({ reason: row.reason, archived: 0 });
    counts.lanes[lane] += row.n;
    counts.reasons[row.reason] = (counts.reasons[row.reason] ?? 0) + row.n;
    // A sent application whose tracker row was never moved on still counts once.
    if (lane === "sent") counts.sentInAll += row.n;
  }
  return counts;
}

/** The jobs whose application is in one of these lanes, archived ones left out. */
export function jobIdsInLanes(
  sql: Statements,
  lanes: readonly ApplicationLane[],
): number[] {
  if (!lanes.length) return [];
  return (
    sql(
      `SELECT s.job_id FROM ${APPLICATION_STATUS_VIEW} s
       WHERE s.archived = 0 AND s.lane IN (SELECT value FROM json_each(?))
       ORDER BY s.job_id`,
    ).all(JSON.stringify(lanes)) as { job_id: number }[]
  ).map((row) => row.job_id);
}
