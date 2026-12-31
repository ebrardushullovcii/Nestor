import {
  AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
  APPLICATION_NOT_SENT_BY_PERSON,
  APPLICATION_STOP_REASONS,
  APPLY_ENDED_WITHOUT_REASON,
  applicationReasonValues,
  laneOfReason,
  legacyResumePostingResult,
  type ApplicationReason,
  type ShortlistStatus,
} from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";

import { APPLICATION_AWAITS_AI, APPLICATION_REASON_SQL } from "./status";
import { STOPPED_WITHOUT_RECORDED_REASON } from "./application-row-sql";
import {
  APPLICATION_AWAITS_APPROVAL,
  DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE,
  HAS_APPLY_READY_RESUME,
} from "./apply-readiness";

export {
  APPLICATION_AWAITS_AI,
  APPLICATION_AWAITS_APPROVAL,
  DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE,
  HAS_APPLY_READY_RESUME,
};

/** A shortlisted/approved job with a written resume in `ready` state (can be approved). */
export const HAS_WRITTEN_READY_RESUME = `j.stage IN ('shortlisted', 'resume') AND EXISTS (
  SELECT 1 FROM resumes r WHERE r.job_id = j.id AND r.state = 'ready'
)`;

/** Written ready resume predicate (kept as an alias for callers expecting written readiness). */
export const HAS_READY_RESUME = HAS_WRITTEN_READY_RESUME;

/** A stop the person or their assistant made is an ordinary cancellation. */
const PERSON_STOP_REASONS_SQL = Object.values(APPLICATION_STOP_REASONS)
  .map((reason) => `'${reason.replaceAll("'", "''")}'`)
  .join(", ");

/**
 * A previously stopped/skipped application whose job the person explicitly
 * re-approved or returned to Shortlisted with an apply-ready draft.
 * Never overrides submitted, closed, or uncertain-send records.
 */
export const REAPPROVED_AFTER_STOP = `(
  (a.state = 'stopped' OR (a.state = 'failed' AND (
    a.disposition IS NOT NULL OR a.error IS '${APPLICATION_NOT_SENT_BY_PERSON}'
  )))
  AND a.submitted_at IS NULL AND a.posting_closed = 0
  AND COALESCE(json_extract(a.submission_outcome_json, '$.outcome'), 'not_submitted') <> 'outcome_uncertain'
  AND EXISTS (
    SELECT 1 FROM resumes r WHERE r.job_id = j.id AND r.state = 'ready'
      AND (r.approved_at > a.updated_at OR (
        j.stage_at > a.updated_at AND (
          (j.stage = 'resume' AND r.approved_at IS NOT NULL)
          OR (j.stage = 'shortlisted' AND r.level <> 'aggressive')
        )
      ))
  )
)`;

/**
 * A bulk choice can start a new application, retry an ordinary failure or
 * cancellation, or re-queue a previously stopped/skipped job the person later
 * re-approved. Un-reapproved declines and legacy stops are retried by name.
 */
export const CAN_QUEUE_BULK_APPLICATION = `NOT EXISTS (
  SELECT 1 FROM tracker t WHERE t.job_id = j.id AND t.archived_at IS NOT NULL
) AND NOT EXISTS (
  SELECT 1 FROM applications a WHERE a.job_id = j.id AND NOT (
    ${REAPPROVED_AFTER_STOP}
    OR (
      a.submitted_at IS NULL AND a.disposition IS NULL AND a.posting_closed = 0
      AND COALESCE(json_extract(a.submission_outcome_json, '$.outcome'), 'not_submitted') <> 'outcome_uncertain'
      AND ((a.state = 'failed' AND NOT ${APPLICATION_AWAITS_AI}) OR (a.state = 'stopped'
        AND (
          (a.site_quota_paused = 1 AND a.attempt = 0)
          OR COALESCE(trim(a.error), '') IN (
            '', '${STOPPED_WITHOUT_RECORDED_REASON}', '${APPLICATION_NOT_SENT_BY_PERSON}', '${AGGRESSIVE_APPROVAL_REQUIRED_ERROR}',
            '${APPLY_ENDED_WITHOUT_REASON}', ${PERSON_STOP_REASONS_SQL}
          )
        )))
    )
  ))`;

