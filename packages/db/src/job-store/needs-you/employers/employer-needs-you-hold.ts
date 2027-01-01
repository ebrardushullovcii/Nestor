import type { DatabaseSync } from "node:sqlite";
import type { Statements } from "../../shared/statements";
import {
  type OpenEmployerNeedsYouRow,
  readEmployerRowsHoldingApply,
} from "./employer-needs-you-rows";
import { normalizeEmployerKey } from "./employer-needs-you";

/**
 * Whether an open item at this job's employer holds bulk Apply back: the
 * test `buildEmployerNeedsYouSummaryForJob` makes, without its summary.
 */
export function employerHoldsApply(
  rows: readonly OpenEmployerNeedsYouRow[],
  jobId: number,
  company: string,
): boolean {
  if (rows.length === 0) return false;
  const employerKey = normalizeEmployerKey(company);
  return (
    Boolean(employerKey) &&
    rows.some((row) => row.employerKey === employerKey && row.jobId !== jobId)
  );
}

/**
 * `_employer_holds_apply(job id, company, version)`: Apply's own employer
 * test, for a query that lists or counts what a press on "Apply to all"
 * takes (`APPLY_TAKES_NOW` in shortlist-status.ts). The rows that hold an
 * employer back are read once for each `version` the query hands over, so
 * a list of many jobs reads them once.
 */
export function registerEmployerHold(db: DatabaseSync, sql: Statements) {
  let held: { version: unknown; rows: OpenEmployerNeedsYouRow[] } | null = null;
  db.function(
    "_employer_holds_apply",
    { deterministic: false },
    (jobId, company, version) => {
      if (!held || held.version !== version)
        held = { version, rows: readEmployerRowsHoldingApply({ sql }) };
      return typeof company === "string" &&
        employerHoldsApply(held.rows, Number(jobId), company)
        ? 1
        : 0;
    },
  );
}
