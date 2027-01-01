export const RECONCILE_CLOSED_JOBS_SQL = `
-- 2. Legacy closed-posting jobs still in shortlisted/resume (via posting_closed,
-- closed stage_note, or closed-posting error without a submitted application).
-- Matches job-store.ts closeFoundUrls convention (stage='hidden', hide_owner='closed_listing').
UPDATE jobs
SET closed_from_stage = CASE
      WHEN stage IN ('found', 'shortlisted', 'resume') THEN stage
      ELSE closed_from_stage
    END,
    stage = 'hidden',
    hide_owner = 'closed_listing',
    stage_at = CAST(unixepoch('subsec') * 1000 AS INTEGER),
    stage_note = CASE
      WHEN stage_note LIKE 'Closed:%' THEN stage_note
      ELSE 'Closed: this vacancy is no longer accepting applications.'
    END
WHERE stage IN ('shortlisted', 'resume')
  AND (hide_owner IS NULL OR hide_owner = 'closed_listing')
  AND NOT EXISTS (
    SELECT 1 FROM applications submitted_app
    WHERE submitted_app.job_id = jobs.id
      AND submitted_app.submitted_at IS NOT NULL
  )
  AND (
    EXISTS (
      SELECT 1 FROM applications a
      WHERE a.job_id = jobs.id
        AND a.submitted_at IS NULL
        AND (jobs.verified_open_at IS NULL OR a.updated_at > jobs.verified_open_at)
        AND (
          a.posting_closed = 1
          OR a.error LIKE 'The posting is closed:%'
        )
    )
    OR stage_note LIKE 'Closed:%'
    OR EXISTS (
      SELECT 1 FROM resumes r
      WHERE r.job_id = jobs.id
        AND r.state = 'failed'
        AND (jobs.verified_open_at IS NULL OR r.updated_at > jobs.verified_open_at)
        AND r.error LIKE '%The posting is closed:%'
    )
  );
`;

export const RECONCILE_STALE_RESUMES_SQL = `
-- 11. Clear stale resumes.state = 'failed' rows for jobs that are already stage = 'applied'
-- without losing any saved draft/PDF/approval data.
UPDATE resumes
SET state = 'ready',
    error = NULL,
    posting_result_json = NULL,
    updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE state = 'failed'
  AND EXISTS (
    SELECT 1 FROM jobs j
    WHERE j.id = resumes.job_id
      AND j.stage = 'applied'
  )
  AND (
    draft_json IS NOT NULL
    OR pdf_path IS NOT NULL
    OR approved_at IS NOT NULL
    OR previous_json IS NOT NULL
    OR level = 'original'
  );

DELETE FROM resumes
WHERE state = 'failed'
  AND draft_json IS NULL
  AND pdf_path IS NULL
  AND approved_at IS NULL
  AND previous_json IS NULL
  AND level <> 'original'
  AND EXISTS (
    SELECT 1 FROM jobs j
    WHERE j.id = resumes.job_id
      AND j.stage = 'applied'
  );
`;

export const RECONCILE_LEGACY_SCORER_STALE_FIT_SQL = `
-- 12. Clear legacy scorer-stale (fit_stale = 3) rows back to cached (fit_stale = 0),
-- preserving cached fit_score/fit_summary/fit_json and leaving fit_stale = 1, 2, 4 intact.
UPDATE jobs
SET fit_stale = 0
WHERE stage IN ('found', 'hidden', 'shortlisted', 'resume', 'applied')
  AND fit_stale = 3;

-- 13. Clear stuck fit_stale flags on rows past 'found' (shortlisted/resume/applied)
-- or holding an active/open application so mid-lifecycle fit scores never drift.
UPDATE jobs
SET fit_stale = 0
WHERE stage IN ('shortlisted', 'resume', 'applied')
  AND fit_stale <> 0;

UPDATE jobs
SET fit_stale = 0
WHERE id IN (
    SELECT a.job_id FROM applications a
    WHERE a.submitted_at IS NOT NULL
      OR a.state IN ('queued', 'running', 'submitting', 'needs_you', 'ready', 'submitted', 'uncertain')
  )
  AND fit_stale <> 0;
`;
