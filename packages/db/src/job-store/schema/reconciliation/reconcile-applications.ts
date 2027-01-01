import { STOPPED_WITHOUT_RECORDED_REASON } from "../../status/application-row-sql";
import { revisedSubmittedRecord } from "../migrations/dedupe-triggers";

/**
 * Idempotent startup reconciliation for pre-fix rows that contradict current
 * invariants. Runs inside `openJobStore`'s `BEGIN IMMEDIATE` transaction after
 * all tables, added columns, and triggers exist, and skips brand-new/empty tables
 * so normal opens stay fast while existing databases reconcile completely.
 */
export const RECONCILE_APPLICATIONS_SQL = `
-- 1. Legacy declined applications stuck in 'ready' without sends/filled forms.
UPDATE applications
SET state = 'stopped',
    updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE state = 'ready'
  AND submitted_at IS NULL
  AND submission_outcome_id IS NULL
  AND submission_outcome_json IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM application_attempt_progress p
    WHERE p.application_id = applications.id
      AND p.attempt = applications.attempt
      AND json_valid(p.progress_json)
      AND COALESCE(json_array_length(p.progress_json, '$.sends'), 0) > 0
  )
  AND (
    error LIKE '%Did not apply:%'
    OR (
      error LIKE 'The model finished without sending:%'
      AND NOT EXISTS (
        SELECT 1 FROM application_details d
        WHERE d.application_id = applications.id
          AND d.attempt = applications.attempt
          AND d.review_json IS NOT NULL
          AND json_valid(d.review_json)
          AND (
            COALESCE(json_array_length(d.review_json, '$.answers'), 0) > 0
            OR COALESCE(json_array_length(d.review_json, '$.attachments'), 0) > 0
            OR json_extract(d.review_json, '$.letter') IS NOT NULL
            OR COALESCE(json_extract(d.review_json, '$.intermediateSaved'), 0) != 0
          )
      )
    )
  );
`;

export const RECONCILE_TRACKER_NOT_SENT_SQL = `
-- 4. Legacy tracker rows for never-sent stopped, failed, closed, or skipped applications
-- (including rows previously moved to 'withdrawn' with applied_at IS NULL or 'failed' left in 'applying').
UPDATE tracker
SET status = 'not_sent',
    status_at = COALESCE(
      (SELECT a.updated_at FROM applications a WHERE a.job_id = tracker.job_id),
      status_at
    )
WHERE status IN ('applying', 'withdrawn')
  AND applied_at IS NULL
  AND EXISTS (
    SELECT 1 FROM applications a
    WHERE a.job_id = tracker.job_id
      AND a.submitted_at IS NULL
      AND (
        (a.state = 'failed' AND a.disposition IS NULL)
        OR a.state = 'stopped'
        OR a.posting_closed = 1
        OR a.disposition = 'skipped'
      )
  );
`;

export const RECONCILE_APP_ERRORS_AND_ASSETS_SQL = `
-- 7. Backfill legacy failed and stopped applications that were recorded with a NULL or blank error.
-- Never touch needs_you rows (needs_you keeps error = NULL).
UPDATE applications
SET error = 'Application stopped with an unrecorded error before completion.'
WHERE state = 'failed'
  AND (error IS NULL OR trim(error) = '');

UPDATE applications
SET error = CASE
      WHEN posting_closed = 1 THEN 'Closed: this vacancy is no longer accepting applications.'
      ELSE '${STOPPED_WITHOUT_RECORDED_REASON}'
    END
WHERE state = 'stopped'
  AND (error IS NULL OR trim(error) = '');

-- 9. Backfill resume_pdf_assets rows for submitted applications that recorded a resume artifact.
INSERT OR IGNORE INTO resume_pdf_assets (job_id, path, approved_at, sha256)
SELECT
  a.job_id,
  json_extract(d.resume_artifact_json, '$.filePath'),
  COALESCE(
    CASE
      WHEN NULLIF(trim(json_extract(d.resume_artifact_json, '$.approvedAt')), '') IS NOT NULL
      THEN CAST(unixepoch(json_extract(d.resume_artifact_json, '$.approvedAt'), 'subsec') * 1000 AS INTEGER)
    END,
    r.approved_at,
    a.submitted_at,
    a.updated_at
  ),
  json_extract(d.resume_artifact_json, '$.sha256')
FROM applications a
JOIN application_details d ON d.application_id = a.id
LEFT JOIN resumes r ON r.job_id = a.job_id
WHERE a.state = 'submitted'
  AND COALESCE(
    CASE WHEN json_valid(a.submission_outcome_json)
      THEN json_extract(a.submission_outcome_json, '$.resultId')
    END,
    'application_' || a.id || '_attempt_' || d.attempt
  ) = 'application_' || a.id || '_attempt_' || d.attempt
  AND json_valid(d.resume_artifact_json)
  AND NULLIF(trim(json_extract(d.resume_artifact_json, '$.filePath')), '') IS NOT NULL
  AND NULLIF(trim(json_extract(d.resume_artifact_json, '$.sha256')), '') IS NOT NULL;
`;

