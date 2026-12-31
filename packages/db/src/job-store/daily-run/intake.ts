// Untouched Daily work paused before attempting solely because of a temporary site quota cooldown.
const DAILY_QUOTA_PAUSED_APPLICATION = `EXISTS (
  SELECT 1 FROM applications a
  WHERE a.job_id = j.id
    AND a.daily_run_owned = 1
    AND a.site_quota_paused = 1
    AND a.state = 'stopped'
    AND a.attempt = 0
    AND a.submitted_at IS NULL
    AND a.submission_outcome_json IS NULL
    AND a.disposition IS NULL
    AND a.posting_closed = 0
    AND a.person_send = 0
    AND a.review_refill = 0
    AND a.send_request IS NULL
    AND NOT EXISTS (SELECT 1 FROM application_details d WHERE d.application_id = a.id)
    AND NOT EXISTS (SELECT 1 FROM application_attempt_progress p WHERE p.application_id = a.id)
    AND NOT EXISTS (SELECT 1 FROM application_needs_you n WHERE n.application_id = a.id)
    AND NOT EXISTS (SELECT 1 FROM application_resume_archive r WHERE r.application_id = a.id)
    AND NOT EXISTS (SELECT 1 FROM application_origins o WHERE o.application_id = a.id)
) AND NOT EXISTS (
  SELECT 1 FROM tracker t
  WHERE t.job_id = j.id
    AND (
      t.archived_at IS NOT NULL
      OR t.applied_at IS NOT NULL
      OR t.status NOT IN ('applying', 'not_sent')
    )
)`;

// NULL ownership records a withdrawal. A manual shortlist has no owner row.
export const DAILY_INTAKE = `(
  (
    ((j.stage = 'found' AND own.job_id IS NULL)
      OR (j.stage = 'shortlisted' AND own.cycle_id IS NOT NULL))
    AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id = j.id)
  )
  OR (
    j.stage = 'shortlisted'
    AND (own.job_id IS NULL OR own.cycle_id IS NOT NULL)
    AND ${DAILY_QUOTA_PAUSED_APPLICATION}
  )
)`;
