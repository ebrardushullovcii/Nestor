import {
  JobFitSchema,
  type JobFitSummary,
  type JobStage,
  type RescoreSavedJobsPreview,
  type RescoreSavedScope,
} from "@nestor/contracts";
import type { Statements } from "./statements";

// fit_stale: 0 = current/cached, 1 = ready to recheck (high priority),
// 2 = legacy deferred backlog, 3 = retired legacy scorer-stale (migrated to 0),
// 4 = view-deferred (profile/goals edit on found/hidden, employer-history
// change on found, or saved-answer edit) waiting strictly for a viewport request,
// 5 = explicit user-requested fresh re-score (bypasses fingerprint reuse once).
export const READY_FOR_FIT = "(j.fit_score=-1 OR j.fit_stale IN (1,2,5))";

/**
 * Unconditionally terminal outcomes on any stage (including `found`) that
 * must never trigger automatic background fit re-scoring:
 * - closed stage note
 * - submitted or posting-closed applications
 * - archived tracker rows
 */
export const ALWAYS_TERMINAL_FIT_OUTCOME = `(
  coalesce(j.stage_note, '') LIKE 'Closed:%'
  OR EXISTS (
    SELECT 1 FROM applications a
    WHERE a.job_id = j.id
      AND (
        a.submitted_at IS NOT NULL
        OR a.posting_closed = 1
        OR a.state = 'submitted'
      )
  )
  OR EXISTS (
    SELECT 1 FROM tracker t
    WHERE t.job_id = j.id
      AND t.archived_at IS NOT NULL
  )
)`;

/**
 * Terminal/non-actionable outcomes on a job row that must never trigger
 * automatic background fit re-scoring on context updates.
 * Note: moving a job back to `found` sets any prior application row to
 * `stopped` via trigger and should allow profile edits to refresh its score,
 * so non-recoverable failed resumes and `stopped`/`failed` applications only
 * mark `shortlisted`/`resume` rows as dead/terminal.
 */
export const TERMINAL_FIT_OUTCOME = `(
  ${ALWAYS_TERMINAL_FIT_OUTCOME}
  OR (
    j.stage IN ('shortlisted', 'resume')
    AND (
      EXISTS (
        SELECT 1 FROM resumes r
        WHERE r.job_id = j.id
          AND r.state = 'failed'
          AND coalesce(r.recoverable_read, 0) = 0
      )
      OR EXISTS (
        SELECT 1 FROM applications a
        WHERE a.job_id = j.id
          AND a.state IN ('stopped', 'failed')
      )
    )
  )
)`;

/**
 * Parked `needs_you` applications are waiting on the person (e.g. CAPTCHA or
 * custom form question), so scorer bumps and employer-history updates should
 * not eagerly auto-rescore them; profile/goals edits leave them view-deferred.
 */
export const PARKED_NEEDS_YOU_APPLICATION = `EXISTS (
  SELECT 1 FROM applications a
  WHERE a.job_id = j.id
    AND a.state = 'needs_you'
)`;

/**
 * Unresolved `needs_you` and `uncertain` applications stay parked during
 * global scorer/profile context bumps (`syncFitContext`) so they are not
 * auto-queued, while `uncertain` still responds to employer-history updates.
 */
const PARKED_CONTEXT_SYNC_APPLICATION = `EXISTS (
  SELECT 1 FROM applications a
  WHERE a.job_id = j.id
    AND a.state IN ('needs_you', 'uncertain')
)`;

/** Genuinely actionable `shortlisted`/`resume` rows eligible for eager auto-rescore. */
export const ACTIONABLE_PIPELINE_JOB = `(
  j.stage IN ('shortlisted', 'resume')
  AND NOT ${TERMINAL_FIT_OUTCOME}
  AND NOT ${PARKED_CONTEXT_SYNC_APPLICATION}
)`;