export const RECONCILE_SEND_OUTCOMES_SQL = `
-- 8a. Deduplicate exact same-preflight duplicate 'submitted' rows in send_outcomes,
-- keeping the earliest/most complete verified row and repointing references first.
WITH ranked_submitted AS (
  SELECT
    id,
    job_id,
    value,
    COALESCE(
      NULLIF(json_extract(value, '$.preflightId'), ''),
      NULLIF(json_extract(value, '$.idempotencyKey'), '')
    ) AS grp_key,
    ROW_NUMBER() OVER (
      PARTITION BY
        job_id,
        COALESCE(
          NULLIF(json_extract(value, '$.preflightId'), ''),
          NULLIF(json_extract(value, '$.idempotencyKey'), '')
        )
      ORDER BY
        CASE WHEN NULLIF(trim(json_extract(value, '$.verifiedAt')), '') IS NOT NULL THEN 0 ELSE 1 END ASC,
        CASE WHEN COALESCE(json_array_length(value, '$.evidence'), 0) > 0 THEN 0 ELSE 1 END ASC,
        COALESCE(json_extract(value, '$.verifiedAt'), json_extract(value, '$.attemptedAt'), '') ASC,
        COALESCE(json_array_length(value, '$.evidence'), 0) DESC,
        id ASC
    ) AS rn
  FROM send_outcomes
  WHERE json_valid(value)
    AND json_extract(value, '$.outcome') = 'submitted'
    AND NOT ${revisedSubmittedRecord("send_outcomes")}
    AND COALESCE(
      NULLIF(json_extract(value, '$.preflightId'), ''),
      NULLIF(json_extract(value, '$.idempotencyKey'), '')
    ) IS NOT NULL
),
losers AS (
  SELECT l.id AS loser_id, w.id AS winner_id, w.value AS winner_value
  FROM ranked_submitted l
  JOIN ranked_submitted w
    ON w.job_id = l.job_id
   AND w.grp_key = l.grp_key
   AND w.rn = 1
  WHERE l.rn > 1
)
UPDATE applications
SET submission_outcome_id = (SELECT winner_id FROM losers WHERE loser_id = applications.submission_outcome_id),
    submission_outcome_json = (SELECT winner_value FROM losers WHERE loser_id = applications.submission_outcome_id)
WHERE submission_outcome_id IN (SELECT loser_id FROM losers)
  AND NOT EXISTS (
    SELECT 1 FROM applications other
    WHERE other.submission_outcome_id = (SELECT winner_id FROM losers WHERE loser_id = applications.submission_outcome_id)
      AND other.id <> applications.id
  );

WITH ranked_submitted AS (
  SELECT
    id,
    job_id,
    value,
    COALESCE(
      NULLIF(json_extract(value, '$.preflightId'), ''),
      NULLIF(json_extract(value, '$.idempotencyKey'), '')
    ) AS grp_key,
    ROW_NUMBER() OVER (
      PARTITION BY
        job_id,
        COALESCE(
          NULLIF(json_extract(value, '$.preflightId'), ''),
          NULLIF(json_extract(value, '$.idempotencyKey'), '')
        )
      ORDER BY
        CASE WHEN NULLIF(trim(json_extract(value, '$.verifiedAt')), '') IS NOT NULL THEN 0 ELSE 1 END ASC,
        CASE WHEN COALESCE(json_array_length(value, '$.evidence'), 0) > 0 THEN 0 ELSE 1 END ASC,
        COALESCE(json_extract(value, '$.verifiedAt'), json_extract(value, '$.attemptedAt'), '') ASC,
        COALESCE(json_array_length(value, '$.evidence'), 0) DESC,
        id ASC
    ) AS rn
  FROM send_outcomes
  WHERE json_valid(value)
    AND json_extract(value, '$.outcome') = 'submitted'
    AND NOT ${revisedSubmittedRecord("send_outcomes")}
    AND COALESCE(
      NULLIF(json_extract(value, '$.preflightId'), ''),
      NULLIF(json_extract(value, '$.idempotencyKey'), '')
    ) IS NOT NULL
),
losers AS (
  SELECT l.id AS loser_id, w.id AS winner_id
  FROM ranked_submitted l
  JOIN ranked_submitted w
    ON w.job_id = l.job_id
   AND w.grp_key = l.grp_key
   AND w.rn = 1
  WHERE l.rn > 1
)
UPDATE send_keys
SET value = json_set(
      value,
      '$.outcomeId',
      (SELECT winner_id FROM losers WHERE loser_id = json_extract(send_keys.value, '$.outcomeId'))
    )
WHERE json_valid(value)
  AND json_extract(value, '$.outcome') = 'submitted'
  AND json_extract(value, '$.outcomeId') IN (SELECT loser_id FROM losers);

WITH ranked_submitted AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY
        job_id,
        COALESCE(
          NULLIF(json_extract(value, '$.preflightId'), ''),
          NULLIF(json_extract(value, '$.idempotencyKey'), '')
        )
      ORDER BY
        CASE WHEN NULLIF(trim(json_extract(value, '$.verifiedAt')), '') IS NOT NULL THEN 0 ELSE 1 END ASC,
        CASE WHEN COALESCE(json_array_length(value, '$.evidence'), 0) > 0 THEN 0 ELSE 1 END ASC,
        COALESCE(json_extract(value, '$.verifiedAt'), json_extract(value, '$.attemptedAt'), '') ASC,
        COALESCE(json_array_length(value, '$.evidence'), 0) DESC,
        id ASC
    ) AS rn
  FROM send_outcomes
  WHERE json_valid(value)
    AND json_extract(value, '$.outcome') = 'submitted'
    AND NOT ${revisedSubmittedRecord("send_outcomes")}
    AND COALESCE(
      NULLIF(json_extract(value, '$.preflightId'), ''),
      NULLIF(json_extract(value, '$.idempotencyKey'), '')
    ) IS NOT NULL
)
DELETE FROM send_outcomes
WHERE id IN (SELECT id FROM ranked_submitted WHERE rn > 1);
`;

