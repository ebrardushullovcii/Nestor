import { JobFitSchema, type JobFitSummary } from "@nestor/contracts";
import type { Statements } from "../shared/statements";
import {
  READY_FOR_FIT,
  ACTIVE_OR_OPEN_APPLICATION,
  FIT_LOCKED_JOB,
  ALWAYS_TERMINAL_FIT_OUTCOME,
  FIT_ELIGIBLE,
} from "./fit-rules";
import type { LegacyFitContext, LegacyFitContextInput } from "../shared/store";
import { fitCounts } from "./fit-counts";

export function syncFitContext(
  sql: Statements,
  fingerprint: string,
  scoringFingerprint: string | null = null,
  legacyContext?: LegacyFitContextInput,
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
  const legacyContexts: readonly LegacyFitContext[] = legacyContext
    ? Array.isArray(legacyContext)
      ? legacyContext
      : [legacyContext as LegacyFitContext]
    : [];
  const sameScoringInputs =
    (scoringFingerprint?.includes(":") &&
      before?.scoring_fingerprint?.startsWith(`${inputsKey}:`)) ||
    legacyContexts.some(
      (legacy) =>
        before?.fingerprint === legacy.fingerprint ||
        before?.scoring_fingerprint === legacy.scoringFingerprint,
    );
  const scorerChanged = !onlySavedAnswers && sameScoringInputs;
  // The same facts under an older fingerprint format: the saved scores stand.
  const sameFacts = legacyContexts.some(
    (legacy) =>
      before?.fingerprint === legacy.fingerprint &&
      scoringFingerprint === legacy.scoringFingerprint,
  );
  sql(`INSERT INTO fit_context(id,fingerprint,scoring_fingerprint) VALUES (1,?,?)
    ON CONFLICT(id) DO UPDATE SET fingerprint=excluded.fingerprint,
    scoring_fingerprint=excluded.scoring_fingerprint`).run(
    fingerprint,
    scoringFingerprint,
  );
  if (before && sameFacts) {
    sql(`UPDATE job_details
      SET fit_json=json_set(fit_json, '$.contextFingerprint', ?)
      WHERE json_extract(fit_json, '$.contextFingerprint')=?`).run(
      fingerprint,
      before.fingerprint,
    );
    return false;
  }
  // Jobs past `found` (`shortlisted`, `resume`, `applied`) or holding an active/open
  // application stay locked against automatic re-scoring so mid-lifecycle scores
  // never drift.
  // - Scorer-version bump: leave cached `found`/`hidden` rows at fit_stale = 0
  //   (explicit user rescore remains available).
  // - Saved-answer-only edits and Profile/Search Goals edits: mark only
  //   non-terminal, non-locked `found`/`hidden` rows view-deferred (fit_stale = 4),
  //   preserving any row already queued for a listing edit or explicit rescore.
  if (scorerChanged) {
    // Nothing to mark stale: cached rows keep their current judgment.
  } else if (onlySavedAnswers) {
    sql(`UPDATE jobs AS j SET fit_stale=4
      WHERE j.fit_score>=0 AND j.stage IN ('found','hidden')
      AND j.hide_owner IS NOT 'closed_listing'
      AND NOT ${ALWAYS_TERMINAL_FIT_OUTCOME}
      AND NOT ${ACTIVE_OR_OPEN_APPLICATION}
      AND coalesce((SELECT json_extract(d.fit_json, '$.contextFingerprint') FROM job_details d WHERE d.job_id = j.id), '') <> ?
      AND j.fit_stale <> 4 AND NOT ${READY_FOR_FIT}`).run(fingerprint);
  } else {
    sql(`UPDATE jobs AS j SET fit_stale=4
      WHERE j.fit_score>=0 AND j.stage IN ('found','hidden')
      AND j.hide_owner IS NOT 'closed_listing'
      AND j.fit_stale NOT IN (1, 2, 4, 5)
      AND NOT ${ALWAYS_TERMINAL_FIT_OUTCOME}
      AND NOT ${ACTIVE_OR_OPEN_APPLICATION}
      AND coalesce((SELECT json_extract(d.fit_json, '$.contextFingerprint') FROM job_details d WHERE d.job_id = j.id), '') <> ?`).run(
      fingerprint,
    );
  }
  return true;
}

/** Seeing a deferred job puts its refresh in the durable fit queue. */
export function requestDeferredFits(
  sql: Statements,
  ids: readonly number[],
): number[] {
  if (!ids.length) return [];
  return (
    sql(`UPDATE jobs AS j SET fit_stale=1
      WHERE j.fit_stale=4
        AND NOT ${FIT_LOCKED_JOB}
        AND j.hide_owner IS NOT 'closed_listing'
        AND j.id IN (SELECT value FROM json_each(?))
      RETURNING id`).all(JSON.stringify(ids)) as { id: number }[]
  ).map((row) => row.id);
}

