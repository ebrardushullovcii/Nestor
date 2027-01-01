import type { JobFilter, JobStage, WorkMode } from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import { fixedPlan } from "../../shared/statements";
import { reviewConditions } from "../review/saved-job-review";
import { shortlistCondition } from "../../status/shortlist-status";
import { jobTextFilterSql } from "./job-text-query";

const WORK_MODE_BITS: Record<WorkMode, number> = {
  remote: 1,
  hybrid: 2,
  onsite: 4,
  flexible: 8,
};

export function toWorkModeMask(modes: readonly WorkMode[]): number {
  return modes.reduce((mask, mode) => mask | WORK_MODE_BITS[mode], 0);
}

export function fromWorkModeMask(mask: number): WorkMode[] {
  return (Object.keys(WORK_MODE_BITS) as WorkMode[]).filter(
    (mode) => (mask & WORK_MODE_BITS[mode]) !== 0,
  );
}

/**
 * A Shortlisted status filter puts the application status rule in the
 * statement, which makes it long: such a statement is written so SQLite
 * compiles it once (`fixedPlan`). Every other list keeps its own text.
 */
export const ruleSql = (
  filter: Pick<JobFilter, "shortlistStatus">,
  text: string,
) => (filter.shortlistStatus ? fixedPlan(text) : text);

interface FilterSql {
  where: string;
  params: SQLInputValue[];
  /** True when the filter is only a stage, so its count is the stage count. */
  stageOnly: boolean;
}

/** Every stored mask holding any of `modes`, so the filter is index equality. */
function masksWithAny(modes: readonly WorkMode[]): number[] {
  const want = toWorkModeMask(modes);
  return Array.from({ length: 15 }, (_, i) => i + 1).filter(
    (mask) => (mask & want) !== 0,
  );
}

function sharedFilterSql(filter: JobFilter) {
  const clauses = ["j.stage = ?"];
  const params: SQLInputValue[] = [filter.stage];
  if (filter.shortlistStatus) {
    const status = shortlistCondition(filter.shortlistStatus);
    clauses.push(status.clause);
    params.push(...status.params);
  }
  if (filter.searchId) {
    clauses.push("j.found_by = ?");
    params.push(filter.searchId);
  }
  const posted = filter.posted;
  if (posted === "undated") {
    clauses.push("j.posted_at = 0");
  } else if (posted) {
    clauses.push("j.posted_at > 0");
    if ("since" in posted) {
      clauses.push("j.posted_at >= ?");
      params.push(Date.parse(posted.since));
    } else {
      clauses.push("j.posted_at < ?");
      params.push(Date.parse(posted.before));
    }
  }
  if (filter.sourceIds) {
    // Membership keeps the job unique for counts, cursors and bulk actions,
    // even when several selected sites list it. Removed sites keep their history.
    clauses.push(`j.id IN (SELECT job_id FROM job_sightings
      WHERE source_id IN (SELECT value FROM json_each(?)))`);
    params.push(JSON.stringify(filter.sourceIds));
  }
  if (filter.company?.trim()) {
    clauses.push("lower(trim(j.company)) = lower(trim(?))");
    params.push(filter.company);
  }
  if (filter.review) {
    const review = reviewConditions(filter);
    clauses.push(...review.clauses);
    params.push(...review.params);
    return { clauses, params };
  }
  const textFilter = jobTextFilterSql(filter.text);
  clauses.push(...textFilter.clauses);
  params.push(...textFilter.params);
  return { clauses, params };
}

/** The whole filter as one WHERE, for moves and Apply on every match. */
export function toFilterSql(filter: JobFilter): FilterSql {
  const { clauses, params } = sharedFilterSql(filter);
  if (filter.minFit !== null) {
    clauses.push("j.fit_score >= ?");
    params.push(filter.minFit);
  }
  if (filter.workModes.length > 0) {
    const masks = masksWithAny(filter.workModes);
    clauses.push(`j.work_modes IN (${masks.map(() => "?").join(", ")})`);
    params.push(...masks);
  }
  return {
    where: clauses.join(" AND "),
    params,
    stageOnly: clauses.length === 1,
  };
}

/**
 * The filter as disjoint index ranges, one WHERE each: one stored work-mode
 * mask, then assessed at or above the fit floor. A page
 * merges the ranges in sort order and a count adds them up, so neither reads
 * the jobs the filter leaves out, however many there are (schema.ts indexes
 * jobs_by_fit and jobs_by_mode_*).
 */
export function toFilterRanges(
  filter: JobFilter,
  additionalStages: readonly JobStage[] = [],
): FilterSql[] {
  if (additionalStages.length)
    return [filter.stage, ...additionalStages].flatMap((stage) =>
      toFilterRanges({ ...filter, stage }),
    );
  const shared = sharedFilterSql(filter);
  const modes: ([string, SQLInputValue] | null)[] =
    filter.workModes.length > 0
      ? masksWithAny(filter.workModes).map((mask) => ["j.work_modes = ?", mask])
      : [null];
  const fits: ([string, SQLInputValue] | null)[] =
    filter.minFit === null ? [null] : [["j.fit_score >= ?", filter.minFit]];
  return modes.flatMap((mode) =>
    fits.map((fit) => {
      const extra = [mode, fit].filter((part) => part !== null);
      return {
        where: [...shared.clauses, ...extra.map(([clause]) => clause)].join(
          " AND ",
        ),
        params: [...shared.params, ...extra.map(([, value]) => value)],
        stageOnly: shared.clauses.length === 1 && extra.length === 0,
      };
    }),
  );
}