export const RECONCILE_UNCERTAIN_WITH_SUBMITTED_SQL = `
-- 8c. Reconcile applications stuck in 'uncertain' when send_outcomes already holds
-- a confirmed 'submitted' outcome (and send_keys has not revised that preflight back
-- to outcome_uncertain/not_submitted). Never touches genuinely unsettled uncertain rows.
WITH confirmed_outcomes AS (
  SELECT
    a.id AS app_id,
    so.id AS outcome_id,
    so.value AS outcome_json,
    ROW_NUMBER() OVER (
      PARTITION BY a.id
      ORDER BY
        COALESCE(json_extract(so.value, '$.verifiedAt'), json_extract(so.value, '$.attemptedAt'), '') DESC,
        so.id DESC
    ) AS rn
  FROM applications a
  JOIN send_outcomes so
    ON so.job_id = CAST(a.job_id AS TEXT)
  WHERE a.state = 'uncertain'
    AND json_valid(so.value)
    AND json_extract(so.value, '$.outcome') = 'submitted'
    AND NULLIF(trim(json_extract(so.value, '$.verifiedAt')), '') IS NOT NULL
    AND (
      json_extract(so.value, '$.applicationRecordId') IS NULL
      OR json_extract(so.value, '$.applicationRecordId') = 'application_' || a.id
    )
    AND NOT ${revisedSubmittedRecord("so")}
    AND NOT EXISTS (
      SELECT 1 FROM send_keys sk
      WHERE json_valid(sk.value)
        AND (
          (NULLIF(json_extract(so.value, '$.preflightId'), '') IS NOT NULL AND sk.preflight_id = json_extract(so.value, '$.preflightId'))
          OR (NULLIF(json_extract(so.value, '$.idempotencyKey'), '') IS NOT NULL AND sk.idempotency_key = json_extract(so.value, '$.idempotencyKey'))
        )
        AND json_extract(sk.value, '$.outcome') IN ('outcome_uncertain', 'not_submitted')
    )
),
best_confirmed AS (
  SELECT app_id, outcome_id, outcome_json
  FROM confirmed_outcomes
  WHERE rn = 1
)
UPDATE applications
SET state = 'submitted',
    submitted_at = COALESCE(
      submitted_at,
      CAST(unixepoch(json_extract((SELECT outcome_json FROM best_confirmed WHERE app_id = applications.id), '$.verifiedAt'), 'subsec') * 1000 AS INTEGER),
      CAST(unixepoch(json_extract((SELECT outcome_json FROM best_confirmed WHERE app_id = applications.id), '$.attemptedAt'), 'subsec') * 1000 AS INTEGER),
      updated_at
    ),
    submission_outcome_id = CASE
      WHEN NOT EXISTS (
        SELECT 1 FROM applications other
        WHERE other.submission_outcome_id = (SELECT outcome_id FROM best_confirmed WHERE app_id = applications.id)
          AND other.id <> applications.id
      )
      THEN (SELECT outcome_id FROM best_confirmed WHERE app_id = applications.id)
      ELSE submission_outcome_id
    END,
    submission_outcome_json = (SELECT outcome_json FROM best_confirmed WHERE app_id = applications.id),
    error = NULL,
    updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE id IN (SELECT app_id FROM best_confirmed);

UPDATE tracker
SET status = 'applied',
    applied_at = COALESCE(
      applied_at,
      (SELECT COALESCE(a.submitted_at, a.updated_at) FROM applications a WHERE a.job_id = tracker.job_id AND a.state = 'submitted')
    ),
    status_at = COALESCE(
      (SELECT COALESCE(a.submitted_at, a.updated_at) FROM applications a WHERE a.job_id = tracker.job_id AND a.state = 'submitted'),
      status_at
    )
WHERE status IN ('applying', 'not_sent', 'withdrawn')
  AND applied_at IS NULL
  AND EXISTS (
    SELECT 1 FROM applications a
    WHERE a.job_id = tracker.job_id
      AND a.state = 'submitted'
  );
`;
