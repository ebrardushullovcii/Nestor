import { effectiveSubmittedLedgerOutcomes } from "../../sends/ledger/effective-ledger-outcomes";
import type { Statements } from "../../shared/statements";

export interface StoredListing {
  id: number;
  title: string;
  company: string;
  location: string;
  work_modes: number;
  salary_text: string | null;
  apply_url: string | null;
  description: string;
  seniority: string | null;
  employment_type: string | null;
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  full_read: number;
}

export function storedListing(sql: Statements, id: number): StoredListing {
  return sql(`SELECT j.id,j.title,j.company,j.location,j.work_modes,j.salary_text,j.apply_url,
    d.description,d.seniority,d.employment_type,d.salary_min,d.salary_max,d.salary_currency,
    coalesce(json_extract(d.facts_json,'$.fullListingRead'),0) AS full_read
    FROM jobs j JOIN job_details d ON d.job_id=j.id WHERE j.id=?`).get(
    id,
  ) as unknown as StoredListing;
}

export interface StoredListingWithLock extends Omit<
  StoredListing,
  "description"
> {
  has_description: number;
  listing_url: string;
  posted_at: number;
  card_age: string | null;
  detail_age: string | null;
  stage: string;
  hide_owner: string | null;
  has_sent_app: number;
  has_active_app: number;
  has_send_outcome: number;
}

export function storedListingWithLock(
  sql: Statements,
  id: number,
): StoredListingWithLock | undefined {
  return sql(
    `SELECT j.id,j.title,j.company,j.location,j.work_modes,j.salary_text,j.apply_url,
            CASE WHEN length(trim(coalesce(d.description, ''), ' ' || char(9, 10, 13))) > 0 THEN 1 ELSE 0 END AS has_description,
            d.seniority,d.employment_type,d.salary_min,d.salary_max,d.salary_currency,
            coalesce(json_extract(d.facts_json,'$.fullListingRead'),0) AS full_read,
            j.url AS listing_url, j.posted_at,
            json_extract(d.facts_json,'$.postingDateEvidence.card.text') AS card_age,
            json_extract(d.facts_json,'$.postingDateEvidence.detail.text') AS detail_age,
            j.stage,
            j.hide_owner,
            EXISTS(
              SELECT 1 FROM applications a
              WHERE a.job_id = j.id
                AND (a.submitted_at IS NOT NULL OR a.state IN ('submitted','uncertain'))
            ) AS has_sent_app,
            EXISTS(
              SELECT 1 FROM applications a
              WHERE a.job_id = j.id
                AND a.state IN ('queued','running','submitting','needs_you','ready')
            ) AS has_active_app,
            EXISTS(
              SELECT 1 FROM send_outcomes so
              WHERE so.job_id = CAST(j.id AS TEXT)
            ) AS has_send_outcome
     FROM jobs j JOIN job_details d ON d.job_id=j.id WHERE j.id=?`,
  ).get(id) as StoredListingWithLock | undefined;
}

/**
 * Postings already submitted/applied (always) or complete rows past `found`
 * (`shortlisted`, `resume`, active application, or person-dismissed `hidden`)
 * never trigger repeat discovery detail reads. System-hidden `age_retention`
 * rows and incomplete non-applied rows stay refreshable so reposts and
 * partial-read completions still run.
 */
export function isLockedListingRow(
  sql: Statements,
  row: StoredListingWithLock,
): boolean {
  const isApplied =
    row.stage === "applied" ||
    row.has_sent_app === 1 ||
    (row.has_send_outcome === 1 &&
      effectiveSubmittedLedgerOutcomes(sql, row.id).length > 0);
  if (isApplied) return true;
  if (row.stage === "hidden") {
    return row.hide_owner === null || row.hide_owner === "person";
  }
  const complete = row.full_read === 1 && row.has_description === 1;
  if (!complete) return false;
  return (
    row.stage === "shortlisted" ||
    row.stage === "resume" ||
    row.has_active_app === 1
  );
}
