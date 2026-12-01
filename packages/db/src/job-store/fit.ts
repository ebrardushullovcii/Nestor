import { JobFitSchema, type JobFitSummary } from "@nestor/contracts";
import type { Statements } from "./statements";

// fit_stale: 0 = current, 1 = ready to recheck (high priority), 2 = legacy
// deferred backlog, 3 = scorer-stale (found rows refresh in background behind
// high-priority rows; hidden rows wait for a view), 4 = saved-answer-only
// change waiting strictly for a view.
export const READY_FOR_FIT = "(j.fit_score=-1 OR j.fit_stale IN (1,2))";
export const BACKGROUND_SCORER_STALE = "(j.stage='found' AND j.fit_stale=3)";
export const ELIGIBLE_FOR_FIT = `(${READY_FOR_FIT} OR ${BACKGROUND_SCORER_STALE})`;

export interface LegacyFitContext {
  fingerprint: string;
  scoringFingerprint: string;
}

export function syncFitContext(
  sql: Statements,
  fingerprint: string,
  scoringFingerprint: string | null = null,
  legacyContext?: LegacyFitContext,
): boolean {
  const before = sql(
    "SELECT fingerprint,scoring_fingerprint FROM fit_context WHERE id=1",
  ).get() as
    | { fingerprint: string; scoring_fingerprint: string | null }
    | undefined;
  if (before?.fingerprint === fingerprint) {
    // Refresh the key's format without spending a fit.
    if (
      scoringFingerprint !== null &&
      before.scoring_fingerprint !== scoringFingerprint
    )
      sql("UPDATE fit_context SET scoring_fingerprint=? WHERE id=1").run(
        scoringFingerprint,
      );
    return false;
  }
  const onlySavedAnswers =
    scoringFingerprint !== null &&
    before?.scoring_fingerprint === scoringFingerprint;
  const inputsKey = scoringFingerprint?.split(":")[0];
  const sameScoringInputs =
    (scoringFingerprint?.includes(":") &&
      before?.scoring_fingerprint?.startsWith(`${inputsKey}:`)) ||
    (legacyContext &&
      (before?.fingerprint === legacyContext.fingerprint ||
        before?.scoring_fingerprint === legacyContext.scoringFingerprint));
  const scorerChanged = !onlySavedAnswers && sameScoringInputs;
  sql(`INSERT INTO fit_context(id,fingerprint,scoring_fingerprint) VALUES (1,?,?)
    ON CONFLICT(id) DO UPDATE SET fingerprint=excluded.fingerprint,
    scoring_fingerprint=excluded.scoring_fingerprint`).run(
    fingerprint,
    scoringFingerprint,
  );
  // A scorer update retires old answers. Refresh shortlisted jobs immediately
  // (fit_stale=1) and queue found rows as low-priority background work
  // (fit_stale=3, highest stored score first); hidden rows wait for a view.
  // Saved-answer-only edits wait for a view (fit_stale=4). Profile and goal
  // changes still refresh the whole affected catalog immediately.
  const stale = scorerChanged
    ? "CASE WHEN j.stage IN ('shortlisted','resume') THEN 1 ELSE 3 END"
    : onlySavedAnswers
      ? "4"
      : "1";
  // An answer-only change also preserves work due for a listing edit, scorer refresh or view.
  sql(`UPDATE jobs AS j SET fit_stale=${stale}
    WHERE j.fit_score>=0 AND j.stage IN ('found','shortlisted','resume','hidden')
    AND j.hide_owner IS NOT 'closed_listing'
    ${onlySavedAnswers ? `AND j.fit_stale NOT IN (3,4) AND NOT ${READY_FOR_FIT}` : ""}`).run();
  return true;
}

/** Seeing a deferred job puts its refresh in the durable fit queue. */
export function requestDeferredFits(
  sql: Statements,
  ids: readonly number[],
): number[] {
  if (!ids.length) return [];
  return (
    sql(`UPDATE jobs SET fit_stale=1 WHERE fit_stale IN (3,4) AND stage<>'applied'
      AND hide_owner IS NOT 'closed_listing'
      AND id IN (SELECT value FROM json_each(?)) RETURNING id`).all(
      JSON.stringify(ids),
    ) as { id: number }[]
  ).map((row) => row.id);
}

export function unscoredJobIds(
  sql: Statements,
  limit: number,
  options?: { includeBackground?: boolean },
): number[] {
  const filter =
    options?.includeBackground === false ? READY_FOR_FIT : ELIGIBLE_FOR_FIT;
  return (
    sql(`SELECT j.id FROM jobs j
      WHERE (j.stage IN ('found','shortlisted','resume') OR
        (j.stage='hidden' AND (j.hide_owner='age_retention' OR j.fit_score>=0)) OR
        (j.stage='applied' AND j.fit_stale=1))
        AND j.hide_owner IS NOT 'closed_listing' AND ${filter}
      ORDER BY (${READY_FOR_FIT}) DESC, j.stage IN ('shortlisted','resume') DESC, j.fit_score DESC, j.found_at DESC LIMIT ?`).all(
      limit,
    ) as { id: number }[]
  ).map((row) => row.id);
}

export function fitCounts(sql: Statements): {
  checking: number;
  rechecking: number;
} {
  return sql(`SELECT count(*) AS checking,
    coalesce(sum(CASE WHEN fit_score >= 0 THEN 1 ELSE 0 END),0) AS rechecking
    FROM jobs j WHERE j.stage='found' AND ${ELIGIBLE_FOR_FIT}`).get() as {
    checking: number;
    rechecking: number;
  };
}

export function fitSummary(sql: Statements, floor: number): JobFitSummary {
  const groups =
    sql(`SELECT json_extract(d.fit_json,'$.limit') AS limit_json, count(*) AS n
    FROM jobs j JOIN job_details d ON d.job_id=j.id
    WHERE j.stage='found' AND j.fit_score >= 0 AND j.fit_score < ?
    GROUP BY json_extract(d.fit_json,'$.limit') ORDER BY n DESC`).all(
      floor,
    ) as { limit_json: string | null; n: number }[];
  return {
    total: groups.reduce((sum, row) => sum + row.n, 0),
    checking: fitCounts(sql).checking,
    limits: groups.flatMap((row) => {
      const parsed = JobFitSchema.shape.limit.safeParse(
        row.limit_json ? JSON.parse(row.limit_json) : undefined,
      );
      return parsed.success && parsed.data
        ? [{ ...parsed.data, count: row.n }]
        : [];
    }),
  };
}

export function restoreAgeHidden(
  sql: Statements,
  cutoff: number | null,
): number {
  return Number(
    sql(`UPDATE jobs SET stage='found',stage_at=?,stage_note=NULL,hide_owner=NULL
    WHERE stage='hidden' AND hide_owner='age_retention' AND (? IS NULL OR posted_at=0 OR posted_at>=?)`).run(
      Date.now(),
      cutoff,
      cutoff,
    ).changes,
  );
}

/** Recognize only the exact notes emitted by the old retention writer. */
export function migrateHideOwners(sql: Statements): void {
  sql(`UPDATE jobs SET hide_owner=CASE
    WHEN stage_note IN ('Posted more than 7 days ago; this search kept newer listings. You can show it again.',
      'Posted more than 30 days ago; this search kept newer listings. You can show it again.') THEN 'age_retention'
    WHEN stage_note='Closed: this vacancy is no longer accepting applications.' THEN 'closed_listing'
    ELSE 'person' END WHERE stage='hidden' AND hide_owner IS NULL`).run();
}
