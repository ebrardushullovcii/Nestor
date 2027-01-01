import type { DatabaseSync } from "node:sqlite";
import { createStatements } from "../../shared/statements";
import { isSpecificApplyUrl, normalizeUrl } from "../../postings/urls";
import { sameApplyPosting } from "../../postings/apply-targets";
import { savedRequisitionsConflict } from "../../jobs/duplicates/posting-matches";

const RECONCILE_DUPLICATE_JOBS_SQL = `
-- 6. Retire active duplicates while keeping their application history.
-- A legacy duplicate with no application can also follow an in-flight posting.
-- A shared hide timestamp says nothing about which old duplicates were
-- erroneous. Leave previously hidden jobs and the person's moves intact.
WITH raw_urls(job_id, raw_url, listing) AS (
  SELECT id, url, 1 FROM jobs
  UNION ALL
  SELECT id, apply_url, 0 FROM jobs WHERE apply_url IS NOT NULL
  UNION ALL
  SELECT job_id, url, 1 FROM job_sightings
  UNION ALL
  SELECT job_id, apply_url, 0 FROM job_sightings WHERE apply_url IS NOT NULL
),
posting_keys(job_id, norm_url, listing) AS MATERIALIZED (
  SELECT DISTINCT job_id, job_posting_key(raw_url), listing
  FROM raw_urls
),
duplicates(job_id, already_applied) AS (
  SELECT candidate.job_id, max(existing_app.state = 'submitted')
  FROM applications existing_app
  JOIN posting_keys existing_key ON existing_key.job_id = existing_app.job_id
  JOIN posting_keys candidate ON candidate.norm_url = existing_key.norm_url
  JOIN jobs ON jobs.id = candidate.job_id
  JOIN jobs prior ON prior.id = existing_app.job_id
  WHERE candidate.job_id <> existing_app.job_id
    AND jobs.stage IN ('found', 'shortlisted', 'resume')
    AND ((candidate.listing AND existing_key.listing) OR same_apply_posting(
      jobs.company, jobs.title, jobs.url, prior.company, prior.title, prior.url, candidate.norm_url
    ))
    AND NOT saved_requisitions_conflict(candidate.job_id, existing_app.job_id)
  GROUP BY candidate.job_id
)
UPDATE jobs
SET stage = 'hidden',
    hide_owner = 'closed_listing',
    stage_at = CAST(unixepoch('subsec') * 1000 AS INTEGER),
    stage_note = CASE WHEN duplicates.already_applied
      THEN 'Duplicate of an existing applied posting.'
      ELSE 'Duplicate of an existing application posting.'
    END
FROM duplicates
WHERE jobs.id = duplicates.job_id
  AND NOT EXISTS (
    SELECT 1 FROM applications own_app
    WHERE own_app.job_id = jobs.id
      AND (
        NOT duplicates.already_applied
        OR own_app.state IN ('submitted', 'submitting', 'uncertain', 'running', 'queued', 'ready', 'needs_you')
      )
  );
`;

/** Hides a job saved again for a posting that already has an application. */
export function reconcileDuplicateJobs(db: DatabaseSync): void {
  const conflictSql = createStatements(db);
  db.function("job_posting_key", { deterministic: true }, (url) =>
    typeof url === "string" && isSpecificApplyUrl(url)
      ? normalizeUrl(url)
      : null,
  );
  db.function(
    "same_apply_posting",
    { deterministic: true, varargs: true },
    (...values) => {
      const [company, title, url, otherCompany, otherTitle, otherUrl, target] =
        values;
      return Number(
        sameApplyPosting(
          {
            company: String(company),
            title: String(title),
            url: String(url),
          },
          {
            company: String(otherCompany),
            title: String(otherTitle),
            url: String(otherUrl),
          },
          String(target),
        ),
      );
    },
  );
  db.function(
    "saved_requisitions_conflict",
    { deterministic: true },
    (leftId, rightId) =>
      Number(
        savedRequisitionsConflict(conflictSql, Number(leftId), Number(rightId)),
      ),
  );
  db.exec(RECONCILE_DUPLICATE_JOBS_SQL);
}