export function unscoredJobIds(sql: Statements, limit: number): number[] {
  return (
    sql(`SELECT j.id FROM jobs j
      WHERE (j.stage = 'found' OR
        (j.stage='hidden' AND (j.hide_owner='age_retention' OR j.fit_score>=0)))
        AND NOT ${ACTIVE_OR_OPEN_APPLICATION}
        AND j.hide_owner IS NOT 'closed_listing' AND ${READY_FOR_FIT}
      ORDER BY CASE WHEN j.fit_stale = 5 THEN 1 ELSE 0 END ASC,
        j.fit_score DESC, j.found_at DESC LIMIT ?`).all(limit) as {
      id: number;
    }[]
  ).map((row) => row.id);
}

/** Ready rows belonging to bulk background/explicit re-score passes (never view-deferred fit_stale=4). */
export function backgroundFitJobIds(sql: Statements, limit: number): number[] {
  return (
    sql(`SELECT j.id FROM jobs j
      WHERE (j.stage = 'found' OR
        (j.stage='hidden' AND (j.hide_owner='age_retention' OR j.fit_score>=0)))
        AND NOT ${ACTIVE_OR_OPEN_APPLICATION}
        AND j.hide_owner IS NOT 'closed_listing' AND j.fit_stale IN (2, 5)
      ORDER BY j.fit_score DESC, j.found_at DESC LIMIT ?`).all(limit) as {
      id: number;
    }[]
  ).map((row) => row.id);
}

export function filterMergedFitReadyJobIds(
  sql: Statements,
  ids: readonly number[],
): number[] {
  if (!ids.length) return [];
  // One bind even for large saves. Keep the caller's order and multiplicity.
  const rows = sql(
    `SELECT j.id FROM jobs j JOIN job_details d ON d.job_id = j.id
     WHERE j.id IN (SELECT value FROM json_each(?))
       AND ${FIT_ELIGIBLE} AND j.fit_stale <> 5`,
  ).all(JSON.stringify(ids)) as { id: number }[];
  const ready = new Set(rows.map((row) => row.id));
  return ids.filter((id) => ready.has(id));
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

/**
 * Matches only legacy automated search/vetting hide notes that explicitly state
 * an age/cutoff exclusion against the internal `postedWithin` window (e.g.
 * "Posted June 03, 2026 — clearly outside the 7-day postedWithin window (today 2026-12-08).").
 * Never matches notes saying a listing was within the window, genuine user
 * dismissals, region exclusions, or closed listings.
 */
const LEGACY_POSTED_WITHIN_NOTE_RE =
  /\b(?:outside|beyond|older\s+than|past|exceeds?|fails?|failed)\b[^.;]{0,48}\bpostedWithin\b|\bpostedWithin\b(?:\s+(?:window|cutoff|filter|limit|range))?\s+(?:exceeded|expired|violation)\b/iu;

/** Recognize exact legacy retention notes and automated postedWithin-cutoff hides. */
export function migrateHideOwners(sql: Statements): void {
  sql(`UPDATE jobs SET hide_owner=CASE
    WHEN stage_note IN ('Posted more than 7 days ago; this search kept newer listings. You can show it again.',
      'Posted more than 30 days ago; this search kept newer listings. You can show it again.') THEN 'age_retention'
    WHEN stage_note='Closed: this vacancy is no longer accepting applications.' THEN 'closed_listing'
    ELSE 'person' END WHERE stage='hidden' AND hide_owner IS NULL`).run();

  const legacyCandidates = sql(
    `SELECT j.id, j.stage_note
     FROM jobs j
     WHERE j.stage = 'hidden'
       AND j.hide_owner = 'person'
       AND j.stage_note IS NOT NULL
       AND j.stage_note LIKE '%postedWithin%'
       AND j.stage_note NOT LIKE 'Closed:%'
       AND NOT EXISTS (
         SELECT 1
         FROM job_move_items i
         JOIN job_moves m ON m.id = i.move_id
         WHERE i.job_id = j.id
           AND m.to_stage = 'hidden'
           AND m.at = j.stage_at
       )
       AND NOT EXISTS (
         SELECT 1
         FROM applications a
         WHERE a.job_id = j.id
           AND a.posting_closed = 1
       )
       AND NOT EXISTS (
         SELECT 1
         FROM resumes r
         WHERE r.job_id = j.id
           AND r.error LIKE '%The posting is closed:%'
       )`,
  ).all() as { id: number; stage_note: string }[];
  const reclassifyIds = legacyCandidates
    .filter((row) => LEGACY_POSTED_WITHIN_NOTE_RE.test(row.stage_note))
    .map((row) => row.id);
  if (reclassifyIds.length) {
    sql(
      `UPDATE jobs SET hide_owner = 'age_retention'
       WHERE id IN (SELECT value FROM json_each(?))
         AND stage = 'hidden'
         AND hide_owner = 'person'`,
    ).run(JSON.stringify(reclassifyIds));
  }
}