const RESCORE_BATCH_TOKENS = 50_000;
const RESCORE_BATCH_JOBS = 48;
const RESCORE_CHARS_PER_TOKEN = 3.5;
const RESCORE_BATCH_JOB_MARGIN_TOKENS = 500;
const RESCORE_WIRE_JOB_WRAPPER_TOKENS = 120;
const RESCORE_BASE_PREFIX_TOKENS = 2_400;
const RESCORE_MIN_BATCH_ROOM_TOKENS = 5_000;
const RESCORE_OUTPUT_TOKENS_PER_JOB = 1_000;
const RESCORE_RATE_INPUT_UNCACHED_PER_1M = 0.15;
const RESCORE_RATE_INPUT_CACHED_PER_1M = 0.003;
const RESCORE_RATE_OUTPUT_PER_1M = 0.6;
const RESCORE_OPENCODE_GO_ALLOWANCE_MULTIPLIER = 0.6;
const RESCORE_MODEL_LABEL = "deepseek-v4.1-flash";

export interface LegacyFitContext {
  fingerprint: string;
  scoringFingerprint: string;
}

export type LegacyFitContextInput =
  | LegacyFitContext
  | readonly LegacyFitContext[];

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
  sql(`INSERT INTO fit_context(id,fingerprint,scoring_fingerprint) VALUES (1,?,?)
    ON CONFLICT(id) DO UPDATE SET fingerprint=excluded.fingerprint,
    scoring_fingerprint=excluded.scoring_fingerprint`).run(
    fingerprint,
    scoringFingerprint,
  );
  // Scorer-version bump: auto-rescore only genuinely actionable
  // shortlisted/resume rows (fit_stale=1), skipping dead/terminal/parked rows
  // (failed pre-resume vets, submitted/stopped/failed/uncertain/needs_you apps,
  // archived tracker entries, closed notes), and leave found/hidden cached at
  // their existing fit_stale (0 for cached rows).
  // Saved-answer-only edits stay view-deferred (fit_stale=4) on non-terminal rows.
  // Profile / Search Goals edits auto-rescore actionable shortlisted/resume
  // (fit_stale=1), view-defer non-terminal found/hidden and parked needs_you
  // rows (fit_stale=4), skip terminal rows altogether, and preserve any row
  // already queued for a listing edit or explicit user re-score.
  if (scorerChanged) {
    sql(`UPDATE jobs AS j SET fit_stale=CASE WHEN j.fit_stale=5 THEN 5 ELSE 1 END
      WHERE j.fit_score>=0 AND ${ACTIONABLE_PIPELINE_JOB}
      AND j.hide_owner IS NOT 'closed_listing'`).run();
  } else if (onlySavedAnswers) {
    sql(`UPDATE jobs AS j SET fit_stale=4
      WHERE j.fit_score>=0 AND j.stage IN ('found','shortlisted','resume','hidden')
      AND j.hide_owner IS NOT 'closed_listing'
      AND NOT ${TERMINAL_FIT_OUTCOME}
      AND j.fit_stale <> 4 AND NOT ${READY_FOR_FIT}`).run();
  } else {
    sql(`UPDATE jobs AS j SET fit_stale=CASE
        WHEN j.fit_stale = 5 THEN 5
        WHEN ${ACTIONABLE_PIPELINE_JOB} THEN 1
        WHEN j.fit_stale IN (1,2) THEN j.fit_stale
        ELSE 4
      END
      WHERE j.fit_score>=0 AND j.stage IN ('found','shortlisted','resume','hidden')
      AND j.hide_owner IS NOT 'closed_listing'
      AND NOT ${TERMINAL_FIT_OUTCOME}`).run();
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
    sql(`UPDATE jobs SET fit_stale=1 WHERE fit_stale=4 AND stage<>'applied'
      AND hide_owner IS NOT 'closed_listing'
      AND id IN (SELECT value FROM json_each(?)) RETURNING id`).all(
      JSON.stringify(ids),
    ) as { id: number }[]
  ).map((row) => row.id);
}

export function unscoredJobIds(sql: Statements, limit: number): number[] {
  return (
    sql(`SELECT j.id FROM jobs j
      WHERE (j.stage IN ('found','shortlisted','resume') OR
        (j.stage='hidden' AND (j.hide_owner='age_retention' OR j.fit_score>=0)))
        AND j.hide_owner IS NOT 'closed_listing' AND ${READY_FOR_FIT}
      ORDER BY j.stage IN ('shortlisted','resume') DESC,
        CASE WHEN j.fit_stale = 5 THEN 1 ELSE 0 END ASC,
        j.fit_score DESC, j.found_at DESC LIMIT ?`).all(limit) as {
      id: number;
    }[]
  ).map((row) => row.id);
}

