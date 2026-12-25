import {
  JobFitSchema,
  type JobFitSummary,
  type JobStage,
  type RescoreSavedJobsPreview,
  type RescoreSavedScope,
} from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";
import type { Statements } from "./statements";

// fit_stale: 0 = current/cached, 1 = ready to recheck (high priority),
// 2 = legacy deferred backlog, 3 = retired legacy scorer-stale (migrated to 0),
// 4 = view-deferred (profile/goals edit on found/hidden, employer-history
// change on found, or saved-answer edit) until viewed or picked by Daily,
// 5 = explicit user-requested fresh re-score (bypasses fingerprint reuse once).
export const READY_FOR_FIT = "(j.fit_score=-1 OR j.fit_stale IN (1,2,5))";

/**
 * Active or open applications whose job fit score must stay locked against
 * automatic background re-scoring so mid-lifecycle scores never drift.
 */
export const ACTIVE_OR_OPEN_APPLICATION = `EXISTS (
  SELECT 1 FROM applications a
  WHERE a.job_id = j.id
    AND (
      a.submitted_at IS NOT NULL
      OR a.state IN ('queued', 'running', 'submitting', 'needs_you', 'ready', 'submitted', 'uncertain')
    )
)`;

/**
 * Jobs past `found` (`shortlisted`, `resume`, `applied`) or holding an active
 * or open application are never marked `fit_stale` or re-scored in `fit_batch`.
 */
export const FIT_LOCKED_JOB = `(
  j.stage IN ('shortlisted', 'resume', 'applied')
  OR ${ACTIVE_OR_OPEN_APPLICATION}
)`;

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
const RESCORE_EMBER_RATE_INPUT_UNCACHED_PER_1M = 0.07;
const RESCORE_EMBER_RATE_INPUT_CACHED_PER_1M = 0.002;
const RESCORE_EMBER_RATE_OUTPUT_PER_1M = 0.35;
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

/** Shared with getJobForFit. Explicit bulk re-scores stay in its queue. */
export const FIT_ELIGIBLE = `NOT ${FIT_LOCKED_JOB}
  AND j.hide_owner IS NOT 'closed_listing' AND ${READY_FOR_FIT}`;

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

