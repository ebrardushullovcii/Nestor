// fit_stale: 0 = current/cached, 1 = ready to recheck (high priority),
// 2 = legacy deferred backlog, 3 = retired legacy scorer-stale (migrated to 0),
// 4 = view-deferred (profile/goals edit on found/hidden, employer-history
// change on found, or saved-answer edit) until viewed or picked by Daily,
// 5 = explicit user-requested fresh re-score (bypasses fingerprint reuse once).
export const READY_FOR_FIT = "(j.fit_score=-1 OR j.fit_stale IN (1,2,5))";

/**
 * Active or open applications whose job fit score must stay locked against
 * automatic background re-scoring so mid-lifecycle scores never drift.
 */
export const ACTIVE_OR_OPEN_APPLICATION = `EXISTS (
  SELECT 1 FROM applications a
  WHERE a.job_id = j.id
    AND (
      a.submitted_at IS NOT NULL
      OR a.state IN ('queued', 'running', 'submitting', 'needs_you', 'ready', 'submitted', 'uncertain')
    )
)`;

/**
 * Jobs past `found` (`shortlisted`, `resume`, `applied`) or holding an active
 * or open application are never marked `fit_stale` or re-scored in `fit_batch`.
 */
export const FIT_LOCKED_JOB = `(
  j.stage IN ('shortlisted', 'resume', 'applied')
  OR ${ACTIVE_OR_OPEN_APPLICATION}
)`;

/**
 * Unconditionally terminal outcomes on any stage (including `found`) that
 * must never trigger automatic background fit re-scoring:
 * - closed stage note
 * - submitted or posting-closed applications
 * - archived tracker rows
 */
export const ALWAYS_TERMINAL_FIT_OUTCOME = `(
  coalesce(j.stage_note, '') LIKE 'Closed:%'
  OR EXISTS (
    SELECT 1 FROM applications a
    WHERE a.job_id = j.id
      AND (
        a.submitted_at IS NOT NULL
        OR a.posting_closed = 1
        OR a.state = 'submitted'
      )
  )
  OR EXISTS (
    SELECT 1 FROM tracker t
    WHERE t.job_id = j.id
      AND t.archived_at IS NOT NULL
  )
)`;

/** Shared with getJobForFit. Explicit bulk re-scores stay in its queue. */
export const FIT_ELIGIBLE = `NOT ${FIT_LOCKED_JOB}
  AND j.hide_owner IS NOT 'closed_listing' AND ${READY_FOR_FIT}`;
