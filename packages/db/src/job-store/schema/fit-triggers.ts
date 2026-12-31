import type { DatabaseSync } from "node:sqlite";

const LISTING_FIT_STALE_TRIGGERS_SQL = `
DROP TRIGGER IF EXISTS listing_fit_stale;
DROP TRIGGER IF EXISTS listing_row_fit_stale;
DROP TRIGGER IF EXISTS listing_read_fit_stale;
DROP TRIGGER IF EXISTS listing_card_fit_stale;
DROP TRIGGER IF EXISTS listing_apply_url_fit_stale;
DROP TRIGGER IF EXISTS listing_date_fit_stale;
CREATE TRIGGER listing_fit_stale AFTER UPDATE OF description, seniority, employment_type, salary_min, salary_max, salary_currency ON job_details
WHEN OLD.description IS NOT NEW.description OR OLD.seniority IS NOT NEW.seniority OR OLD.employment_type IS NOT NEW.employment_type OR OLD.salary_min IS NOT NEW.salary_min OR OLD.salary_max IS NOT NEW.salary_max OR OLD.salary_currency IS NOT NEW.salary_currency
BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.job_id AND stage NOT IN ('shortlisted','resume','applied') AND hide_owner IS NOT 'closed_listing' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=jobs.id AND (a.submitted_at IS NOT NULL OR a.state IN ('queued','running','submitting','needs_you','ready','submitted','uncertain'))); END;
CREATE TRIGGER listing_row_fit_stale AFTER UPDATE OF title, company, location, work_modes, salary_text ON jobs
WHEN OLD.title IS NOT NEW.title OR OLD.company IS NOT NEW.company OR OLD.location IS NOT NEW.location OR OLD.work_modes IS NOT NEW.work_modes OR OLD.salary_text IS NOT NEW.salary_text
BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.id AND stage NOT IN ('shortlisted','resume','applied') AND hide_owner IS NOT 'closed_listing' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=jobs.id AND (a.submitted_at IS NOT NULL OR a.state IN ('queued','running','submitting','needs_you','ready','submitted','uncertain'))); END;
CREATE TRIGGER listing_read_fit_stale AFTER UPDATE OF facts_json ON job_details
WHEN json_extract(OLD.facts_json, '$.fullListingRead') IS NOT json_extract(NEW.facts_json, '$.fullListingRead')
BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.job_id AND stage NOT IN ('shortlisted','resume','applied') AND hide_owner IS NOT 'closed_listing' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=jobs.id AND (a.submitted_at IS NOT NULL OR a.state IN ('queued','running','submitting','needs_you','ready','submitted','uncertain'))); END;
CREATE TRIGGER listing_card_fit_stale AFTER UPDATE OF facts_json ON job_details
WHEN json_extract(OLD.facts_json, '$.listingCardText') IS NOT json_extract(NEW.facts_json, '$.listingCardText')
 OR json_extract(OLD.facts_json, '$.postingDateEvidence.card.text') IS NOT json_extract(NEW.facts_json, '$.postingDateEvidence.card.text')
 OR json_extract(OLD.facts_json, '$.postingDateEvidence.detail.text') IS NOT json_extract(NEW.facts_json, '$.postingDateEvidence.detail.text')
 OR json_extract(OLD.facts_json, '$.employerPosting') IS NOT json_extract(NEW.facts_json, '$.employerPosting')
 OR json_extract(OLD.facts_json, '$.listingLocation') IS NOT json_extract(NEW.facts_json, '$.listingLocation')
 OR json_extract(OLD.facts_json, '$.atsAvailabilityEvidence.reason') IS NOT json_extract(NEW.facts_json, '$.atsAvailabilityEvidence.reason')
 OR json_extract(OLD.facts_json, '$.atsAvailabilityEvidence.status') IS NOT json_extract(NEW.facts_json, '$.atsAvailabilityEvidence.status')
 OR json_extract(OLD.facts_json, '$.atsAvailabilityEvidence.requestedUrl') IS NOT json_extract(NEW.facts_json, '$.atsAvailabilityEvidence.requestedUrl')
 OR json_extract(OLD.facts_json, '$.atsAvailabilityEvidence.observedUrl') IS NOT json_extract(NEW.facts_json, '$.atsAvailabilityEvidence.observedUrl')
 OR json_extract(OLD.facts_json, '$.applyLinkRedirectEvidence.requestedUrl') IS NOT json_extract(NEW.facts_json, '$.applyLinkRedirectEvidence.requestedUrl')
 OR json_extract(OLD.facts_json, '$.applyLinkRedirectEvidence.landedUrl') IS NOT json_extract(NEW.facts_json, '$.applyLinkRedirectEvidence.landedUrl')
 OR coalesce(json_extract(OLD.facts_json, '$.applyLinkRedirectEvidence.differentHost'), 0) IS NOT coalesce(json_extract(NEW.facts_json, '$.applyLinkRedirectEvidence.differentHost'), 0)
 OR coalesce(json_extract(OLD.facts_json, '$.applyLinkRedirectEvidence.genericOrNonPosting'), 0) IS NOT coalesce(json_extract(NEW.facts_json, '$.applyLinkRedirectEvidence.genericOrNonPosting'), 0)
 OR (json_extract(NEW.facts_json, '$.activeFeedEvidence.absentFromLatestCompleteRead') = 1
     AND json_extract(OLD.facts_json, '$.activeFeedEvidence.sourceId') IS NOT json_extract(NEW.facts_json, '$.activeFeedEvidence.sourceId'))
 OR coalesce(json_extract(OLD.facts_json, '$.activeFeedEvidence.absentFromLatestCompleteRead'), 0) IS NOT coalesce(json_extract(NEW.facts_json, '$.activeFeedEvidence.absentFromLatestCompleteRead'), 0)
 OR json_extract(OLD.facts_json, '$.sourcePostingDates') IS NOT json_extract(NEW.facts_json, '$.sourcePostingDates')
BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.job_id AND stage NOT IN ('shortlisted','resume','applied') AND hide_owner IS NOT 'closed_listing' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=jobs.id AND (a.submitted_at IS NOT NULL OR a.state IN ('queued','running','submitting','needs_you','ready','submitted','uncertain'))); END;
CREATE TRIGGER listing_apply_url_fit_stale AFTER UPDATE OF apply_url ON jobs
WHEN OLD.apply_url IS NOT NEW.apply_url
BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.id AND stage NOT IN ('shortlisted','resume','applied') AND hide_owner IS NOT 'closed_listing' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=jobs.id AND (a.submitted_at IS NOT NULL OR a.state IN ('queued','running','submitting','needs_you','ready','submitted','uncertain'))); END;
CREATE TRIGGER listing_date_fit_stale AFTER UPDATE OF posted_at ON jobs
WHEN OLD.posted_at IS NOT NEW.posted_at
BEGIN UPDATE jobs SET fit_stale=CASE WHEN fit_stale=5 THEN 5 ELSE 1 END WHERE id=NEW.id AND stage NOT IN ('shortlisted','resume','applied') AND hide_owner IS NOT 'closed_listing' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=jobs.id AND (a.submitted_at IS NOT NULL OR a.state IN ('queued','running','submitting','needs_you','ready','submitted','uncertain'))); END;
`;