export function registerShortlistReads(db: DatabaseSync) {
  // Use the same stored message decoder as the detail pane for old rows.
  db.function("_legacy_resume_category", { deterministic: true }, (error) =>
    typeof error === "string"
      ? (legacyResumePostingResult(error)?.category ?? null)
      : null,
  );
}

/** The person wrote or shortlisted a newer Aggressive draft than the application's last word. */
const AGGRESSIVE_DRAFT_IS_NEWER = `(r.state = 'ready' AND r.level = 'aggressive' AND r.approved_at IS NULL
  AND (r.updated_at > a.updated_at OR j.stage_at > a.updated_at))`;

/** An attempt that ended without sending: the resume often leads instead. */
function shortlistStatusWhenNotSent(reason: ApplicationReason): string | null {
  if (reason === "closed") return "'closed'";
  // Apply cannot take this one up from Shortlisted: it leads on its own.
  if (reason === "nothing_open") return "'stopped'";
  // Each of these waits on the resume, which names what to do.
  if (
    reason === "approval_required" ||
    reason === "resume_failed" ||
    reason === "left_shortlist"
  )
    return null;
  if (reason === "reported_not_sent")
    return `CASE WHEN ${REAPPROVED_AFTER_STOP} THEN 'resume_ready'
          WHEN NOT ${AGGRESSIVE_DRAFT_IS_NEWER} THEN 'not_sent' END`;
  if (reason === "failed" || reason === "checked_not_sent")
    return `CASE WHEN ${REAPPROVED_AFTER_STOP} THEN 'resume_ready' ELSE 'apply_failed' END`;
  return `CASE WHEN ${REAPPROVED_AFTER_STOP} THEN 'resume_ready' ELSE '~ended' END`;
}

/**
 * What a job's application says about its place in Shortlisted, read from
 * its status (status.ts): the work under way shows before the resume's own
 * state. `~ended` marks an application that ended without sending, which
 * shows as stopped only after the resume has had its say; null leaves the
 * row to its resume.
 */
function shortlistStatusOfApplication(
  reason: ApplicationReason,
): string | null {
  switch (laneOfReason(reason)) {
    case "sent":
      return null;
    case "working":
      if (reason === "checking_send" || reason === "email_code")
        return "'checking_receipt'";
      if (reason.startsWith("ai_")) return "'apply_paused'";
      // Its resume is still being written: the row says so.
      return reason === "writing_resume" ? null : "'applying'";
    case "unconfirmed":
      return "'uncertain'";
    case "needs_you":
    case "parked":
      return "'needs_you'";
    case "awaiting_approval":
      return "CASE WHEN r.state = 'ready' THEN 'needs_approval' END";
    case "ready":
      return "'ready'";
    case "not_sent":
      return shortlistStatusWhenNotSent(reason);
  }
}

/**
 * No application of this job is in play: it has none, or the person
 * archived it. An archived application shows in the Archived view and
 * nowhere else, so Shortlisted reads the job by its resume. The job stays
 * where it is. A posting Apply found closed is the exception: archiving the
 * application does not reopen it, so the job still says so.
 */
const NO_APPLICATION_IN_PLAY =
  "(t.job_id IS NULL OR (t.archived_at IS NOT NULL AND a.posting_closed IS NOT 1))";

/** What the application says, from its `reason` (an SQL expression; null when none is in play). */
const applicationHalf = (reason: string) => `CASE ${reason}
  ${applicationReasonValues
    .flatMap((value) => {
      const status = shortlistStatusOfApplication(value);
      return status ? [`WHEN '${value}' THEN ${status}`] : [];
    })
    .join("\n  ")}
END`;

