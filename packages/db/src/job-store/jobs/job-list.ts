import {
  JOB_TOTAL_CAP,
  normalizeEmployerKey,
  type JobFilter,
  type JobListPage,
  type JobListQuery,
  type JobSort,
  type JobStage,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";

import type { Statements } from "../shared/statements";

import { readEmployerPacingUsageMap } from "../sends/employer-pacing-rules";
import { PREVIOUS_FIT_SCORE } from "../fit/fit-history";

import { prepareReview } from "./saved-job-review";

import { ruleSql, toFilterSql, toFilterRanges } from "./job-list-filter";
import { readStageCounts } from "./job-stage-counts";
import { ROW_COLUMNS, type RowRecord, toRow } from "./job-list-row";

/**
 * Tie-break equal fit scores by publication freshness when known, falling back
 * to `found_at` only for undated postings so a stale dated posting discovered
 * today never outranks a fresh posting with the same fit score.
 */
export const FRESH_AT =
  "CASE WHEN j.posted_at > 0 THEN j.posted_at ELSE j.found_at END";

/** Every order ends in `id`, so a page position is exact. All descending. */
const SORT_COLUMNS: Record<JobSort, readonly string[]> = {
  best_fit: ["fit_score", "fresh_at", "found_at", "id"],
  newest: ["found_at", "id"],
  posted: ["posted_at", "found_at", "id"],
  recent: ["stage_at", "id"],
};

// Shortlisted labels scores superseded by a posting result "Earlier score".
// Keep those after current scores, in fit order across page boundaries.
const CURRENT_SCORE = `NOT EXISTS (
  SELECT 1 FROM resumes r WHERE r.job_id = j.id AND r.state = 'failed'
  AND CASE WHEN r.posting_result_json IS NULL THEN _legacy_resume_category(r.error)
    WHEN json_valid(r.posting_result_json) THEN json_extract(r.posting_result_json, '$.category')
  END IS NOT NULL
)`;

function pageColumns(
  query: JobListQuery,
  additionalStages: readonly JobStage[],
) {
  const columns = SORT_COLUMNS[query.sort];
  return query.stage === "shortlisted" &&
    query.sort === "best_fit" &&
    !additionalStages.length &&
    !query.review
    ? ["current_score", ...columns]
    : columns;
}

function readCursor(
  cursor: string | null,
  length: number,
): (string | number)[] | null {
  if (!cursor) return null;
  try {
    const values: unknown = JSON.parse(cursor);
    if (
      Array.isArray(values) &&
      values.length === length &&
      values.every((v) => typeof v === "string" || typeof v === "number")
    ) {
      return values;
    }
  } catch {
    // A cursor from an older build starts the list over.
  }
  return null;
}

interface Sql {
  sql: string;
  params: SQLInputValue[];
}

/**
 * One page past the cursor: each filter range in index order, merged. A fit
 * floor's ranges come in fit order only, so in another order up to the
 * cap's worth of `matches` are read by their ranges and sorted; past the
 * cap, reading that order's index and skipping jobs below the floor ends
 * sooner.
 */
export function jobPageSql(
  query: JobListQuery,
  matches: number,
  additionalStages: readonly JobStage[] = [],
): Sql {
  const columns = pageColumns(query, additionalStages);
  const fresh = columns.includes("fresh_at") ? `, ${FRESH_AT} AS fresh_at` : "";
  const score = columns.includes("current_score")
    ? `, ${CURRENT_SCORE} AS current_score`
    : "";
  const cursorColumns = columns.map((c) =>
    c === "current_score"
      ? `(${CURRENT_SCORE})`
      : c === "fresh_at"
        ? `(${FRESH_AT})`
        : `j.${c}`,
  );
  const after = readCursor(query.cursor, columns.length);
  const floorApart = query.minFit !== null && query.sort !== "best_fit";
  const sortMatches = floorApart && matches <= JOB_TOTAL_CAP;
  const history = query.review
    ? `, ${PREVIOUS_FIT_SCORE} AS previous_fit_score`
    : "";
  const excludeFirst = query.firstJobId ? " AND j.id <> ?" : "";
  const arms = toFilterRanges(query, additionalStages).map((range) => ({
    sql: `SELECT ${ROW_COLUMNS}${history}${fresh}${score} FROM jobs j WHERE ${range.where}${excludeFirst}${
      after
        ? ` AND (${cursorColumns.join(", ")}) < (${columns.map(() => "?").join(", ")})`
        : ""
    }`,
    params: [
      ...range.params,
      ...(query.firstJobId ? [query.firstJobId] : []),
      ...(after ?? []),
    ],
  }));
  const union = arms.map((arm) => arm.sql).join(" UNION ALL ");
  const order = `ORDER BY ${columns.map((c) => `${c} DESC`).join(", ")} LIMIT ?`;
  return {
    sql: ruleSql(
      query,
      sortMatches
        ? `WITH matches AS MATERIALIZED (${union}) SELECT * FROM matches ${order}`
        : `${union} ${order}`,
    ),
    params: [...arms.flatMap((arm) => arm.params), query.limit + 1],
  };
}

/**
 * How many jobs match, up to one past the cap (`exact` counts them all):
 * each range counted apart.
 */
export function jobCountSql(
  filter: JobFilter,
  exact = false,
  additionalStages: readonly JobStage[] = [],
): Sql {
  const ranges = toFilterRanges(filter, additionalStages);
  return {
    sql: ruleSql(
      filter,
      `SELECT count(*) AS n FROM (${ranges
        .map((range) => `SELECT 1 FROM jobs j WHERE ${range.where}`)
        .join(" UNION ALL ")}${exact ? "" : ` LIMIT ${JOB_TOTAL_CAP + 1}`})`,
    ),
    params: ranges.flatMap((range) => range.params),
  };
}

/**
 * Scored jobs under the fit floor that the rest of the filter keeps, up to
 * one past the cap, from the same index ranges; null without a floor.
 */
export function belowFloorSql(
  filter: JobFilter,
  additionalStages: readonly JobStage[] = [],
): Sql | null {
  if (filter.minFit === null) return null;
  const ranges = toFilterRanges({ ...filter, minFit: null }, additionalStages);
  return {
    sql: ruleSql(
      filter,
      `SELECT count(*) AS n FROM (${ranges
        .map(
          (range) =>
            `SELECT 1 FROM jobs j WHERE ${range.where} AND j.fit_score >= 0 AND j.fit_score < ?`,
        )
        .join(" UNION ALL ")} LIMIT ${JOB_TOTAL_CAP + 1})`,
    ),
    params: ranges.flatMap((range) => [...range.params, filter.minFit]),
  };
}

/** Every job the filter matches, counted exactly however many there are. */
export function countJobs(
  sql: Statements,
  filter: JobFilter,
  additionalStages: readonly JobStage[] = [],
): number {
  if (toFilterSql(filter).stageOnly) {
    const counts = readStageCounts(sql);
    return [filter.stage, ...additionalStages].reduce(
      (sum, stage) => sum + counts[stage],
      0,
    );
  }
  const count = jobCountSql(prepareReview(sql, filter), true, additionalStages);
  return (sql(count.sql).get(...count.params) as { n: number }).n;
}

export function listJobs(
  sql: Statements,
  input: JobListQuery,
  additionalStages: readonly JobStage[] = [],
): JobListPage {
  const query = prepareReview(sql, input);
  const columns = pageColumns(query, additionalStages);
  const counts = readStageCounts(sql);
  const { stageOnly } = toFilterSql(query);
  const countSql = jobCountSql(query, Boolean(query.review), additionalStages);
  const total = stageOnly
    ? [query.stage, ...additionalStages].reduce(
        (sum, stage) => sum + counts[stage],
        0,
      )
    : (sql(countSql.sql).get(...countSql.params) as { n: number }).n;
  const pageSql = jobPageSql(query, total, additionalStages);
  const records = sql(pageSql.sql).all(...pageSql.params) as RowRecord[];
  includeLinkedJob({ query, additionalStages, columns, sql, records });
  const below = belowFloorSql(query, additionalStages);
  const belowFloor = below
    ? (sql(below.sql).get(...below.params) as { n: number }).n
    : null;
  const hasMore = records.length > query.limit;
  const page = hasMore ? records.slice(0, query.limit) : records;
  const last = page.at(-1);
  const rows = page.map((record) => toRow(record, !query.review));
  annotateJobPage(rows, query, sql);
  return {
    rows,
    nextCursor:
      hasMore && last
        ? // A one-row page containing just the link has consumed none of
          // the ordinary order. An empty position starts at its beginning.
          JSON.stringify(
            last.id === query.firstJobId
              ? []
              : columns.map((c) => last[c as keyof RowRecord]),
          )
        : null,
    total: stageOnly || query.review ? total : Math.min(total, JOB_TOTAL_CAP),
    totalCapped: !stageOnly && !query.review && total > JOB_TOTAL_CAP,
    belowFloor:
      belowFloor === null ? null : Math.min(belowFloor, JOB_TOTAL_CAP),
    belowFloorCapped: belowFloor !== null && belowFloor > JOB_TOTAL_CAP,
    counts,
  };
}

function annotateJobPage(
  rows: {
    sourceLabel: string;
    postedAt: string | null;
    title: string;
    company: string;
    workModes: ("remote" | "hybrid" | "onsite" | "flexible")[];
    salaryText: string | null;
    location: string;
    stage: "found" | "hidden" | "shortlisted" | "resume" | "applied";
    searchId: string | null;
    id: number;
    stageChangedAt: string;
    stageNote: string | null;
    fitScore: number | null;
    fitSummary: string | null;
    foundAt: string;
    sourceCount: number;
    hideOwner?:
      | "person"
      | "age_retention"
      | "closed_listing"
      | "ineligible_listing"
      | null
      | undefined;
    fitShort?: string | null | undefined;
    eligibilityUnconfirmed?: boolean | undefined;
    employerPacing?: { limit: number; used: number } | undefined;
    fitStale?: boolean | undefined;
    previousFitScore?: number | undefined;
    matchingSourceLabels?: string[] | undefined;
  }[],
  query: {
    sort: "posted" | "best_fit" | "newest" | "recent";
    text: string;
    workModes: ("remote" | "hybrid" | "onsite" | "flexible")[];
    stage: "found" | "hidden" | "shortlisted" | "resume" | "applied";
    searchId: string | null;
    minFit: number | null;
    cursor: string | null;
    limit: number;
    company?: string | null | undefined;
    posted?: "undated" | { since: string } | { before: string } | undefined;
    sourceIds?: string[] | undefined;
    review?: "all" | "changes" | "new_good" | "unconfirmed" | undefined;
    shortlistStatus?:
      | "can_apply"
      | "apply_now"
      | "needs_approval"
      | "approved_ready"
      | "resume_ready"
      | "on_demand"
      | "ready"
      | "needs_you"
      | "uncertain"
      | "applying"
      | "checking_receipt"
      | "apply_paused"
      | "apply_failed"
      | "not_sent"
      | "stopped"
      | "writing"
      | "paused"
      | "waiting"
      | "ai_access"
      | "write_failed"
      | "unverified"
      | "place"
      | "person_exclusion"
      | "mismatch"
      | "closed"
      | "not_a_listing"
      | undefined;
    firstJobId?: number | undefined;
  },
  sql: Statements,
) {
  if (rows.length && ["found", "shortlisted", "resume"].includes(query.stage)) {
    const settings = sql(
      "SELECT ai_behavior_applying_max_applications_per_employer_per_week AS slots FROM profile_settings WHERE id = 1",
    ).get() as { slots: number | null } | undefined;
    const limit = settings?.slots;
    if (limit) {
      const usage = readEmployerPacingUsageMap(sql);
      for (const row of rows) {
        const employer = normalizeEmployerKey(row.company);
        if (employer)
          row.employerPacing = { used: usage.get(employer) ?? 0, limit };
      }
    }
  }
  if (query.stage === "found" && rows.length) {
    // Read just this page's model flags. Keep descriptions and full fit
    // evidence out of the list payload and out of the sort.
    const unclear = sql(
      `SELECT job_id FROM job_details WHERE job_id IN (SELECT value FROM json_each(?))
       AND json_extract(fit_json, '$.limit.kind') = 'eligibility_unconfirmed'`,
    ).all(JSON.stringify(rows.map((row) => row.id))) as { job_id: number }[];
    const ids = new Set(unclear.map((item) => item.job_id));
    for (const row of rows)
      if (ids.has(row.id)) row.eligibilityUnconfirmed = true;
  }
  if (query.sourceIds && rows.length) {
    // Load attribution for the returned page only, never the whole result set.
    const labels = sql(
      `SELECT DISTINCT job_id, source_label FROM job_sightings
       WHERE job_id IN (SELECT value FROM json_each(?))
         AND source_id IN (SELECT value FROM json_each(?))
       ORDER BY job_id, source_label`,
    ).all(
      JSON.stringify(rows.map((row) => row.id)),
      JSON.stringify(query.sourceIds),
    ) as {
      job_id: number;
      source_label: string;
    }[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const { job_id, source_label } of labels)
      (byId.get(job_id)!.matchingSourceLabels ??= []).push(source_label);
  }
}

function includeLinkedJob(input: {
  query: {
    sort: "posted" | "best_fit" | "newest" | "recent";
    text: string;
    workModes: ("remote" | "hybrid" | "onsite" | "flexible")[];
    stage: "found" | "hidden" | "shortlisted" | "resume" | "applied";
    searchId: string | null;
    minFit: number | null;
    cursor: string | null;
    limit: number;
    company?: string | null | undefined;
    posted?: "undated" | { since: string } | { before: string } | undefined;
    sourceIds?: string[] | undefined;
    review?: "all" | "changes" | "new_good" | "unconfirmed" | undefined;
    shortlistStatus?:
      | "can_apply"
      | "apply_now"
      | "needs_approval"
      | "approved_ready"
      | "resume_ready"
      | "on_demand"
      | "ready"
      | "needs_you"
      | "uncertain"
      | "applying"
      | "checking_receipt"
      | "apply_paused"
      | "apply_failed"
      | "not_sent"
      | "stopped"
      | "writing"
      | "paused"
      | "waiting"
      | "ai_access"
      | "write_failed"
      | "unverified"
      | "place"
      | "person_exclusion"
      | "mismatch"
      | "closed"
      | "not_a_listing"
      | undefined;
    firstJobId?: number | undefined;
  };
  additionalStages: readonly (
    | "found"
    | "hidden"
    | "shortlisted"
    | "resume"
    | "applied"
  )[];
  columns: readonly string[];
  sql: Statements;
  records: RowRecord[];
}) {
  const { query, additionalStages, columns, sql, records } = input;
  // A point lookup keeps the ordinary cursor and indexes for every other
  // row. Apply the same filter so linking cannot widen a selection.
  if (query.firstJobId && !query.cursor) {
    const filters = [query.stage, ...additionalStages].map((stage) =>
      toFilterSql(stage === query.stage ? query : { ...query, stage }),
    );
    const history = query.review
      ? `, ${PREVIOUS_FIT_SCORE} AS previous_fit_score`
      : "";
    const fresh = columns.includes("fresh_at")
      ? `, ${FRESH_AT} AS fresh_at`
      : "";
    const score = columns.includes("current_score")
      ? `, ${CURRENT_SCORE} AS current_score`
      : "";
    const linked = sql(
      ruleSql(
        query,
        `SELECT ${ROW_COLUMNS}${history}${fresh}${score} FROM jobs j WHERE j.id = ? AND (${filters
          .map(({ where }) => `(${where})`)
          .join(" OR ")})`,
      ),
    ).get(query.firstJobId, ...filters.flatMap(({ params }) => params)) as
      | RowRecord
      | undefined;
    if (linked) records.unshift(linked);
  }
}
