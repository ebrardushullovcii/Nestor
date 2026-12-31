import {
  AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
  APPLICATION_NOT_SENT_BY_PERSON,
  APPLICATION_STATUS_WORDS,
  APPLICATION_STOP_REASONS,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  aiProviderAccessReasonFromMessage,
  applicationLaneValues,
  applicationReasonValues,
  applyWaitOf,
  emptyApplicationStatusCounts,
  isAiProviderAccessMessage,
  laneOfReason,
  type ApplicationLane,
  type ApplicationLaneStatus,
  type ApplicationReason,
  type ApplicationStatusCounts,
} from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";

import {
  applicationSendReviews,
  applicationSendReviewsAt,
  ledgerConfirmsSend,
  type SendReview,
} from "../sends/application-send-review";
import type { Statements } from "../shared/statements";
import {
  SEND_REVIEW_STATES_SQL,
  SEND_REVIEW_VERSION_SQL,
} from "../sends/send-review-sql";
import { RECEIPT_CHECK_PENDING } from "./application-row-sql";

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

/**
 * The worker's own test for a waiting application (alias `a`) it may take up
 * again without an answer: the watcher saw its page is no longer held by the
 * person, so the next run re-enters it (`CLAIMABLE_APPLICATION` in
 * applications.ts reads this very text).
 */
export const ACCESS_RETRY_IS_READY = `a.id IN (SELECT application_id FROM application_details WHERE access_recheck=2)`;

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

/** The characters JavaScript's own trim takes off, by code point. */
const WHITE_SPACE = [
  9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198,
  8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279,
].join(", ");

/**
 * A recorded sentence without the white space around it, line breaks
 * included. SQLite's own trim takes off spaces only.
 */
const sentence = (expr: string) =>
  `trim(coalesce(${expr}, ''), char(${WHITE_SPACE}))`;

const DECLINED_TEXT_SQL = (expr: string) =>
  `(lower(${sentence(expr)}) LIKE 'did not apply%' OR lower(${sentence(expr)}) LIKE 'the model finished without sending%')`;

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
        ${sentence("a.error")} <> ''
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
 * What the send ledger holds for the sends of an application (alias `a`);
 * `registerApplicationStatus` names the answers. The ledger's version is read
 * once per query and handed over, so a read of many applications checks it
 * once instead of once per row.
 */
const SEND_REVIEW = `_send_review(a.id, a.submission_outcome_id, ${SEND_REVIEW_VERSION_SQL})`;

/**
 * The states whose sends the ledger reviews, for an application `a` with no
 * confirmed send on its own row.
 */
const LEDGER_REVIEWS_APPLICATION = `a.submitted_at IS NULL AND a.state IN ${SEND_REVIEW_STATES_SQL}`;

/**
 * What makes an application sent, for a tracker row `t` and its application
 * `a`: its own confirmed send; a hiring stage on the tracker (a send put it
 * there, or the person's own word did); or a confirmed send that so far only
 * the ledger holds, because a check or a confirmation email settled it after
 * the attempt had stopped, failed or been left unsure. The rule lists these
 * and `WAITING_APPLICATION_IS_LIVE` denies the same list. Each test is true
 * or false, never null, so the list can be denied.
 */
const SENT = [
  "a.state IS 'submitted'",
  "t.status NOT IN ('applying', 'not_sent')",
  `(${LEDGER_REVIEWS_APPLICATION} AND ${SEND_REVIEW} IS 'sent')`,
] as const;

/**
 * The sentence a run recorded (alias `a`), without the stray space or line
 * break around it that an earlier build could leave. Each reason below reads
 * it this way, as Apply's own test for a bulk retry does
 * (`CAN_QUEUE_BULK_APPLICATION`), so a status never differs from the action
 * beside it over a trailing space.
 */
const RECORDED_SENTENCE = sentence("a.error");

/** Why a stopped application (alias `a`) stopped. */
const STOPPED_REASON = `CASE
  WHEN a.disposition = 'blocked' THEN 'blocked'
  WHEN ${RECORDED_SENTENCE} = ${quote(APPLICATION_NOT_SENT_BY_PERSON)} THEN 'reported_not_sent'
  WHEN ${RECORDED_SENTENCE} = ${quote(APPLICATION_STOP_REASONS.person)} THEN 'stopped_by_you'
  WHEN ${RECORDED_SENTENCE} = ${quote(APPLICATION_STOP_REASONS.assistant)} THEN 'stopped_by_assistant'
  WHEN ${RECORDED_SENTENCE} = ${quote(APPLICATION_STOP_REASONS.daily_run_stop)} THEN 'stopped_daily_run'
  WHEN ${RECORDED_SENTENCE} = ${quote(AGGRESSIVE_APPROVAL_REQUIRED_ERROR)} THEN 'approval_required'
  WHEN (a.site_quota_paused = 1 AND a.attempt = 0)
    OR ${RECORDED_SENTENCE} LIKE 'Paused by site application quota%' THEN 'paused_by_site_limit'
  WHEN ${RECORDED_SENTENCE} LIKE 'Paused by your per-employer pacing limit%' THEN 'paused_by_pacing'
  ELSE 'stopped' END`;