const resumeHalf = (applicationEnded: boolean) => `CASE
  WHEN r.state = 'failed' AND r.recoverable_read = 1 THEN 'unverified'
  WHEN r.state = 'failed' AND json_extract(r.posting_result_json, '$.failure.kind') = 'ai_access' THEN 'ai_access'
  WHEN r.state = 'failed' THEN COALESCE(
    CASE WHEN r.posting_result_json IS NULL THEN _legacy_resume_category(r.error)
      ELSE json_extract(r.posting_result_json, '$.category') END, 'write_failed')
  WHEN r.state = 'writing' THEN 'writing'
  ${applicationEnded ? `WHEN NOT ${AGGRESSIVE_DRAFT_IS_NEWER} THEN 'stopped'` : ""}
  WHEN r.state = 'ready' AND r.level = 'aggressive' AND r.approved_at IS NULL THEN 'needs_approval'
  WHEN j.stage = 'resume' AND r.state = 'ready' AND r.approved_at IS NOT NULL AND ${NO_APPLICATION_IN_PLAY} THEN 'approved_ready'
  WHEN r.state = 'ready' THEN 'resume_ready'
  WHEN r.error IS NOT NULL THEN 'paused'
  WHEN COALESCE((SELECT write_resumes_on_shortlist FROM profile_settings WHERE id = 1), 1) = 0 THEN 'on_demand'
  ELSE 'waiting'
END`;

const APPLICATION_SHORTLIST_STATUSES = [
  "applying",
  "checking_receipt",
  "apply_paused",
  "uncertain",
  "needs_you",
  "needs_approval",
  "ready",
  "closed",
  "resume_ready",
  "not_sent",
  "apply_failed",
  "stopped",
] as const satisfies readonly ShortlistStatus[];

/**
 * A Shortlisted job's status from its application's `reason` (an SQL
 * expression, null when no application is in play), for a job `j`, its
 * resume `r`, its application `a` and its tracker row `t`. A reader that
 * already holds the reason hands it over, so the rule is not asked twice.
 */
export const shortlistStatusOf = (
  reason: string,
) => `CASE ${applicationHalf(reason)}
  ${APPLICATION_SHORTLIST_STATUSES.map((status) => `WHEN '${status}' THEN '${status}'`).join(" ")}
  WHEN '~ended' THEN ${resumeHalf(true)}
  ELSE ${resumeHalf(false)}
END`;

/**
 * A Shortlisted job's status, for a job `j`, its resume `r`, its application
 * `a` and its tracker row `t` (each LEFT JOINed; a query that selects this
 * joins all four). Each application and resume is unique by job id. The
 * application's status is worked out once per row, by the one rule. The
 * action to apply is separate: some failed applications and interrupted
 * reads can be retried.
 */
export const SHORTLIST_STATUS = shortlistStatusOf(
  `CASE WHEN ${NO_APPLICATION_IN_PLAY} THEN NULL ELSE ${APPLICATION_REASON_SQL} END`,
);

/** The joins `SHORTLIST_STATUS` reads, for a job row aliased `job`. */
export const shortlistStatusJoins = (
  job: string,
) => `LEFT JOIN resumes r ON r.job_id = ${job}.id
  LEFT JOIN applications a ON a.job_id = ${job}.id
  LEFT JOIN tracker t ON t.job_id = ${job}.id`;

export const CAN_APPLY_TO_SELECTION = `(${HAS_APPLY_READY_RESUME}) AND ${CAN_QUEUE_BULK_APPLICATION}`;

/**
 * What a press on "Apply to all" takes now, for a job `j`: one Apply can
 * take, at an employer no open Needs you item holds back. The employer test
 * is Apply's own, asked through `_employer_holds_apply`
 * (employer-needs-you.ts), and reads its rows again only after a write. A
 * count of these and the list it opens are the same jobs, and a bulk Apply
 * that skips employers that need you queues exactly them.
 */
export const APPLY_TAKES_NOW = `(${CAN_APPLY_TO_SELECTION})
  AND NOT _employer_holds_apply(j.id, j.company,
    (SELECT total_changes() || ':' || data_version FROM pragma_data_version))`;

export function shortlistCondition(status: ShortlistStatus) {
  if (status === "can_apply")
    return { clause: CAN_APPLY_TO_SELECTION, params: [] };
  if (status === "apply_now") return { clause: APPLY_TAKES_NOW, params: [] };
  return {
    clause: `EXISTS (SELECT 1 FROM jobs s
      ${shortlistStatusJoins("s")}
      WHERE s.id = j.id AND s.stage IN ('shortlisted','resume') AND (${SHORTLIST_STATUS}) = ?)`,
    params: [status],
  };
}
