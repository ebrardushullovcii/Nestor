import type { JobSelection } from "@nestor/contracts";
import { prepareReview } from "../review/saved-job-review";
import type { Statements } from "../../shared/statements";
import { toFilterSql } from "../list/job-list-filter";
import { RESCORABLE_FIT, savedRescoreWhere } from "../../fit/fit-rescore";

/** Resolve once for preview. Confirm only rechecks the supplied IDs against
 * the same eligibility criteria as the regular Found re-score. */
export function selectedFitIds(
  sql: Statements,
  selection: JobSelection,
): number[] {
  if ("ids" in selection && !selection.ids.length) return [];
  const filter =
    "filter" in selection
      ? toFilterSql(prepareReview(sql, selection.filter))
      : null;
  const scope = filter
    ? `${filter.where} AND j.id NOT IN (SELECT value FROM json_each(?))`
    : "j.id IN (SELECT value FROM json_each(?))";
  const ids = "ids" in selection ? selection.ids : selection.except;
  const rows = sql(`SELECT j.id FROM jobs j JOIN job_details d ON d.job_id=j.id
    WHERE ${scope} AND ${savedRescoreWhere("found")}
      AND ${RESCORABLE_FIT}
    ORDER BY j.id`).all(...(filter?.params ?? []), JSON.stringify(ids)) as {
    id: number;
  }[];
  return rows.map((row) => row.id);
}