/** Why a failed application (alias `a`) that nothing will continue did not send. */
const FAILED_REASON = `CASE
  WHEN a.disposition = 'blocked' THEN 'blocked'
  WHEN ${RECORDED_SENTENCE} = ${quote(APPLICATION_NOT_SENT_BY_PERSON)} THEN 'reported_not_sent'
  WHEN ${SEND_REVIEW} = 'checked_not_sent' THEN 'checked_not_sent'
  ELSE 'failed' END`;

/**
 * An application (alias `a`) waits on an open Needs you item (alias `item`,
 * linked by `n`): the item belongs to its current attempt, and the
 * application is paused on it. A sign-in, check or page step also holds an
 * application that is still queued or running; a question does not.
 * Answering continues each one, a failed one included.
 */
const applicationWaitsOnItem = (
  item: string,
) => `n.attempt = a.attempt AND ${item}.resolved_at IS NULL
  AND (a.state IN ('needs_you', 'failed')
    OR (${item}.kind <> 'question' AND a.state IN ('queued', 'running')))`;

const APPLICATION_WAITS_ON_ITEM = applicationWaitsOnItem("nt");

// Only a state that can wait on an item looks for one.
const waitsOnItem = (
  parked: boolean,
) => `(a.state IN ('needs_you', 'failed', 'queued', 'running') AND EXISTS (
  SELECT 1 FROM main.application_needs_you n JOIN main.needs_you nt ON nt.id = n.task_id
  WHERE n.application_id = a.id AND ${APPLICATION_WAITS_ON_ITEM}
    AND nt.parked_at IS ${parked ? "NOT NULL" : "NULL"}))`;

/** What the first open, unparked item asks for: a page to finish first, then a sign-in, a check, a step, a question. */
const OPEN_ITEM_REASON = `(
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
  LIMIT 1)`;

/**
 * What ends an application before the rule asks who it waits on, in order,
 * for an application `a` and its job `j`: the posting closed, Apply skipped
 * it, it was stopped, or the listing was closed. An attempt that had already
 * failed or declined when its listing closed keeps its own reason: that is
 * what ended it. The rule lists these
 * clauses and `WAITING_APPLICATION_IS_LIVE` denies the same list, so "ended"
 * means one thing in both. Each test is `IS`, never `=`, so it is true or
 * false and can be denied.
 */
const ENDED_FIRST = [
  { when: "a.posting_closed IS 1", reason: "'closed'" },
  { when: "a.disposition IS 'skipped'", reason: "'skipped'" },
  { when: "a.state IS 'stopped'", reason: STOPPED_REASON },
  {
    when: "j.hide_owner IS 'closed_listing'",
    reason: `CASE WHEN a.state = 'failed' THEN ${FAILED_REASON}
      WHEN ${UNFILLED_DECLINED_READY} THEN 'declined' ELSE 'closed' END`,
  },
] as const;

/**
 * The rule. One reason per application, first match wins, for a tracker row
 * `t`, its job `j` and its application `a` (absent on a row with no Apply
 * run). The lane follows from the reason (`APPLICATION_STATUS_WORDS`).
 *
 * 1. Sent: a confirmed send, on the row or in the send ledger, or the person
 *    says they applied.
 * 2. A send still open: Nestor is checking it or continuing an emailed code
 *    step (the person has nothing to do), or only the person can settle it.
 *    A send settled as not sent is over.
 * 3. Ended: the posting closed, Apply skipped it, or it was stopped. An older
 *    uncertain press on an attempt that has since stopped is history.
 * 4. Waiting on the person: an open, unparked question or step on this
 *    attempt; then the same, parked; then a resume to approve; then a filled
 *    form to send. An application that says it waits on the person with no
 *    item open on this attempt is not waiting on anyone: the worker takes it
 *    up again if its own test says so, and otherwise it did not send.
 * 5. Working: running, sending, or queued and claimable by the worker's own
 *    test. A queued row the worker cannot claim says what it waits for.
 * 6. Otherwise it did not send, with the reason.
 */
