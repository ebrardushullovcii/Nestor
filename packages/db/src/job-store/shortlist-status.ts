import {
  AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
  APPLICATION_NOT_SENT_BY_PERSON,
  APPLICATION_STOP_REASONS,
  APPLY_ENDED_WITHOUT_REASON,
  isAiProviderAccessMessage,
  legacyResumePostingResult,
  type ShortlistStatus,
} from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";

import { RECEIPT_CHECK_PENDING, STOPPED_WITHOUT_RECORDED_REASON } from "./application-schema";

/** A shortlisted/approved job with a written resume in `ready` state (can be approved). */
export const HAS_WRITTEN_READY_RESUME = `j.stage IN ('shortlisted', 'resume') AND EXISTS (
  SELECT 1 FROM resumes r WHERE r.job_id = j.id AND r.state = 'ready'
)`;

/** Whether the profile's default resume level resolves to Aggressive. */
export const DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE = `(
  COALESCE((SELECT resume_application_mode FROM profile_settings WHERE id = 1), 'tailored_per_job') <> 'original_resume'
  AND COALESCE((SELECT tailoring_mode FROM profile_goals WHERE id = 1), 'balanced') = 'aggressive'
)`;

/** Keep the same next step across Applications, Needs you and the application reader. */
export const APPLICATION_AWAITS_APPROVAL = `CASE WHEN a.state IN ('queued', 'needs_you') AND j.stage IN ('shortlisted', 'resume')
    THEN COALESCE((SELECT r.level='aggressive' AND (r.state<>'ready' OR r.approved_at IS NULL)
      FROM resumes r WHERE r.job_id=a.job_id), ${DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE})
    ELSE 0 END`;

/**
 * Apply takes a ready resume from either Shortlisted tab, including Original.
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

/** Written ready resume predicate (kept as an alias for callers expecting written readiness). */
export const HAS_READY_RESUME = HAS_WRITTEN_READY_RESUME;

// The worker stores a failed attempt even though the application is still
// waiting for its automatic retry. Project that same state on every read.
// Keep the stored attempt and older rows intact, including the original error.
export const APPLICATION_AWAITS_AI = `(a.state = 'failed' AND a.disposition IS NULL
  AND a.posting_closed = 0 AND a.submitted_at IS NULL
  AND COALESCE(json_extract(a.submission_outcome_json,'$.outcome'),'not_submitted') = 'not_submitted'
  AND _ai_access_wait(a.error))`;

// While Apply is handling a posting, Shortlisted shows that work instead
// of offering to start another read of the same posting.
export const APPLICATION_IN_PROGRESS_OR_CLOSED = `(a.posting_closed=1 OR a.state IN ('queued','running','submitting','uncertain','ready','needs_you')
  OR ${APPLICATION_AWAITS_AI})`;

/**
 * Shortlisted (`stage = 'shortlisted'`) jobs already handed off to Apply
 * (queued, running, submitting, held in Needs you, ready to send, waiting on
 * AI access, awaiting a receipt check / uncertain send, or closed), excluding
 * unapproved Aggressive resumes that still require the person's review.
 */
export const APPLICATION_HANDLING_SHORTLISTED_JOB = `(${APPLICATION_IN_PROGRESS_OR_CLOSED}
  OR (a.state = 'failed' AND a.disposition = 'blocked'))
  AND NOT (a.posting_closed = 0 AND (${APPLICATION_AWAITS_APPROVAL}))`;

/** A stop the person or their assistant made is an ordinary cancellation. */
const PERSON_STOP_REASONS_SQL = Object.values(APPLICATION_STOP_REASONS)
  .map((reason) => `'${reason.replaceAll("'", "''")}'`)
  .join(", ");

/**
 * A previously stopped/skipped application whose job the person explicitly
 * re-approved (or moved back to Approved with an approved resume) afterward.
 * Never overrides submitted, closed, or uncertain-send records.
 */
const REAPPROVED_AFTER_STOP = `(
  a.state = 'stopped'
  AND a.submitted_at IS NULL
  AND a.posting_closed = 0
  AND COALESCE(json_extract(a.submission_outcome_json, '$.outcome'), 'not_submitted') <> 'outcome_uncertain'
  AND EXISTS (
    SELECT 1 FROM resumes r
    WHERE r.job_id = j.id
      AND r.state = 'ready'
      AND r.approved_at IS NOT NULL
      AND (r.approved_at > a.updated_at OR (j.stage = 'resume' AND j.stage_at > a.updated_at))
  )
)`;

/**
 * A bulk choice can start a new application, retry an ordinary failure or
 * cancellation, or re-queue a previously stopped/skipped job the person later
 * re-approved. Un-reapproved declines and legacy stops are retried by name.
 */