function roundUsd(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function savedRescoreWhere(scope: RescoreSavedScope): string {
  const stageFilter =
    scope === "found_and_hidden"
      ? "(j.stage = 'found' OR (j.stage = 'hidden' AND (j.hide_owner = 'age_retention' OR j.fit_score >= 0)))"
      : "j.stage = 'found'";
  const staleFilter =
    scope === "missing_and_stale"
      ? ` AND (${READY_FOR_FIT} OR (j.fit_score >= 0 AND j.fit_stale = 4))`
      : "";
  return `${stageFilter}${staleFilter} AND NOT ${ACTIVE_OR_OPEN_APPLICATION} AND j.hide_owner IS NOT 'closed_listing' AND coalesce(j.stage_note, '') NOT LIKE 'Closed:%'`;
}

export const RESCORABLE_FIT = `(${READY_FOR_FIT} OR (j.fit_score >= 0 AND j.fit_stale IN (0, 4)))`;

function rescoreRows(scope: RescoreSavedScope, ids?: readonly number[]) {
  const base = savedRescoreWhere(scope);
  return ids === undefined
    ? { where: base, params: [] }
    : {
        where: `${base} AND j.id IN (SELECT value FROM json_each(?))`,
        params: [JSON.stringify(ids)],
      };
}

/** Resolve an empty confirmation without reading descriptions or starting AI. */
export function hasSavedJobsToRescore(
  sql: Statements,
  scope: RescoreSavedScope,
  ids?: readonly number[],
) {
  const { where, params } = rescoreRows(scope, ids);
  return Boolean(
    sql(`SELECT 1 FROM jobs j JOIN job_details d ON d.job_id=j.id
         WHERE ${where} AND ${RESCORABLE_FIT} LIMIT 1`).get(...params),
  );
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
  rateInputUncachedPer1M: number;
  rateInputCachedPer1M: number;
  rateOutputPer1M: number;
  allowanceMultiplier: number;
} {
  const configuredModel = route?.model?.trim() || "";
  const configuredProvider = route?.provider?.trim() || "";
  const isOpenCodeGo = isOpenCodeGoProvider(configuredProvider);
  const isEmberFree =
    Boolean(configuredModel) &&
    /muse[-_.\s]?ember[-_.\s]?1\.1[-_.\s]?free/iu.test(configuredModel);
  if (isEmberFree && isOpenCodeGo) {
    return {
      modelLabel: configuredModel,
      pricingAssumption:
        "Estimated at $0 during the OpenCode Go Muse Ember 1.1 Free window; published paid rates ($0.07/1M uncached in, $0.002/1M cached in, $0.35/1M out) apply once billed.",
      usesBaselinePricing: false,
      rateInputUncachedPer1M: 0,
      rateInputCachedPer1M: 0,
      rateOutputPer1M: 0,
      allowanceMultiplier: 0,
    };
  }
  const isEmberPaid =
    Boolean(configuredModel) &&
    !isEmberFree &&
    /muse[-_.\s]?ember[-_.\s]?1\.1/iu.test(configuredModel);
  if (isEmberPaid) {
    return {
      modelLabel: configuredModel,
      pricingAssumption: isOpenCodeGo
        ? "Estimated from OpenCode Go Muse Ember 1.1 paid rates ($0.07/1M uncached in, $0.002/1M cached in, $0.35/1M out, 0.6× allowance); peak or plan multipliers may differ."
        : "Estimated from published Muse Ember 1.1 paid rates ($0.07/1M uncached in, $0.002/1M cached in, $0.35/1M out); provider or plan multipliers may differ.",
      usesBaselinePricing: false,
      rateInputUncachedPer1M: RESCORE_EMBER_RATE_INPUT_UNCACHED_PER_1M,
      rateInputCachedPer1M: RESCORE_EMBER_RATE_INPUT_CACHED_PER_1M,
      rateOutputPer1M: RESCORE_EMBER_RATE_OUTPUT_PER_1M,
      allowanceMultiplier: isOpenCodeGo
        ? RESCORE_OPENCODE_GO_ALLOWANCE_MULTIPLIER
        : 1,
    };
  }
  const isFlash =
    Boolean(configuredModel) &&
    /deepseek[-_.\s]?v4\.1[-_.\s]?flash/iu.test(configuredModel);
  if (isFlash && isOpenCodeGo) {
    return {
      modelLabel: configuredModel,
      pricingAssumption:
        "Estimated from off-peak OpenCode Go Flash rates ($0.15/1M uncached in, $0.003/1M cached in, $0.60/1M out, 0.6× allowance); peak or plan multipliers may differ.",
      usesBaselinePricing: false,
      rateInputUncachedPer1M: RESCORE_RATE_INPUT_UNCACHED_PER_1M,
      rateInputCachedPer1M: RESCORE_RATE_INPUT_CACHED_PER_1M,
      rateOutputPer1M: RESCORE_RATE_OUTPUT_PER_1M,
      allowanceMultiplier: RESCORE_OPENCODE_GO_ALLOWANCE_MULTIPLIER,
    };
  }
  const activeLabel = configuredModel || RESCORE_MODEL_LABEL;
  return {
    modelLabel: activeLabel,
    pricingAssumption: configuredModel
      ? `Estimated using OpenCode Go Flash baseline rates; your configured scorer (${activeLabel}) may bill at different rates.`
      : "Estimated using OpenCode Go Flash baseline rates ($0.15/1M uncached in, $0.003/1M cached in, $0.60/1M out, 0.6× allowance); active scorer pricing could not be verified and may differ.",
    usesBaselinePricing: true,
    rateInputUncachedPer1M: RESCORE_RATE_INPUT_UNCACHED_PER_1M,
    rateInputCachedPer1M: RESCORE_RATE_INPUT_CACHED_PER_1M,
    rateOutputPer1M: RESCORE_RATE_OUTPUT_PER_1M,
    allowanceMultiplier: RESCORE_OPENCODE_GO_ALLOWANCE_MULTIPLIER,
  };
}

export function previewSavedJobsRescore(
  sql: Statements,
  scope: RescoreSavedScope = "found",
  route?: RescorePreviewRouteInfo,
  ids?: readonly number[],
): RescoreSavedJobsPreview {
  const { where, params } = rescoreRows(scope, ids);
  const {
    rateInputUncachedPer1M,
    rateInputCachedPer1M,
    rateOutputPer1M,
    allowanceMultiplier,
    ...pricingMeta
  } = describeRescorePricing(route);
  const stats = sql(
    `SELECT
       count(*) AS rowCount,
       coalesce(sum(CASE WHEN j.stage = 'found' THEN 1 ELSE 0 END), 0) AS foundCount,
       coalesce(sum(CASE WHEN j.stage = 'hidden' THEN 1 ELSE 0 END), 0) AS hiddenCount,
       coalesce(sum(CASE WHEN j.fit_score >= 0 AND j.fit_stale = 0 THEN 1 ELSE 0 END), 0) AS cachedCount,
       coalesce(sum(CASE WHEN j.fit_score >= 0 AND j.fit_stale = 4 THEN 1 ELSE 0 END), 0) AS deferredCount,
       coalesce(sum(CASE WHEN j.fit_score < 0 THEN 1 ELSE 0 END), 0) AS unscoredCount,
       coalesce(sum(CASE WHEN ${READY_FOR_FIT} THEN 1 ELSE 0 END), 0) AS alreadyQueuedCount,
       coalesce(sum(length(d.description) + length(j.title) + length(j.location)), 0) AS totalListingChars
     FROM jobs j
     JOIN job_details d ON d.job_id = j.id
     WHERE ${where}
       AND ${RESCORABLE_FIT}`,
  ).get(...params) as {
    rowCount: number;
    foundCount: number;
    hiddenCount: number;
    cachedCount: number;
    deferredCount: number;
    unscoredCount: number;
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
      unscoredCount: 0,
      estimatedBatches: 0,
      estimatedInputTokens: 0,
      estimatedCachedInputTokens: 0,
      estimatedOutputTokens: 0,
      estimatedListCostUsd: 0,
      estimatedAllowanceUsd: 0,
      ...pricingMeta,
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
    (uncachedInputTokens / 1_000_000) * rateInputUncachedPer1M +
    (estimatedCachedInputTokens / 1_000_000) * rateInputCachedPer1M +
    (estimatedOutputTokens / 1_000_000) * rateOutputPer1M;
  return {
    scope,
    rowCount,
    foundCount: stats.foundCount,
    hiddenCount: stats.hiddenCount,
    cachedCount: stats.cachedCount,
    deferredCount: stats.deferredCount,
    alreadyQueuedCount: stats.alreadyQueuedCount,
    unscoredCount: stats.unscoredCount,
    estimatedBatches,
    estimatedInputTokens,
    estimatedCachedInputTokens,
    estimatedOutputTokens,
    estimatedListCostUsd: roundUsd(rawListCostUsd),
    estimatedAllowanceUsd: roundUsd(rawListCostUsd * allowanceMultiplier),
    ...pricingMeta,
  };
}

export function queueSavedJobsRescore(
  sql: Statements,
  scope: RescoreSavedScope = "found",
  ids?: readonly number[],
): { queued: number; alreadyQueued: number; stages: JobStage[] } {
  const { where, params } = rescoreRows(scope, ids);
  const { alreadyQueued } = sql(
    `SELECT count(*) AS alreadyQueued FROM jobs j
     WHERE ${where} AND ${READY_FOR_FIT}`,
  ).get(...params) as { alreadyQueued: number };
  if (scope === "missing_and_stale") {
    // Promote only view-deferred stale Found rows (fit_stale = 4) into the
    // ready queue (fit_stale = 1). Already-current rows stay untouched and
    // reverted inputs can still reuse a matching fingerprint.
    const promoted = sql(
      `UPDATE jobs AS j SET fit_stale = 1
       WHERE ${where} AND j.fit_score >= 0 AND j.fit_stale = 4
       RETURNING stage`,
    ).all(...params) as { stage: JobStage }[];
    return {
      queued: promoted.length,
      alreadyQueued,
      stages: [...new Set(promoted.map((row) => row.stage))],
    };
  }
  // Mark newly queued (fit_stale IN (0, 4)) AND upgrade already-queued scored
  // rows (fit_stale IN (1, 2)) to fit_stale = 5 so explicit user re-scores
  // always request a fresh judgment instead of reusing the prior fingerprint,
  // while keeping cached fit_score/fit_summary visible until new scores arrive.
  const updated = sql(
    `UPDATE jobs AS j SET fit_stale = 5
     WHERE ${where} AND j.fit_score >= 0 AND j.fit_stale IN (0, 4)
     RETURNING stage`,
  ).all(...params) as { stage: JobStage }[];
  const upgraded = sql(
    `UPDATE jobs AS j SET fit_stale = 5
     WHERE ${where} AND j.fit_score >= 0 AND j.fit_stale IN (1, 2)
     RETURNING stage`,
  ).all(...params) as { stage: JobStage }[];
  const stages = [
    ...new Set([...updated, ...upgraded].map((row) => row.stage)),
  ];
  return { queued: updated.length, alreadyQueued, stages };
}

interface FitCountsSnapshot {
  revision: string;
  checking: number;
  rechecking: number;
  deferred: number;
}

type AgeHiddenRow = {
  id: number;
  fit_score: number;
  fit_stale: number;
};

interface AgeHiddenCacheSnapshot {
  revision: string;
  byUrl: Map<string, AgeHiddenRow[]>;
}

interface FitCountsCacheState {
  db: DatabaseSync;
  installEpoch: number;
  snapshot: FitCountsSnapshot | null;
  ageHiddenInstallEpoch: number;
  ageHidden: AgeHiddenCacheSnapshot | null;
}

const fitCountsCaches = new WeakMap<Statements, FitCountsCacheState>();
let nextFitCountsEpoch = 1;

export function registerFitCountsCache(sql: Statements, db: DatabaseSync): void {
  fitCountsCaches.set(sql, {
    db,
    installEpoch: 0,
    snapshot: null,
    ageHiddenInstallEpoch: 0,
    ageHidden: null,
  });
}

export function releaseFitCountsCache(sql: Statements): void {
  const state = fitCountsCaches.get(sql);
  if (state) {
    state.snapshot = null;
    state.ageHidden = null;
  }
}

function fitCountsRevision(sql: Statements, state: FitCountsCacheState): string {
  if (
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name='fit_counts_applications_update'",
    ).get()
  ) {
    state.db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS fit_counts_revision (revision INTEGER NOT NULL);
      DELETE FROM temp.fit_counts_revision;
      INSERT INTO temp.fit_counts_revision VALUES (total_changes() + 1);

      DROP TRIGGER IF EXISTS temp.fit_counts_jobs_insert;
      DROP TRIGGER IF EXISTS temp.fit_counts_jobs_delete;
      DROP TRIGGER IF EXISTS temp.fit_counts_jobs_update;
      CREATE TEMP TRIGGER fit_counts_jobs_insert AFTER INSERT ON main.jobs
        WHEN NEW.stage = 'found'
        BEGIN UPDATE fit_counts_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER fit_counts_jobs_delete AFTER DELETE ON main.jobs
        WHEN OLD.stage = 'found'
        BEGIN UPDATE fit_counts_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER fit_counts_jobs_update
        AFTER UPDATE OF id, stage, fit_score, fit_stale, hide_owner, stage_note, rowid, _rowid_, oid ON main.jobs
        WHEN (OLD.id IS NOT NEW.id
          OR OLD.stage IS NOT NEW.stage
          OR OLD.fit_score IS NOT NEW.fit_score
          OR OLD.fit_stale IS NOT NEW.fit_stale
          OR OLD.hide_owner IS NOT NEW.hide_owner
          OR OLD.stage_note IS NOT NEW.stage_note)
          AND (OLD.stage = 'found' OR NEW.stage = 'found')
        BEGIN UPDATE fit_counts_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.fit_counts_applications_insert;
      DROP TRIGGER IF EXISTS temp.fit_counts_applications_delete;
      DROP TRIGGER IF EXISTS temp.fit_counts_applications_update;
      CREATE TEMP TRIGGER fit_counts_applications_insert AFTER INSERT ON main.applications
        WHEN NEW.submitted_at IS NOT NULL
          OR NEW.state IN ('queued', 'running', 'submitting', 'needs_you', 'ready', 'submitted', 'uncertain')
        BEGIN UPDATE fit_counts_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER fit_counts_applications_delete AFTER DELETE ON main.applications
        WHEN OLD.submitted_at IS NOT NULL
          OR OLD.state IN ('queued', 'running', 'submitting', 'needs_you', 'ready', 'submitted', 'uncertain')
        BEGIN UPDATE fit_counts_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER fit_counts_applications_update
        AFTER UPDATE OF job_id, submitted_at, state, rowid, _rowid_, oid ON main.applications
        WHEN OLD.job_id IS NOT NEW.job_id
          OR (OLD.submitted_at IS NULL) IS NOT (NEW.submitted_at IS NULL)
          OR OLD.state IS NOT NEW.state
        BEGIN UPDATE fit_counts_revision SET revision = total_changes() + 1; END;
    `);
    state.installEpoch = nextFitCountsEpoch++;
  }
  const row = sql(
    "SELECT r.revision || ':' || data_version AS version FROM temp.fit_counts_revision r, pragma_data_version",
  ).get() as { version: string };
  return `${state.installEpoch}:${row.version}`;
}

function queryFitCountSnapshot(sql: Statements): {
  checking: number;
  rechecking: number;
  deferred: number;
} {
  return sql(`SELECT
    coalesce(sum(CASE WHEN ${READY_FOR_FIT} THEN 1 ELSE 0 END), 0) AS checking,
    coalesce(sum(CASE WHEN ${READY_FOR_FIT} AND j.fit_score >= 0 THEN 1 ELSE 0 END), 0) AS rechecking,
    coalesce(sum(CASE WHEN j.fit_score >= 0 AND j.fit_stale = 4
      AND coalesce(j.stage_note, '') NOT LIKE 'Closed:%' THEN 1 ELSE 0 END), 0) AS deferred
    FROM jobs j
    WHERE j.stage = 'found'
      AND NOT ${ACTIVE_OR_OPEN_APPLICATION}
      AND j.hide_owner IS NOT 'closed_listing'
      AND (${READY_FOR_FIT} OR (j.fit_score >= 0 AND j.fit_stale = 4))`).get() as {
    checking: number;
    rechecking: number;
    deferred: number;
  };
}

function loadFitCountSnapshot(sql: Statements): {
  checking: number;
  rechecking: number;
  deferred: number;
} {
  const state = fitCountsCaches.get(sql);
  if (!state) return queryFitCountSnapshot(sql);
  const revision = fitCountsRevision(sql, state);
  if (!state.snapshot || state.snapshot.revision !== revision) {
    state.snapshot = {
      revision,
      ...queryFitCountSnapshot(sql),
    };
  }
  return state.snapshot;
}

export function fitCounts(sql: Statements): {
  checking: number;
  rechecking: number;
} {
  const snapshot = loadFitCountSnapshot(sql);
  return { checking: snapshot.checking, rechecking: snapshot.rechecking };
}

/** Open Found jobs with an earlier view-deferred score (fit_stale = 4). */
export function deferredFitCount(sql: Statements): number {
  return loadFitCountSnapshot(sql).deferred;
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

function ageHiddenRevision(
  sql: Statements,
  state: FitCountsCacheState,
): string {
  if (
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name='age_hidden_sightings_update'",
    ).get()
  ) {
    state.db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS age_hidden_revision (revision INTEGER NOT NULL);
      DELETE FROM temp.age_hidden_revision;
      INSERT INTO temp.age_hidden_revision VALUES (total_changes() + 1);

      DROP TRIGGER IF EXISTS temp.age_hidden_jobs_insert;
      DROP TRIGGER IF EXISTS temp.age_hidden_jobs_delete;
      DROP TRIGGER IF EXISTS temp.age_hidden_jobs_update;
      CREATE TEMP TRIGGER age_hidden_jobs_insert AFTER INSERT ON main.jobs
        WHEN NEW.stage = 'hidden' AND NEW.hide_owner = 'age_retention'
        BEGIN UPDATE age_hidden_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER age_hidden_jobs_delete AFTER DELETE ON main.jobs
        WHEN OLD.stage = 'hidden' AND OLD.hide_owner = 'age_retention'
        BEGIN UPDATE age_hidden_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER age_hidden_jobs_update
        AFTER UPDATE OF id, stage, hide_owner, url, fit_score, fit_stale, rowid, _rowid_, oid ON main.jobs
        WHEN (OLD.stage = 'hidden' AND OLD.hide_owner = 'age_retention')
          OR (NEW.stage = 'hidden' AND NEW.hide_owner = 'age_retention')
        BEGIN UPDATE age_hidden_revision SET revision = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.age_hidden_sightings_insert;
      DROP TRIGGER IF EXISTS temp.age_hidden_sightings_delete;
      DROP TRIGGER IF EXISTS temp.age_hidden_sightings_update;
      CREATE TEMP TRIGGER age_hidden_sightings_insert AFTER INSERT ON main.job_sightings
        WHEN EXISTS (
          SELECT 1 FROM main.jobs
          WHERE id = NEW.job_id AND stage = 'hidden' AND hide_owner = 'age_retention'
        )
        BEGIN UPDATE age_hidden_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER age_hidden_sightings_delete AFTER DELETE ON main.job_sightings
        WHEN EXISTS (
          SELECT 1 FROM main.jobs
          WHERE id = OLD.job_id AND stage = 'hidden' AND hide_owner = 'age_retention'
        )
        BEGIN UPDATE age_hidden_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER age_hidden_sightings_update
        AFTER UPDATE OF job_id, url ON main.job_sightings
        WHEN EXISTS (
          SELECT 1 FROM main.jobs
          WHERE id IN (OLD.job_id, NEW.job_id) AND stage = 'hidden' AND hide_owner = 'age_retention'
        )
        BEGIN UPDATE age_hidden_revision SET revision = total_changes() + 1; END;
    `);
    state.ageHiddenInstallEpoch = nextFitCountsEpoch++;
  }
  const row = sql(
    "SELECT r.revision || ':' || data_version AS version FROM temp.age_hidden_revision r, pragma_data_version",
  ).get() as { version: string };
  return `${state.ageHiddenInstallEpoch}:${row.version}`;
}

