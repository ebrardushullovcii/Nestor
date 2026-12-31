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