export const CAN_QUEUE_BULK_APPLICATION = `NOT EXISTS (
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
  db.function("_ai_access_wait", { deterministic: true }, (error) =>
    typeof error === "string" && isAiProviderAccessMessage(error) ? 1 : 0,
  );
  // Use the same stored message decoder as the detail pane for old rows.
  db.function("_legacy_resume_category", { deterministic: true }, (error) =>
    typeof error === "string" ? legacyResumePostingResult(error)?.category ?? null : null,
  );
}

// Each application and resume is unique by job id. Show an active application
// before the last posting read, just as Shortlisted does. The action to apply
// is separate: some failed applications and interrupted reads can be retried.
export const SHORTLIST_STATUS = `CASE
  WHEN a.posting_closed = 1 THEN 'closed'
  WHEN a.state IN ('queued', 'needs_you') AND r.state = 'ready' AND r.level = 'aggressive'
    AND r.approved_at IS NULL THEN 'needs_approval'
  WHEN a.state IN ('queued', 'running', 'submitting') THEN 'applying'
  WHEN ${RECEIPT_CHECK_PENDING} THEN 'checking_receipt'
  WHEN a.state IN ('needs_you', 'ready', 'uncertain') THEN a.state
  WHEN ${APPLICATION_AWAITS_AI} THEN 'apply_paused'
  WHEN a.state IN ('failed', 'stopped') AND a.error = '${APPLICATION_NOT_SENT_BY_PERSON}'
    AND NOT (r.state = 'ready' AND r.level = 'aggressive' AND r.approved_at IS NULL
      AND (r.updated_at > a.updated_at OR j.stage_at > a.updated_at))
    THEN 'not_sent'
  WHEN a.state = 'failed' AND a.disposition IS NULL AND a.submitted_at IS NULL THEN 'apply_failed'
  WHEN r.state = 'failed' AND r.recoverable_read = 1 THEN 'unverified'
  WHEN r.state = 'failed' AND json_extract(r.posting_result_json, '$.failure.kind') = 'ai_access' THEN 'ai_access'
  WHEN r.state = 'failed' THEN COALESCE(
    CASE WHEN r.posting_result_json IS NULL THEN _legacy_resume_category(r.error)
      ELSE json_extract(r.posting_result_json, '$.category') END, 'write_failed')
  WHEN r.state = 'writing' THEN 'writing'
  WHEN (a.disposition IS NOT NULL
    OR (a.state = 'stopped' AND COALESCE(trim(a.error), '') <> '${AGGRESSIVE_APPROVAL_REQUIRED_ERROR}'))
    AND NOT (r.state = 'ready' AND r.level = 'aggressive' AND r.approved_at IS NULL
      AND (r.updated_at > a.updated_at OR j.stage_at > a.updated_at))
    AND NOT (a.state = 'stopped' AND a.submitted_at IS NULL AND a.posting_closed = 0
      AND COALESCE(json_extract(a.submission_outcome_json, '$.outcome'), 'not_submitted') <> 'outcome_uncertain'
      AND r.state = 'ready' AND r.approved_at IS NOT NULL
      AND (r.approved_at > a.updated_at OR (j.stage = 'resume' AND j.stage_at > a.updated_at)))
    THEN 'stopped'
  WHEN r.state = 'ready' AND r.level = 'aggressive' AND r.approved_at IS NULL THEN 'needs_approval'
  WHEN j.stage = 'resume' AND r.state = 'ready' AND r.approved_at IS NOT NULL AND a.id IS NULL THEN 'approved_ready'
  WHEN r.state = 'ready' THEN 'resume_ready'
  WHEN r.error IS NOT NULL THEN 'paused'
  WHEN COALESCE((SELECT write_resumes_on_shortlist FROM profile_settings WHERE id = 1), 1) = 0 THEN 'on_demand'
  ELSE 'waiting'
END`;

export const CAN_APPLY_TO_SELECTION = `(${HAS_APPLY_READY_RESUME}) AND ${CAN_QUEUE_BULK_APPLICATION}`;

export function shortlistCondition(status: ShortlistStatus) {
  if (status === "can_apply") return { clause: CAN_APPLY_TO_SELECTION, params: [] };
  return {
    clause: `EXISTS (SELECT 1 FROM jobs s
      LEFT JOIN resumes r ON r.job_id = s.id
      LEFT JOIN applications a ON a.job_id = s.id
      WHERE s.id = j.id AND s.stage IN ('shortlisted','resume') AND (${SHORTLIST_STATUS}) = ?)`,
    params: [status],
  };
}