function loadAgeHiddenByUrl(sql: Statements): Map<string, AgeHiddenRow[]> {
  const byUrl = new Map<string, AgeHiddenRow[]>();
  const hiddenJobs = sql(
    `SELECT id, fit_score, fit_stale, url
     FROM jobs
     WHERE stage = 'hidden' AND hide_owner = 'age_retention'`,
  ).all() as (AgeHiddenRow & { url: string })[];
  if (!hiddenJobs.length) return byUrl;

  const byId = new Map<number, AgeHiddenRow>();
  const add = (url: string, entry: AgeHiddenRow) => {
    const list = byUrl.get(url);
    if (list) list.push(entry);
    else byUrl.set(url, [entry]);
  };
  for (const row of hiddenJobs) {
    const entry: AgeHiddenRow = {
      id: row.id,
      fit_score: row.fit_score,
      fit_stale: row.fit_stale,
    };
    byId.set(row.id, entry);
    add(row.url, entry);
  }
  const sightings = sql(
    `SELECT s.job_id, s.url
     FROM job_sightings s
     WHERE s.job_id IN (SELECT value FROM json_each(?))`,
  ).all(JSON.stringify([...byId.keys()])) as { job_id: number; url: string }[];
  for (const sighting of sightings) {
    const entry = byId.get(sighting.job_id);
    if (entry) add(sighting.url, entry);
  }
  return byUrl;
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
  let rows: AgeHiddenRow[];
  const state = fitCountsCaches.get(sql);
  if (state) {
    const revision = ageHiddenRevision(sql, state);
    if (!state.ageHidden || state.ageHidden.revision !== revision) {
      state.ageHidden = {
        revision,
        byUrl: loadAgeHiddenByUrl(sql),
      };
    }
    const { byUrl } = state.ageHidden;
    if (byUrl.size === 0) return { restoredIds: [], needsFitIds: [] };
    const matched = new Map<number, AgeHiddenRow>();
    for (const url of urls) {
      const entries = byUrl.get(url);
      if (!entries) continue;
      for (const entry of entries) matched.set(entry.id, entry);
    }
    if (matched.size === 0) return { restoredIds: [], needsFitIds: [] };
    rows = [...matched.values()];
  } else {
    if (
      !sql(
        "SELECT 1 FROM jobs WHERE stage = 'hidden' AND hide_owner = 'age_retention' LIMIT 1",
      ).get()
    ) {
      return { restoredIds: [], needsFitIds: [] };
    }
    rows = sql(`WITH wanted(url) AS (SELECT DISTINCT value FROM json_each(?))
      SELECT DISTINCT j.id, j.fit_score, j.fit_stale
      FROM jobs j
      WHERE j.stage = 'hidden' AND j.hide_owner = 'age_retention'
        AND (
          j.url IN (SELECT url FROM wanted)
          OR EXISTS (
            SELECT 1 FROM job_sightings s
            WHERE s.job_id = j.id AND s.url IN (SELECT url FROM wanted)
          )
        )`).all(JSON.stringify(urls)) as AgeHiddenRow[];
    if (!rows.length) return { restoredIds: [], needsFitIds: [] };
  }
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
