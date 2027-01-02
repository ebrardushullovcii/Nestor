import {
  JobListingFactsSchema,
  type JobDetail,
  type JobFit,
} from "@nestor/contracts";
import type { Statements } from "../../shared/statements";
import { postingNumberLinks } from "../../postings/posting-numbers";
import { toIso } from "../../shared/dates";
import { rolePrefix, roleRangeEnd } from "../../postings/employer-names";
import { readEarlierApplications } from "../../shared/earlier-applications";
import { FIT_ELIGIBLE } from "../../fit/fit-rules";
import { ROW_COLUMNS, type RowRecord, toRow } from "./job-list-row";

type DetailRecord = RowRecord & {
  url: string;
  apply_url: string | null;
  seen_at: number;
  description: string;
  summary: string | null;
  seniority: string | null;
  employment_type: string | null;
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  facts_json: string;
  fit_json: string | null;
};

export function getJob(
  sql: Statements,
  id: number,
  forFit = false,
): JobDetail | null {
  const record = sql(
    `SELECT ${ROW_COLUMNS}, j.url, j.apply_url, j.seen_at, d.description, d.summary,
       d.seniority, d.employment_type, d.salary_min, d.salary_max,
       d.salary_currency, d.facts_json, d.fit_json
     FROM jobs j JOIN job_details d ON d.job_id = j.id WHERE j.id = ?
     ${forFit ? `AND ${FIT_ELIGIBLE}` : ""}`,
  ).get(id) as DetailRecord | undefined;
  if (!record) return null;
  const sightings = sql(
    `SELECT source_id, source_label, url, apply_url, seen_at FROM job_sightings
     WHERE job_id = ? ORDER BY seen_at`,
  ).all(id) as {
    source_id: string;
    source_label: string;
    url: string;
    apply_url: string | null;
    seen_at: number;
  }[];
  const hasSalary =
    record.salary_min !== null ||
    record.salary_max !== null ||
    record.salary_currency !== null;
  const facts = JobListingFactsSchema.parse(JSON.parse(record.facts_json));
  // A shared role or form makes a posting related, not necessarily the same
  // requisition. recordApplyTarget indexes *both* owners on collision with
  // apply:<length>:<url>|<id>. Range-scan that exact prefix for each of the
  // current job's shared keys. Don't load full execution histories to open a row.
  const { relatedPostings } = readRelatedPostings({
    forFit,
    record,
    sql,
    id,
    sightings,
  });
  const earlierApplications = forFit
    ? []
    : readEarlierApplications(sql, record.company);
  return {
    ...toRow(record, forFit),
    ...(earlierApplications.length ? { earlierApplications } : {}),
    ...(relatedPostings?.length ? { relatedPostings } : {}),
    url: record.url,
    applyUrl: record.apply_url,
    seenAt: toIso(record.seen_at),
    description: record.description,
    summary: record.summary,
    seniority: record.seniority,
    employmentType: record.employment_type,
    salary: hasSalary
      ? {
          min: record.salary_min,
          max: record.salary_max,
          currency: record.salary_currency,
        }
      : null,
    facts,
    fit: record.fit_json ? (JSON.parse(record.fit_json) as JobFit) : null,
    ...(record.fit_stale === 5 ? { fitForceRescore: true } : {}),
    sightings: sightings.map((s) => ({
      sourceId: s.source_id,
      sourceLabel: s.source_label,
      url: s.url,
      applyUrl: s.apply_url,
      seenAt: toIso(s.seen_at),
    })),
  };
}

function readRelatedPostings(input: {
  forFit: boolean;
  record: DetailRecord;
  sql: Statements;
  id: number;
  sightings: {
    source_id: string;
    source_label: string;
    url: string;
    apply_url: string | null;
    seen_at: number;
  }[];
}) {
  const { forFit, record, sql, id, sightings } = input;
  const prefix = forFit ? null : rolePrefix(record.company, record.title);
  const relatedByKey = !forFit
    ? (sql(
        `WITH bounds(lo, hi, self) AS (VALUES (?, ?, ?))
         SELECT id, title, company, location, url, stage,
                CASE WHEN fit_score >= 0 THEN fit_score END AS fitScore
         FROM jobs WHERE id IN (
           SELECT job_id FROM bounds CROSS JOIN job_keys
           WHERE key >= lo AND key < hi AND job_id <> self
           UNION ALL
           SELECT peer.job_id FROM bounds
           CROSS JOIN job_keys own CROSS JOIN job_keys peer
           WHERE own.job_id = self AND own.key >= 'apply:' AND own.key < 'apply;'
             AND peer.key >= substr(own.key, 1, length(own.key) - length(self))
             AND peer.key < substr(own.key, 1, length(own.key) - length(self) - 1) || '}'
             AND peer.job_id <> self
         ) ORDER BY id`,
      ).all(prefix, prefix ? roleRangeEnd(prefix) : null, id) as NonNullable<
        JobDetail["relatedPostings"]
      >)
    : [];
  // Listings of this board posting under other addresses, whatever their
  // titles say now.
  const postingNumbers = new Map<number, string>();
  if (!forFit)
    for (const sighting of sightings)
      for (const link of postingNumberLinks(
        sql,
        {
          url: sighting.url,
          company: record.company,
          sourceId: sighting.source_id,
        },
        id,
      ))
        if (!postingNumbers.has(link.jobId))
          postingNumbers.set(link.jobId, link.postingNumber);
  const listed = new Set(relatedByKey.map((posting) => posting.id));
  const samePosting = [...postingNumbers.keys()].filter(
    (other) => !listed.has(other),
  );
  const related = samePosting.length
    ? [
        ...relatedByKey,
        ...(sql(
          `SELECT id, title, company, location, url, stage,
                CASE WHEN fit_score >= 0 THEN fit_score END AS fitScore
           FROM jobs WHERE id IN (SELECT value FROM json_each(?))`,
        ).all(JSON.stringify(samePosting)) as NonNullable<
          JobDetail["relatedPostings"]
        >),
      ].sort((left, right) => left.id - right.id)
    : relatedByKey;
  const relatedPostings =
    prefix || related.length
      ? related.map((posting) => {
          const number = postingNumbers.get(posting.id);
          return number ? { ...posting, sharedPostingNumber: number } : posting;
        })
      : undefined;
  return { relatedPostings };
}
