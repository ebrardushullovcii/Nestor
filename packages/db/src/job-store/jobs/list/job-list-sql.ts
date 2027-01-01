import {
  JOB_TOTAL_CAP,
  type JobFilter,
  type JobListQuery,
  type JobSort,
  type JobStage,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import { PREVIOUS_FIT_SCORE } from "../../fit/fit-history";
import { ruleSql, toFilterRanges } from "./job-list-filter";
import { ROW_COLUMNS } from "./job-list-row";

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
export const CURRENT_SCORE = `NOT EXISTS (
  SELECT 1 FROM resumes r WHERE r.job_id = j.id AND r.state = 'failed'
  AND CASE WHEN r.posting_result_json IS NULL THEN _legacy_resume_category(r.error)
    WHEN json_valid(r.posting_result_json) THEN json_extract(r.posting_result_json, '$.category')
  END IS NOT NULL
)`;

export function pageColumns(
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