/** Ready rows belonging to bulk background/explicit re-score passes (never view-deferred fit_stale=4). */
export function backgroundFitJobIds(sql: Statements, limit: number): number[] {
  return (
    sql(`SELECT j.id FROM jobs j
      WHERE (j.stage IN ('found','shortlisted','resume') OR
        (j.stage='hidden' AND (j.hide_owner='age_retention' OR j.fit_score>=0)))
        AND j.hide_owner IS NOT 'closed_listing' AND j.fit_stale IN (2, 5)
      ORDER BY j.fit_score DESC, j.found_at DESC LIMIT ?`).all(limit) as {
      id: number;
    }[]
  ).map((row) => row.id);
}

function roundUsd(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function savedRescoreWhere(scope: RescoreSavedScope): string {
  const stageFilter =
    scope === "found_and_hidden"
      ? "(j.stage = 'found' OR (j.stage = 'hidden' AND (j.hide_owner = 'age_retention' OR j.fit_score >= 0)))"
      : "j.stage = 'found'";
  return `${stageFilter} AND j.hide_owner IS NOT 'closed_listing' AND coalesce(j.stage_note, '') NOT LIKE 'Closed:%'`;
}

function estimateFitPrefixTokens(sql: Statements): number {
  const row = sql(
    `SELECT
       coalesce((SELECT sum(length(value)) FROM profile_items), 0) +
       coalesce((SELECT length(body) FROM profile_resume_text WHERE id = 1), 0) +
       coalesce((SELECT sum(length(prompt) + length(answer)) FROM form_answers), 0)
       AS chars`,
  ).get() as { chars: number } | undefined;
  const chars = row?.chars ?? 0;
  return Math.min(
    RESCORE_BATCH_TOKENS - RESCORE_MIN_BATCH_ROOM_TOKENS,
    Math.ceil(chars / RESCORE_CHARS_PER_TOKEN) + RESCORE_BASE_PREFIX_TOKENS,
  );
}

export interface RescorePreviewRouteInfo {
  model?: string | null;
  provider?: string | null;
}

function isOpenCodeGoProvider(provider: string): boolean {
  if (!provider) return false;
  try {
    const parsed = new URL(provider);
    const host = parsed.hostname.toLowerCase();
    const isOpenCodeHost =
      host === "opencode.ai" || host.endsWith(".opencode.ai");
    return isOpenCodeHost && /\/go(?:\/|$)/iu.test(parsed.pathname);
  } catch {
    return /^opencode[\s_-]+go$/iu.test(provider);
  }
}

function describeRescorePricing(route?: RescorePreviewRouteInfo): {
  modelLabel: string;
  pricingAssumption: string;
  usesBaselinePricing: boolean;
} {
  const configuredModel = route?.model?.trim() || "";
  const configuredProvider = route?.provider?.trim() || "";
  const isFlash =
    Boolean(configuredModel) &&
    /deepseek[-_.\s]?v4\.1[-_.\s]?flash/iu.test(configuredModel);
  const isOpenCodeGo = isOpenCodeGoProvider(configuredProvider);
  if (isFlash && isOpenCodeGo) {
    return {
      modelLabel: configuredModel,
      pricingAssumption:
        "Estimated from off-peak OpenCode Go Flash rates ($0.15/1M uncached in, $0.003/1M cached in, $0.60/1M out, 0.6× allowance); peak or plan multipliers may differ.",
      usesBaselinePricing: false,
    };
  }
  const activeLabel = configuredModel || RESCORE_MODEL_LABEL;
  return {
    modelLabel: activeLabel,
    pricingAssumption: configuredModel
      ? `Estimated using OpenCode Go Flash baseline rates; your configured scorer (${activeLabel}) may bill at different rates.`
      : "Estimated using OpenCode Go Flash baseline rates ($0.15/1M uncached in, $0.003/1M cached in, $0.60/1M out, 0.6× allowance); active scorer pricing could not be verified and may differ.",
    usesBaselinePricing: true,
  };
}

export function previewSavedJobsRescore(
  sql: Statements,
  scope: RescoreSavedScope = "found",
  route?: RescorePreviewRouteInfo,
): RescoreSavedJobsPreview {
  const where = savedRescoreWhere(scope);
  const pricing = describeRescorePricing(route);
  const stats = sql(
    `SELECT
       count(*) AS rowCount,
       coalesce(sum(CASE WHEN j.stage = 'found' THEN 1 ELSE 0 END), 0) AS foundCount,
       coalesce(sum(CASE WHEN j.stage = 'hidden' THEN 1 ELSE 0 END), 0) AS hiddenCount,
       coalesce(sum(CASE WHEN j.fit_score >= 0 AND j.fit_stale = 0 THEN 1 ELSE 0 END), 0) AS cachedCount,
       coalesce(sum(CASE WHEN j.fit_score >= 0 AND j.fit_stale = 4 THEN 1 ELSE 0 END), 0) AS deferredCount,
       coalesce(sum(CASE WHEN ${READY_FOR_FIT} THEN 1 ELSE 0 END), 0) AS alreadyQueuedCount,
       coalesce(sum(length(d.description) + length(j.title) + length(j.location)), 0) AS totalListingChars
     FROM jobs j
     JOIN job_details d ON d.job_id = j.id
     WHERE ${where}
       AND (${READY_FOR_FIT} OR (j.fit_score >= 0 AND j.fit_stale IN (0, 4)))`,
  ).get() as {
    rowCount: number;
    foundCount: number;
    hiddenCount: number;
    cachedCount: number;
    deferredCount: number;
    alreadyQueuedCount: number;
    totalListingChars: number;
  };
  const rowCount = stats.rowCount;
  if (rowCount === 0) {
    return {
      scope,
      rowCount: 0,
      foundCount: 0,
      hiddenCount: 0,
      cachedCount: 0,
      deferredCount: 0,
      alreadyQueuedCount: 0,
      estimatedBatches: 0,
      estimatedInputTokens: 0,
      estimatedCachedInputTokens: 0,
      estimatedOutputTokens: 0,
      estimatedListCostUsd: 0,
      estimatedAllowanceUsd: 0,
      ...pricing,
    };
  }
  const prefixTokens = estimateFitPrefixTokens(sql);
  const roomPerBatch = Math.max(
    RESCORE_MIN_BATCH_ROOM_TOKENS,
    RESCORE_BATCH_TOKENS - prefixTokens,
  );
  const totalBatchJobTokens =
    Math.ceil(stats.totalListingChars / RESCORE_CHARS_PER_TOKEN) +
    rowCount * RESCORE_BATCH_JOB_MARGIN_TOKENS;
  const estimatedBatches = Math.min(
    rowCount,
    Math.max(
      1,
      Math.ceil(rowCount / RESCORE_BATCH_JOBS),
      Math.ceil(totalBatchJobTokens / roomPerBatch),
    ),
  );
  const uncachedInputTokens =
    prefixTokens +
    Math.ceil(stats.totalListingChars / RESCORE_CHARS_PER_TOKEN) +
    rowCount * RESCORE_WIRE_JOB_WRAPPER_TOKENS;
  const estimatedCachedInputTokens =
    estimatedBatches > 1 ? (estimatedBatches - 1) * prefixTokens : 0;
  const estimatedInputTokens = uncachedInputTokens + estimatedCachedInputTokens;
  const estimatedOutputTokens = rowCount * RESCORE_OUTPUT_TOKENS_PER_JOB;
  const rawListCostUsd =
    (uncachedInputTokens / 1_000_000) * RESCORE_RATE_INPUT_UNCACHED_PER_1M +
    (estimatedCachedInputTokens / 1_000_000) *
      RESCORE_RATE_INPUT_CACHED_PER_1M +
    (estimatedOutputTokens / 1_000_000) * RESCORE_RATE_OUTPUT_PER_1M;
  return {
    scope,
    rowCount,
    foundCount: stats.foundCount,
    hiddenCount: stats.hiddenCount,
    cachedCount: stats.cachedCount,
    deferredCount: stats.deferredCount,
    alreadyQueuedCount: stats.alreadyQueuedCount,
    estimatedBatches,
    estimatedInputTokens,
    estimatedCachedInputTokens,
    estimatedOutputTokens,
    estimatedListCostUsd: roundUsd(rawListCostUsd),
    estimatedAllowanceUsd: roundUsd(
      rawListCostUsd * RESCORE_OPENCODE_GO_ALLOWANCE_MULTIPLIER,
    ),
    ...pricing,
  };
}

export function queueSavedJobsRescore(
  sql: Statements,
  scope: RescoreSavedScope = "found",
): { queued: number; alreadyQueued: number; stages: JobStage[] } {
  const where = savedRescoreWhere(scope);
  const { alreadyQueued } = sql(
    `SELECT count(*) AS alreadyQueued FROM jobs j
     WHERE ${where} AND ${READY_FOR_FIT}`,
  ).get() as { alreadyQueued: number };
  // Mark newly queued (fit_stale IN (0, 4)) AND upgrade already-queued scored
  // rows (fit_stale IN (1, 2)) to fit_stale = 5 so explicit user re-scores
  // always request a fresh judgment instead of reusing the prior fingerprint,
  // while keeping cached fit_score/fit_summary visible until new scores arrive.
  const updated = sql(
    `UPDATE jobs AS j SET fit_stale = 5
     WHERE ${where} AND j.fit_score >= 0 AND j.fit_stale IN (0, 4)
     RETURNING stage`,
  ).all() as { stage: JobStage }[];
  const upgraded = sql(
    `UPDATE jobs AS j SET fit_stale = 5
     WHERE ${where} AND j.fit_score >= 0 AND j.fit_stale IN (1, 2)
     RETURNING stage`,
  ).all() as { stage: JobStage }[];
  const stages = [
    ...new Set([...updated, ...upgraded].map((row) => row.stage)),
  ];
  return { queued: updated.length, alreadyQueued, stages };
}

export function fitCounts(sql: Statements): {
  checking: number;
  rechecking: number;
} {
  return sql(`SELECT count(*) AS checking,
    coalesce(sum(CASE WHEN fit_score >= 0 THEN 1 ELSE 0 END),0) AS rechecking
    FROM jobs j
    WHERE j.stage='found' AND j.hide_owner IS NOT 'closed_listing' AND ${READY_FOR_FIT}`).get() as {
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

/**
 * Restores legacy `age_retention`-hidden rows when an active-openings feed
 * confirms their URL is still live and open. Never touches user dismissals
 * (`hide_owner = 'person'`) or upstream closures (`hide_owner = 'closed_listing'`).
 */
export function restoreAgeHiddenUrls(
  sql: Statements,
  urls: readonly string[],
): { restoredIds: number[]; needsFitIds: number[] } {
  if (!urls.length) return { restoredIds: [], needsFitIds: [] };
  const rows = sql(`SELECT DISTINCT j.id, j.fit_score, j.fit_stale
    FROM jobs j
    WHERE j.stage = 'hidden' AND j.hide_owner = 'age_retention'
      AND (
        j.url IN (SELECT value FROM json_each(?))
        OR EXISTS (
          SELECT 1 FROM job_sightings s
          WHERE s.job_id = j.id AND s.url IN (SELECT value FROM json_each(?))
        )
      )`).all(JSON.stringify(urls), JSON.stringify(urls)) as {
    id: number;
    fit_score: number;
    fit_stale: number;
  }[];
  if (!rows.length) return { restoredIds: [], needsFitIds: [] };
  const restoredIds = rows.map((row) => row.id);
  sql(`UPDATE jobs SET stage='found',stage_at=?,stage_note=NULL,hide_owner=NULL
    WHERE id IN (SELECT value FROM json_each(?))
      AND stage='hidden' AND hide_owner='age_retention'`).run(
    Date.now(),
    JSON.stringify(restoredIds),
  );
  const needsFitIds = rows
    .filter(
      (row) =>
        row.fit_score < 0 ||
        row.fit_stale === 1 ||
        row.fit_stale === 2 ||
        row.fit_stale === 5,
    )
    .map((row) => row.id);
  return { restoredIds, needsFitIds };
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