export function upgradeListingFitStaleTriggers(db: DatabaseSync): void {
  const outdated = db
    .prepare(
      `SELECT 1 FROM sqlite_master
       WHERE type = 'trigger'
         AND name IN (
           'listing_fit_stale',
           'listing_row_fit_stale',
           'listing_read_fit_stale',
           'listing_card_fit_stale',
           'listing_apply_url_fit_stale',
           'listing_date_fit_stale'
         )
         AND (
           sql NOT LIKE '%fit_stale=5%'
           OR sql NOT LIKE '%stage NOT IN (''shortlisted'',''resume'',''applied'')%'
           OR sql NOT LIKE '%''submitting''%'
           OR sql NOT LIKE '%hide_owner IS NOT ''closed_listing''%'
           OR (name='listing_card_fit_stale' AND (
             sql NOT LIKE '%$.employerPosting%'
             OR sql NOT LIKE '%$.postingDateEvidence.card.text%'
             OR sql NOT LIKE '%$.postingDateEvidence.detail.text%'
             OR sql NOT LIKE '%$.atsAvailabilityEvidence.reason%'
             OR sql NOT LIKE '%$.atsAvailabilityEvidence.requestedUrl%'
             OR sql NOT LIKE '%$.applyLinkRedirectEvidence.requestedUrl%'
             OR sql NOT LIKE '%$.applyLinkRedirectEvidence.differentHost%'
             OR sql NOT LIKE '%$.applyLinkRedirectEvidence.genericOrNonPosting%'
             OR sql NOT LIKE '%$.activeFeedEvidence.sourceId%'
             OR sql NOT LIKE '%$.activeFeedEvidence.absentFromLatestCompleteRead'') = 1%'
             OR sql NOT LIKE '%$.sourcePostingDates%'
           ))
         )
       LIMIT 1`,
    )
    .get();
  if (outdated) db.exec(LISTING_FIT_STALE_TRIGGERS_SQL);
}

const JOB_FIT_ORDER_INDEXES_SQL = `
DROP INDEX IF EXISTS jobs_by_fit;
DROP INDEX IF EXISTS jobs_by_search;
DROP INDEX IF EXISTS jobs_by_mode_fit;
CREATE INDEX jobs_by_fit ON jobs (stage, fit_score DESC, CASE WHEN posted_at > 0 THEN posted_at ELSE found_at END DESC, found_at DESC, id DESC);
CREATE INDEX jobs_by_search ON jobs (found_by, stage, fit_score DESC, CASE WHEN posted_at > 0 THEN posted_at ELSE found_at END DESC, found_at DESC, id DESC);
CREATE INDEX jobs_by_mode_fit ON jobs (stage, work_modes, fit_score DESC, CASE WHEN posted_at > 0 THEN posted_at ELSE found_at END DESC, found_at DESC, id DESC);
`;

export function upgradeJobFitOrderIndexes(db: DatabaseSync): void {
  const outdated = db
    .prepare(
      `SELECT 1 FROM sqlite_master
       WHERE type = 'index'
         AND name IN ('jobs_by_fit', 'jobs_by_search', 'jobs_by_mode_fit')
         AND sql NOT LIKE '%CASE WHEN posted_at > 0 THEN posted_at ELSE found_at END%'
       LIMIT 1`,
    )
    .get();
  if (outdated) db.exec(JOB_FIT_ORDER_INDEXES_SQL);
}