export const APPLICATION_REASON_SQL = `CASE
  WHEN ${SENT.join(" OR ")} THEN 'sent'
  WHEN a.id IS NULL THEN 'stopped'
  WHEN a.state = 'uncertain' THEN CASE
    WHEN ${RECEIPT_CHECK_PENDING} THEN 'checking_send'
    ELSE CASE ${SEND_REVIEW}
      WHEN 'email_code' THEN 'email_code'
      WHEN 'not_sent' THEN 'stopped'
      WHEN 'checked_not_sent' THEN 'checked_not_sent'
      ELSE 'check_send' END END
  ${ENDED_FIRST.map((clause) => `WHEN ${clause.when} THEN ${clause.reason}`).join("\n  ")}
  WHEN ${waitsOnItem(false)} THEN CASE WHEN a.disposition = 'blocked' THEN 'own_browser' ELSE ${OPEN_ITEM_REASON} END
  WHEN ${waitsOnItem(true)} THEN 'parked'
  WHEN a.state = 'needs_you' THEN CASE
    WHEN ${ACCESS_RETRY_IS_READY} AND ${HAS_APPLY_READY_RESUME} THEN 'queued'
    WHEN a.disposition = 'blocked' THEN 'blocked'
    ELSE 'nothing_open' END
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

/** The reasons of these lanes, as a quoted SQL list. */
export const reasonsOfLanes = (lanes: readonly ApplicationLane[]) =>
  applicationReasonValues
    .filter((reason) => lanes.includes(laneOfReason(reason)))
    .map(quote)
    .join(", ");

/** The lane of a reason expression, from the same table the screens word it by. */
export const laneOfReasonSql = (reason: string) =>
  `CASE ${reason} ${applicationReasonValues
    .map((value) => `WHEN ${quote(value)} THEN ${quote(laneOfReason(value))}`)
    .join(" ")} END`;

const LIVE_LANES = applicationLaneValues.filter(
  (lane) => lane !== "sent" && lane !== "not_sent",
);

const LIVE_REASONS = reasonsOfLanes(LIVE_LANES);

/**
 * A status row (alias given) that is live in one of these lanes, or whose
 * posting Apply found closed. An archived application is not live. A closed
 * posting stays closed though: that is about the job, and archiving its
 * application must not offer to apply there again. The reason is asked for
 * once, so the rule is worked out once for the row however many reasons it
 * is held to.
 */
const openOrClosed = (alias: string, lanes: readonly ApplicationLane[]) =>
  `CASE ${alias}.reason WHEN 'closed' THEN 1 ${applicationReasonValues
    .filter((reason) => lanes.includes(laneOfReason(reason)))
    .map((reason) => `WHEN ${quote(reason)} THEN ${alias}.archived = 0`)
    .join(" ")} ELSE 0 END`;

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

/**
 * The only status rows (alias `s`) that can be live or working: not yet at a
 * sent stage and not archived. A range of the tracker's status index, so a
 * read of live work never visits sent or archived applications.
 */
export const UNSENT_UNARCHIVED_STATUS = `s.tracker_status IN ('applying', 'not_sent') AND s.archived = 0`;

/**
 * An application (alias `a`) that waits on a Needs you item is live: the
 * person has not archived it, it is not sent, and none of the rule's earlier
 * clauses ended it.
 *
 * Only for an application already known to wait on an item
 * (`applicationWaitsOnItem`). For those the rule's answer is "needs you" or
 * "parked" unless an earlier clause applies, so this is exactly `live`,
 * read from a few columns: a Needs you list asks it for every item and
 * every application behind it.
 */
const WAITING_APPLICATION_IS_LIVE = `EXISTS (
  SELECT 1 FROM main.tracker t JOIN main.jobs j ON j.id = t.job_id
  WHERE t.job_id = a.job_id AND t.archived_at IS NULL
    AND NOT (${SENT.join(" OR ")})
    AND NOT (${ENDED_FIRST.map((clause) => clause.when).join(" OR ")}))`;

/**
 * The stored state each of these lanes can only come from (the rule above):
 * a filled form to send is always `ready`, a send to settle always
 * `uncertain`, and Apply's own work is one of five. A read of one lane
 * narrows to these by index before it asks the rule.
 */
const STATES_OF_LANE = {
  ready: ["ready"],
  unconfirmed: ["uncertain"],
  working: ["queued", "running", "submitting", "uncertain", "failed"],
} as const satisfies Partial<Record<ApplicationLane, readonly string[]>>;

/**
 * The one working row outside those states: a waiting application the
 * worker is about to take up again (the rule's "queued" for it).
 */
const WAITING_BUT_CLAIMABLE = `(a.state = 'needs_you' AND ${ACCESS_RETRY_IS_READY})`;

const statesOfLane = (lane: keyof typeof STATES_OF_LANE) =>
  STATES_OF_LANE[lane].map(quote).join(", ");

/**
 * An application (alias `a`) that is live in one of the two lanes Needs you
 * lists beside its cards.
 */
export function applicationIsLiveInLane(lane: "ready" | "unconfirmed"): string {
  return `(a.state IN (${statesOfLane(lane)}) AND EXISTS (
    SELECT 1 FROM ${APPLICATION_STATUS_VIEW} lane_status
    WHERE lane_status.application_id = a.id AND lane_status.archived = 0
      AND lane_status.reason IN (${reasonsOfLanes([lane])})))`;
}

/**
 * An application (alias `a`) Apply may be working on. Not the answer, only
 * the states it can come from: a read of Apply's work tests this first and
 * asks the rule for the few rows left.
 */
export const APPLICATION_MAY_BE_WORKING = `(a.state IN (${statesOfLane("working")}) OR ${WAITING_BUT_CLAIMABLE})`;

/**
 * The reasons Activity lists and counts as Apply's work: everything in the
 * working lane except an application whose resume is still to be written.
 * That one waits on the resume writer, whose own row shows the work.
 */
export const APPLY_WORK_REASONS = applicationReasonValues
  .filter(
    (reason) =>
      laneOfReason(reason) === "working" && applyWaitOf(reason) !== "resume",
  )
  .map(quote)
  .join(", ");

/** An application (alias `a`) the person has not archived. */
export const APPLICATION_NOT_ARCHIVED = `NOT EXISTS (
  SELECT 1 FROM tracker archived_tracker
  WHERE archived_tracker.job_id = a.job_id AND archived_tracker.archived_at IS NOT NULL)`;

/**
 * A job (alias `j`) whose application is still in play, or whose posting
 * Apply found closed: Shortlisted shows that work instead of offering to
 * start on the same posting again.
 */
export const JOB_HAS_OPEN_OR_CLOSED_APPLICATION = `EXISTS (
  SELECT 1 FROM ${APPLICATION_STATUS_VIEW} job_status
  WHERE job_status.job_id = j.id AND ${openOrClosed("job_status", LIVE_LANES)})`;

/**
 * A status row (alias `s`) whose application is with Apply: live in any
 * lane but "awaiting approval" (that one is the person's to review, not
 * Apply's to carry), or its posting was found closed.
 */
export const STATUS_IS_WITH_APPLY = openOrClosed(
  "s",
  LIVE_LANES.filter((lane) => lane !== "awaiting_approval"),
);

/**
 * A live application (alias `a`) waits on a Needs you item (alias `item`)
 * through its link (alias `n`). This is "holding up": the one test for which
 * applications an item lists, counts and continues when it is answered.
 */
export const liveApplicationWaitsOnItem = (item: string) =>
  `(${applicationWaitsOnItem(item)} AND ${WAITING_APPLICATION_IS_LIVE})`;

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
    WHERE n.task_id = t.id AND ${liveApplicationWaitsOnItem("nt")})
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
  db.function(
    "_send_review",
    { deterministic: false },
    (id, outcomeId, version) => {
      const review = applicationSendReviewsAt(sql, version).get(Number(id));
      if (!review) return null;
      if (review.uncertainCount > 0) return "uncertain";
      const receipt = review.receipt;
      if (!receipt) return null;
      if (ledgerConfirmsSend(review)) return "sent";
      // Only an emailed code step is left out of the uncertain count.
      if (receipt.outcome === "outcome_uncertain") return "email_code";
      return receipt.id === outcomeId &&
        receipt.evidence.some((entry) => entry.receiptCheck)
        ? "checked_not_sent"
        : "not_sent";
    },
  );
  db.exec(VIEW_DDL);
}

interface StatusRecord {
  job_id: number;
  application_id: number | null;
  reason: ApplicationReason;
  archived: number;
}

function toStatus(
  record: Pick<StatusRecord, "reason" | "archived">,
): ApplicationLaneStatus {
  // The words table is the contract: a reason it does not name is a defect
  // in the rule above, never a status to show.
  if (!(record.reason in APPLICATION_STATUS_WORDS))
    throw new Error(
      `Unknown application status reason: ${String(record.reason)}`,
    );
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

/** A tracker status (alias column) that is not yet a sent stage. */
const UNSENT_TRACKER_STATUS = "('applying', 'not_sent')";

const confirmedByLedger = new WeakMap<
  ReadonlyMap<number, SendReview>,
  readonly number[]
>();

/**
 * The applications whose confirmed send only the ledger holds, by the
 * ledger's own review: the same answer `_send_review` gives the rule.
 */
function applicationsTheLedgerConfirms(sql: Statements): readonly number[] {
  const reviews = applicationSendReviews(sql);
  let ids = confirmedByLedger.get(reviews);
  if (!ids) {
    ids = [...reviews.values()]
      .filter(ledgerConfirmsSend)
      .map((review) => review.id);
    confirmedByLedger.set(reviews, ids);
  }
  return ids;
}

/**
 * Every sent application, archived ones included: the "sent in all" Home
 * and the sidebar both show. Counted from the tracker's status index, plus
 * the sends the rule calls sent while the tracker row has not moved on: a
 * confirmed send on the row (an import from an earlier workspace can leave
 * one), and one that only the ledger holds yet.
 */
export function countSentInAll(sql: Statements): number {
  const { n } = sql(
    `SELECT
       (SELECT COUNT(*) FROM tracker WHERE status NOT IN ${UNSENT_TRACKER_STATUS})
       + (SELECT COUNT(*) FROM applications a JOIN tracker t ON t.job_id = a.job_id
          WHERE a.state = 'submitted' AND t.status IN ${UNSENT_TRACKER_STATUS}) AS n`,
  ).get() as { n: number };
  const confirmed = applicationsTheLedgerConfirms(sql);
  if (!confirmed.length) return n;
  return (
    n +
    (
      sql(
        `SELECT COUNT(*) AS n FROM applications a JOIN tracker t ON t.job_id = a.job_id
         WHERE a.id IN (SELECT value FROM json_each(?))
           AND ${LEDGER_REVIEWS_APPLICATION} AND t.status IN ${UNSENT_TRACKER_STATUS}`,
      ).get(JSON.stringify(confirmed)) as { n: number }
    ).n
  );
}

/**
 * How many applications stand in each lane, and for each reason, read once.
 * Each number is named by what it counts and is the size of a list a screen
 * can open: `lanes.unconfirmed` is the Unconfirmed filter's rows,
 * `lanes.ready` the Ready ones, and so on.
 *
 * Sent applications are counted from the tracker's own stage counters, so
 * only unsent, unarchived rows are worked out: the read stays as fast with
 * thousands of sent or archived applications as with ten.
 */
export function readApplicationLaneCounts(
  sql: Statements,
): Omit<ApplicationStatusCounts, "sentInAll"> {
  const empty = emptyApplicationStatusCounts();
  const counts = {
    lanes: empty.lanes,
    reasons: empty.reasons,
    archived: empty.archived,
  };
  const { sent, archived } = sql(
    `SELECT
       (SELECT COALESCE(SUM(n), 0) FROM tracker_counts
        WHERE status NOT IN ${UNSENT_TRACKER_STATUS}) AS sent,
       (SELECT COUNT(*) FROM tracker WHERE archived_at IS NOT NULL) AS archived`,
  ).get() as { sent: number; archived: number };
  counts.lanes.sent = sent;
  counts.archived = archived;
  if (sent) counts.reasons.sent = sent;
  for (const row of sql(
    `SELECT s.reason, COUNT(*) AS n FROM ${APPLICATION_STATUS_VIEW} s
     WHERE ${UNSENT_UNARCHIVED_STATUS}
     GROUP BY s.reason`,
  ).all() as unknown as { reason: ApplicationReason; n: number }[]) {
    const { lane } = toStatus({ reason: row.reason, archived: 0 });
    counts.lanes[lane] += row.n;
    counts.reasons[row.reason] = (counts.reasons[row.reason] ?? 0) + row.n;
  }
  return counts;
}

/** Every count of applications by status: the lanes, and "sent in all". */
export function readApplicationStatusCounts(
  sql: Statements,
): ApplicationStatusCounts {
  return { ...readApplicationLaneCounts(sql), sentInAll: countSentInAll(sql) };
}

/**
 * The filled forms to send and the sends only the person can settle: the two
 * lanes Needs you lists beside its cards, counted by the same test its two
 * lists read (`applicationIsLiveInLane`).
 */
export function countApplicationActions(sql: Statements): {
  ready: number;
  unconfirmed: number;
} {
  return sql(
    `SELECT
       (SELECT COUNT(*) FROM applications a WHERE ${applicationIsLiveInLane("ready")}) AS ready,
       (SELECT COUNT(*) FROM applications a WHERE ${applicationIsLiveInLane("unconfirmed")}) AS unconfirmed`,
  ).get() as { ready: number; unconfirmed: number };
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
