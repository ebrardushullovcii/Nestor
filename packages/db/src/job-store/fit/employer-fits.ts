import { normalizeEmployerKey, type JobStage } from "@nestor/contracts";
import { traceEvent } from "@nestor/core/run-trace";

import type { JobStore } from "../shared/store";
import {
  ACTIVE_OR_OPEN_APPLICATION,
  ALWAYS_TERMINAL_FIT_OUTCOME,
} from "./fit-rules";

/**
 * Queue the employer's listings in the same transaction as the new history.
 * Active pipeline rows (`shortlisted`, `resume`) refresh automatically once
 * Apply is idle (`fit_stale = 1`); already-scored `found` rows stay
 * view-deferred (`fit_stale = 4`) until viewed in Find Jobs, avoiding
 * hundreds-of-jobs mid-wave `fit_stale=1` churn while keeping explicit
 * user-requested re-scores (`fit_stale = 5`) and already-queued rows intact.
 * Keep the model's previous score visible until it can judge the new facts.
 */
export function invalidateEmployerFits(
  store: JobStore,
  company: string,
  triggerApplicationId?: number | null,
): void {
  const key = normalizeEmployerKey(company);
  if (!key) return;

  const { sql } = store;
  const companies = sql(
    `SELECT DISTINCT company FROM jobs
     WHERE stage = 'found'
       AND hide_owner IS NOT 'closed_listing'`,
  ).all() as { company: string }[];
  const matching = companies
    .filter((row) => normalizeEmployerKey(row.company) === key)
    .map((row) => row.company);
  if (!matching.length) return;

  const rows = sql(
    `UPDATE jobs AS j SET fit_stale = CASE
       WHEN j.fit_stale = 5 THEN 5
       WHEN j.fit_stale IN (1, 2) THEN j.fit_stale
       WHEN j.fit_score >= 0 THEN 4
       ELSE j.fit_stale
     END
     WHERE j.stage = 'found'
       AND j.hide_owner IS NOT 'closed_listing'
       AND NOT ${ALWAYS_TERMINAL_FIT_OUTCOME}
       AND NOT ${ACTIVE_OR_OPEN_APPLICATION}
       AND j.company IN (SELECT value FROM json_each(?))
     RETURNING id, stage, fit_stale, fit_score`,
  ).all(JSON.stringify(matching)) as {
    id: number;
    stage: JobStage;
    fit_stale: number;
    fit_score: number;
  }[];
  if (!rows.length) return;
  const jobIds = rows.map(({ id }) => id);
  const priorityReadyIds = rows
    .filter(
      (row) =>
        row.fit_score === -1 || row.fit_stale === 1 || row.fit_stale === 2,
    )
    .map(({ id }) => id);
  const readyCount = rows.filter(
    (row) =>
      row.fit_score === -1 ||
      row.fit_stale === 1 ||
      row.fit_stale === 2 ||
      row.fit_stale === 5,
  ).length;
  const deferredCount = rows.filter((row) => row.fit_stale === 4).length;
  traceEvent("fit_employer_invalidated", {
    company,
    jobIds,
    count: jobIds.length,
    readyCount,
    deferredCount,
    ...(triggerApplicationId != null ? { triggerApplicationId } : {}),
  });
  store.notify({
    cause: "application_fit",
    stages: [...new Set(rows.map((row) => row.stage))],
    ids:
      jobIds.length <= 200
        ? jobIds
        : priorityReadyIds.length <= 200
          ? priorityReadyIds
          : null,
    searchId: null,
  });
}
