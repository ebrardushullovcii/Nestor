import {
  AiUsageRecordInputSchema,
  AiUsageSearchQuerySchema,
  AiUsageSummaryQuerySchema,
  JobSiteYieldMetricsQuerySchema,
  classifyAiUsageStage,
  type AiUsageModelBreakdown,
  type AiUsagePurposeBreakdown,
  type AiUsageRecordInput,
  type AiUsageSearchSummary,
  type AiUsageSiteBreakdown,
  type AiUsageStageBreakdown,
  type AiUsageStageBucket,
  type AiUsageSummary,
  type AiUsageWindowTotals,
  type JobSiteYieldMetrics,
  type JobSiteYieldMetricsQuery,
  type JobSiteYieldMetricsResponse,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import type { JobStore } from "./job-store";

const DAY_MS = 86_400_000;
const STAGE_ORDER: readonly AiUsageStageBucket[] = [
  "discovery",
  "fit",
  "writing",
  "apply",
  "assistant",
  "other",
];

export const AI_USAGE_SCHEMA = `
CREATE TABLE IF NOT EXISTS ai_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  purpose TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  reasoning_effort TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cached_input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  search_id TEXT,
  site_id INTEGER,
  job_id INTEGER,
  application_id INTEGER,
  status TEXT NOT NULL CHECK (status IN ('ok', 'error', 'cancelled')),
  UNIQUE (request_id, attempt)
);
CREATE INDEX IF NOT EXISTS ai_usage_created_at ON ai_usage (created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_summary_cover ON ai_usage (
  created_at DESC,
  status,
  purpose,
  provider,
  model,
  site_id,
  input_tokens,
  cached_input_tokens,
  output_tokens,
  reasoning_tokens,
  estimated_cost_usd
);
CREATE INDEX IF NOT EXISTS ai_usage_purpose ON ai_usage (purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_model ON ai_usage (model, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_site_id ON ai_usage (site_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_search_id ON ai_usage (search_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_job_id ON ai_usage (job_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_application_id ON ai_usage (application_id, created_at DESC);
CREATE INDEX IF NOT EXISTS job_sightings_by_source_id ON job_sightings (source_id, job_id);
`;

type WindowTotalsRow = {
  calls: number;
  okCalls: number;
  errorCalls: number;
  cancelledCalls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  estimatedCostUsd: number;
};

type PurposeRow = {
  purpose: string;
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  estimatedCostUsd: number;
};

type ModelRow = {
  provider: string;
  model: string;
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  estimatedCostUsd: number;
};

type SiteUsageRow = {
  siteId: number;
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  estimatedCostUsd: number;
};

type SiteYieldRow = {
  siteId: number;
  spendUsd: number;
  aiCalls: number;
  jobsFound: number;
  fit65Found: number;
  jobsOnlyHere: number;
  fit65OnlyHere: number;
  applicationsStarted: number;
  applicationsSubmitted: number;
};

function normalizeCost(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return value;
}

function toWindowTotals(row: WindowTotalsRow | undefined): AiUsageWindowTotals {
  const calls = Number(row?.calls ?? 0);
  const inputTokens = Number(row?.inputTokens ?? 0);
  const cachedInputTokens = Math.min(
    inputTokens,
    Number(row?.cachedInputTokens ?? 0),
  );
  const outputTokens = Number(row?.outputTokens ?? 0);
  const reasoningTokens = Math.min(
    outputTokens,
    Number(row?.reasoningTokens ?? 0),
  );
  return {
    calls,
    okCalls: Number(row?.okCalls ?? 0),
    errorCalls: Number(row?.errorCalls ?? 0),
    cancelledCalls: Number(row?.cancelledCalls ?? 0),
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningTokens,
    cacheHitRate: inputTokens > 0 ? cachedInputTokens / inputTokens : 0,
    reasoningShare: outputTokens > 0 ? reasoningTokens / outputTokens : 0,
    estimatedCostUsd: normalizeCost(row?.estimatedCostUsd),
  };
}

function buildStageBreakdown(
  byPurpose: readonly AiUsagePurposeBreakdown[],
): AiUsageStageBreakdown[] {
  const map = new Map<AiUsageStageBucket, AiUsageStageBreakdown>();
  for (const stage of STAGE_ORDER) {
    map.set(stage, {
      stage,
      calls: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      estimatedCostUsd: 0,
    });
  }
  for (const entry of byPurpose) {
    const bucket = map.get(entry.stage)!;
    bucket.calls += entry.calls;
    bucket.inputTokens += entry.inputTokens;
    bucket.cachedInputTokens += entry.cachedInputTokens;
    bucket.outputTokens += entry.outputTokens;
    bucket.reasoningTokens += entry.reasoningTokens;
    bucket.estimatedCostUsd += entry.estimatedCostUsd;
  }
  return STAGE_ORDER.map((stage) => map.get(stage)!).filter(
    (entry) =>
      entry.calls > 0 ||
      entry.stage === "discovery" ||
      entry.stage === "fit" ||
      entry.stage === "writing" ||
      entry.stage === "apply",
  );
}

type CombinedWindowTotalsRow = {
  todayCalls: number;
  todayOkCalls: number;
  todayErrorCalls: number;
  todayCancelledCalls: number;
  todayInputTokens: number;
  todayCachedInputTokens: number;
  todayOutputTokens: number;
  todayReasoningTokens: number;
  todayEstimatedCostUsd: number;
  d7Calls: number;
  d7OkCalls: number;
  d7ErrorCalls: number;
  d7CancelledCalls: number;
  d7InputTokens: number;
  d7CachedInputTokens: number;
  d7OutputTokens: number;
  d7ReasoningTokens: number;
  d7EstimatedCostUsd: number;
  d7EarliestAt: number | null;
  d30Calls: number;
  d30OkCalls: number;
  d30ErrorCalls: number;
  d30CancelledCalls: number;
  d30InputTokens: number;
  d30CachedInputTokens: number;
  d30OutputTokens: number;
  d30ReasoningTokens: number;
  d30EstimatedCostUsd: number;
  d30EarliestAt: number | null;
};

type CombinedBreakdownRow = {
  purpose: string;
  provider: string;
  model: string;
  siteId: number | null;
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  estimatedCostUsd: number;
};

interface CachedAiUsageSummary {
  revision: string;
  todayStartMs: number;
  computedAtMs: number;
  validUntilMs: number;
  summary: AiUsageSummary;
}

const summaryCaches = new WeakMap<
  JobStore["sql"],
  Map<number, CachedAiUsageSummary>
>();
const aiUsageRevisionEpochs = new WeakMap<JobStore["sql"], number>();
let nextAiUsageRevisionEpoch = 1;

function aiUsageRevision(store: JobStore): string | undefined {
  const { sql, db } = store;
  if (
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name='ai_usage_rev_delete'",
    ).get()
  ) {
    db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS ai_usage_revision (revision INTEGER NOT NULL);
      DELETE FROM temp.ai_usage_revision;
      INSERT INTO temp.ai_usage_revision VALUES (total_changes() + 1);

      DROP TRIGGER IF EXISTS temp.ai_usage_rev_insert;
      DROP TRIGGER IF EXISTS temp.ai_usage_rev_update;
      DROP TRIGGER IF EXISTS temp.ai_usage_rev_delete;
      CREATE TEMP TRIGGER ai_usage_rev_insert AFTER INSERT ON main.ai_usage
        BEGIN UPDATE ai_usage_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER ai_usage_rev_update AFTER UPDATE ON main.ai_usage
        BEGIN UPDATE ai_usage_revision SET revision = total_changes() + 1; END;
      CREATE TEMP TRIGGER ai_usage_rev_delete AFTER DELETE ON main.ai_usage
        BEGIN UPDATE ai_usage_revision SET revision = total_changes() + 1; END;
    `);
    aiUsageRevisionEpochs.set(sql, nextAiUsageRevisionEpoch++);
  }
  const row = sql(
    `SELECT r.revision || ':' || d.data_version AS version
     FROM temp.ai_usage_revision r, pragma_data_version d`,
  ).get() as { version: string } | undefined;
  const epoch = aiUsageRevisionEpochs.get(sql) ?? 0;
  return row && `${epoch}:${row.version}`;
}

function cloneAiUsageSummary(
  summary: AiUsageSummary,
  nowMs: number,
): AiUsageSummary {
  return {
    generatedAt: new Date(nowMs).toISOString(),
    windowDays: summary.windowDays,
    today: { ...summary.today },
    last7d: { ...summary.last7d },
    last30d: { ...summary.last30d },
    byStage: summary.byStage.map((entry) => ({ ...entry })),
    byPurpose: summary.byPurpose.map((entry) => ({ ...entry })),
    byModel: summary.byModel.map((entry) => ({ ...entry })),
    bySite: summary.bySite.map((entry) => ({ ...entry })),
  };
}

function compareLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function startOfLocalDayMs(nowMs: number): number {
  const date = new Date(nowMs);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

export function createAiUsageStore(store: JobStore) {
  const { sql } = store;

  const queryCombinedWindowTotals = (
    todayStartMs: number,
    sevenDaysCutoffMs: number,
    thirtyDaysCutoffMs: number,
  ): {
    today: AiUsageWindowTotals;
    last7d: AiUsageWindowTotals;
    last30d: AiUsageWindowTotals;
    d7EarliestAt: number | null;
    d30EarliestAt: number | null;
  } => {
    const minCutoff = Math.min(
      todayStartMs,
      sevenDaysCutoffMs,
      thirtyDaysCutoffMs,
    );
    const row = sql(
      `SELECT
        COALESCE(SUM(CASE WHEN created_at >= ?2 THEN 1 ELSE 0 END), 0) AS todayCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?2 AND status = 'ok' THEN 1 ELSE 0 END), 0) AS todayOkCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?2 AND status = 'error' THEN 1 ELSE 0 END), 0) AS todayErrorCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?2 AND status = 'cancelled' THEN 1 ELSE 0 END), 0) AS todayCancelledCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?2 THEN input_tokens ELSE 0 END), 0) AS todayInputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?2 THEN cached_input_tokens ELSE 0 END), 0) AS todayCachedInputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?2 THEN output_tokens ELSE 0 END), 0) AS todayOutputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?2 THEN reasoning_tokens ELSE 0 END), 0) AS todayReasoningTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?2 THEN estimated_cost_usd ELSE 0 END), 0) AS todayEstimatedCostUsd,
        COALESCE(SUM(CASE WHEN created_at >= ?3 THEN 1 ELSE 0 END), 0) AS d7Calls,
        COALESCE(SUM(CASE WHEN created_at >= ?3 AND status = 'ok' THEN 1 ELSE 0 END), 0) AS d7OkCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?3 AND status = 'error' THEN 1 ELSE 0 END), 0) AS d7ErrorCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?3 AND status = 'cancelled' THEN 1 ELSE 0 END), 0) AS d7CancelledCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?3 THEN input_tokens ELSE 0 END), 0) AS d7InputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?3 THEN cached_input_tokens ELSE 0 END), 0) AS d7CachedInputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?3 THEN output_tokens ELSE 0 END), 0) AS d7OutputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?3 THEN reasoning_tokens ELSE 0 END), 0) AS d7ReasoningTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?3 THEN estimated_cost_usd ELSE 0 END), 0) AS d7EstimatedCostUsd,
        MIN(CASE WHEN created_at >= ?3 THEN created_at END) AS d7EarliestAt,
        COALESCE(SUM(CASE WHEN created_at >= ?4 THEN 1 ELSE 0 END), 0) AS d30Calls,
        COALESCE(SUM(CASE WHEN created_at >= ?4 AND status = 'ok' THEN 1 ELSE 0 END), 0) AS d30OkCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?4 AND status = 'error' THEN 1 ELSE 0 END), 0) AS d30ErrorCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?4 AND status = 'cancelled' THEN 1 ELSE 0 END), 0) AS d30CancelledCalls,
        COALESCE(SUM(CASE WHEN created_at >= ?4 THEN input_tokens ELSE 0 END), 0) AS d30InputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?4 THEN cached_input_tokens ELSE 0 END), 0) AS d30CachedInputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?4 THEN output_tokens ELSE 0 END), 0) AS d30OutputTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?4 THEN reasoning_tokens ELSE 0 END), 0) AS d30ReasoningTokens,
        COALESCE(SUM(CASE WHEN created_at >= ?4 THEN estimated_cost_usd ELSE 0 END), 0) AS d30EstimatedCostUsd,
        MIN(CASE WHEN created_at >= ?4 THEN created_at END) AS d30EarliestAt
      FROM ai_usage
      WHERE created_at >= ?1`,
    ).get(
      minCutoff,
      todayStartMs,
      sevenDaysCutoffMs,
      thirtyDaysCutoffMs,
    ) as CombinedWindowTotalsRow | undefined;
    return {
      today: toWindowTotals(
        row
          ? {
              calls: row.todayCalls,
              okCalls: row.todayOkCalls,
              errorCalls: row.todayErrorCalls,
              cancelledCalls: row.todayCancelledCalls,
              inputTokens: row.todayInputTokens,
              cachedInputTokens: row.todayCachedInputTokens,
              outputTokens: row.todayOutputTokens,
              reasoningTokens: row.todayReasoningTokens,
              estimatedCostUsd: row.todayEstimatedCostUsd,
            }
          : undefined,
      ),
      last7d: toWindowTotals(
        row
          ? {
              calls: row.d7Calls,
              okCalls: row.d7OkCalls,
              errorCalls: row.d7ErrorCalls,
              cancelledCalls: row.d7CancelledCalls,
              inputTokens: row.d7InputTokens,
              cachedInputTokens: row.d7CachedInputTokens,
              outputTokens: row.d7OutputTokens,
              reasoningTokens: row.d7ReasoningTokens,
              estimatedCostUsd: row.d7EstimatedCostUsd,
            }
          : undefined,
      ),
      last30d: toWindowTotals(
        row
          ? {
              calls: row.d30Calls,
              okCalls: row.d30OkCalls,
              errorCalls: row.d30ErrorCalls,
              cancelledCalls: row.d30CancelledCalls,
              inputTokens: row.d30InputTokens,
              cachedInputTokens: row.d30CachedInputTokens,
              outputTokens: row.d30OutputTokens,
              reasoningTokens: row.d30ReasoningTokens,
              estimatedCostUsd: row.d30EstimatedCostUsd,
            }
          : undefined,
      ),
      d7EarliestAt:
        row?.d7EarliestAt === null || row?.d7EarliestAt === undefined
          ? null
          : Number(row.d7EarliestAt),
      d30EarliestAt:
        row?.d30EarliestAt === null || row?.d30EarliestAt === undefined
          ? null
          : Number(row.d30EarliestAt),
    };
  };

  const queryWindowBreakdowns = (
    windowCutoffMs: number,
  ): {
    byPurpose: AiUsagePurposeBreakdown[];
    byModel: AiUsageModelBreakdown[];
    bySite: AiUsageSiteBreakdown[];
  } => {
    const rows = sql(
      `SELECT
        purpose,
        provider,
        model,
        site_id AS siteId,
        COUNT(*) AS calls,
        COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(cached_input_tokens), 0) AS cachedInputTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        COALESCE(SUM(reasoning_tokens), 0) AS reasoningTokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS estimatedCostUsd
      FROM ai_usage
      WHERE created_at >= ?
      GROUP BY purpose, provider, model, site_id`,
    ).all(windowCutoffMs) as CombinedBreakdownRow[];

    const purposeMap = new Map<
      string,
      AiUsagePurposeBreakdown & { rawCost: number }
    >();
    const modelMap = new Map<
      string,
      AiUsageModelBreakdown & { rawCost: number }
    >();
    const siteMap = new Map<
      number,
      AiUsageSiteBreakdown & { rawCost: number }
    >();

    for (const row of rows) {
      const calls = Number(row.calls);
      const inputTokens = Number(row.inputTokens);
      const cachedInputTokens = Number(row.cachedInputTokens);
      const outputTokens = Number(row.outputTokens);
      const reasoningTokens = Number(row.reasoningTokens);
      const rawCost = Number(row.estimatedCostUsd ?? 0);

      let p = purposeMap.get(row.purpose);
      if (!p) {
        p = {
          purpose: row.purpose,
          stage: classifyAiUsageStage(row.purpose),
          calls: 0,
          inputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          estimatedCostUsd: 0,
          rawCost: 0,
        };
        purposeMap.set(row.purpose, p);
      }
      p.calls += calls;
      p.inputTokens += inputTokens;
      p.cachedInputTokens += cachedInputTokens;
      p.outputTokens += outputTokens;
      p.reasoningTokens += reasoningTokens;
      p.rawCost += rawCost;

      const modelKey = `${row.provider}\0${row.model}`;
      let m = modelMap.get(modelKey);
      if (!m) {
        m = {
          provider: row.provider,
          model: row.model,
          calls: 0,
          inputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          estimatedCostUsd: 0,
          rawCost: 0,
        };
        modelMap.set(modelKey, m);
      }
      m.calls += calls;
      m.inputTokens += inputTokens;
      m.cachedInputTokens += cachedInputTokens;
      m.outputTokens += outputTokens;
      m.reasoningTokens += reasoningTokens;
      m.rawCost += rawCost;

      if (row.siteId !== null && row.siteId !== undefined) {
        const siteId = Number(row.siteId);
        let s = siteMap.get(siteId);
        if (!s) {
          s = {
            siteId,
            calls: 0,
            inputTokens: 0,
            cachedInputTokens: 0,
            outputTokens: 0,
            reasoningTokens: 0,
            estimatedCostUsd: 0,
            rawCost: 0,
          };
          siteMap.set(siteId, s);
        }
        s.calls += calls;
        s.inputTokens += inputTokens;
        s.cachedInputTokens += cachedInputTokens;
        s.outputTokens += outputTokens;
        s.reasoningTokens += reasoningTokens;
        s.rawCost += rawCost;
      }
    }

    const byPurpose = [...purposeMap.values()]
      .sort(
        (a, b) =>
          b.rawCost - a.rawCost ||
          b.calls - a.calls ||
          compareLex(a.purpose, b.purpose),
      )
      .map(({ rawCost, ...entry }) => ({
        ...entry,
        estimatedCostUsd: normalizeCost(rawCost),
      }));

    const byModel = [...modelMap.values()]
      .sort(
        (a, b) =>
          b.rawCost - a.rawCost ||
          b.calls - a.calls ||
          compareLex(a.model, b.model) ||
          compareLex(a.provider, b.provider),
      )
      .map(({ rawCost, ...entry }) => ({
        ...entry,
        estimatedCostUsd: normalizeCost(rawCost),
      }));

    const bySite = [...siteMap.values()]
      .sort(
        (a, b) =>
          b.rawCost - a.rawCost || b.calls - a.calls || a.siteId - b.siteId,
      )
      .map(({ rawCost, ...entry }) => ({
        ...entry,
        estimatedCostUsd: normalizeCost(rawCost),
      }));

    return { byPurpose, byModel, bySite };
  };

  const queryWindowTotals = (
    whereSql: string,
    ...params: SQLInputValue[]
  ): AiUsageWindowTotals => {
    const row = sql(
      `SELECT
        COUNT(*) AS calls,
        COALESCE(SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END), 0) AS okCalls,
        COALESCE(SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END), 0) AS errorCalls,
        COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0) AS cancelledCalls,
        COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(cached_input_tokens), 0) AS cachedInputTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        COALESCE(SUM(reasoning_tokens), 0) AS reasoningTokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS estimatedCostUsd
      FROM ai_usage
      WHERE ${whereSql}`,
    ).get(...params) as WindowTotalsRow | undefined;
    return toWindowTotals(row);
  };

  const queryByPurpose = (
    whereSql: string,
    ...params: SQLInputValue[]
  ): AiUsagePurposeBreakdown[] => {
    const rows = sql(
      `SELECT
        purpose,
        COUNT(*) AS calls,
        COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(cached_input_tokens), 0) AS cachedInputTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        COALESCE(SUM(reasoning_tokens), 0) AS reasoningTokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS estimatedCostUsd
      FROM ai_usage
      WHERE ${whereSql}
      GROUP BY purpose
      ORDER BY estimatedCostUsd DESC, calls DESC, purpose ASC`,
    ).all(...params) as PurposeRow[];
    return rows.map((row) => ({
      purpose: row.purpose,
      stage: classifyAiUsageStage(row.purpose),
      calls: Number(row.calls),
      inputTokens: Number(row.inputTokens),
      cachedInputTokens: Number(row.cachedInputTokens),
      outputTokens: Number(row.outputTokens),
      reasoningTokens: Number(row.reasoningTokens),
      estimatedCostUsd: normalizeCost(row.estimatedCostUsd),
    }));
  };

  const queryByModel = (
    whereSql: string,
    ...params: SQLInputValue[]
  ): AiUsageModelBreakdown[] => {
    const rows = sql(
      `SELECT
        provider,
        model,
        COUNT(*) AS calls,
        COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(cached_input_tokens), 0) AS cachedInputTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        COALESCE(SUM(reasoning_tokens), 0) AS reasoningTokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS estimatedCostUsd
      FROM ai_usage
      WHERE ${whereSql}
      GROUP BY provider, model
      ORDER BY estimatedCostUsd DESC, calls DESC, model ASC`,
    ).all(...params) as ModelRow[];
    return rows.map((row) => ({
      provider: row.provider,
      model: row.model,
      calls: Number(row.calls),
      inputTokens: Number(row.inputTokens),
      cachedInputTokens: Number(row.cachedInputTokens),
      outputTokens: Number(row.outputTokens),
      reasoningTokens: Number(row.reasoningTokens),
      estimatedCostUsd: normalizeCost(row.estimatedCostUsd),
    }));
  };

  const queryBySite = (
    whereSql: string,
    ...params: SQLInputValue[]
  ): AiUsageSiteBreakdown[] => {
    const rows = sql(
      `SELECT
        site_id AS siteId,
        COUNT(*) AS calls,
        COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(cached_input_tokens), 0) AS cachedInputTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        COALESCE(SUM(reasoning_tokens), 0) AS reasoningTokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS estimatedCostUsd
      FROM ai_usage
      WHERE ${whereSql} AND site_id IS NOT NULL
      GROUP BY site_id
      ORDER BY estimatedCostUsd DESC, calls DESC, site_id ASC`,
    ).all(...params) as SiteUsageRow[];
    return rows.map((row) => ({
      siteId: Number(row.siteId),
      calls: Number(row.calls),
      inputTokens: Number(row.inputTokens),
      cachedInputTokens: Number(row.cachedInputTokens),
      outputTokens: Number(row.outputTokens),
      reasoningTokens: Number(row.reasoningTokens),
      estimatedCostUsd: normalizeCost(row.estimatedCostUsd),
    }));
  };

  return {
    record(input: AiUsageRecordInput): boolean {
      const parsed = AiUsageRecordInputSchema.parse(input);
      const result = sql(
        `INSERT OR IGNORE INTO ai_usage (
          request_id, attempt, created_at, purpose, provider, model,
          reasoning_effort, input_tokens, cached_input_tokens, output_tokens,
          reasoning_tokens, estimated_cost_usd, search_id, site_id, job_id,
          application_id, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        parsed.requestId,
        parsed.attempt,
        parsed.createdAt,
        parsed.purpose,
        parsed.provider,
        parsed.model,
        parsed.reasoningEffort ?? null,
        parsed.inputTokens,
        parsed.cachedInputTokens,
        parsed.outputTokens,
        parsed.reasoningTokens,
        parsed.estimatedCostUsd,
        parsed.searchId ?? null,
        parsed.siteId ?? null,
        parsed.jobId ?? null,
        parsed.applicationId ?? null,
        parsed.status,
      );
      return Number(result.changes) > 0;
    },

    summary(
      options: { windowDays?: number; nowMs?: number } = {},
    ): AiUsageSummary {
      const { windowDays } = AiUsageSummaryQuerySchema.parse({
        ...(options.windowDays !== undefined
          ? { windowDays: options.windowDays }
          : {}),
      });
      const nowMs = options.nowMs ?? Date.now();
      const todayStartMs = startOfLocalDayMs(nowMs);
      const revision = aiUsageRevision(store);

      let byWindow = summaryCaches.get(sql);
      if (!byWindow) {
        byWindow = new Map();
        summaryCaches.set(sql, byWindow);
      }
      const cached = byWindow.get(windowDays);
      if (
        cached &&
        cached.revision === revision &&
        cached.todayStartMs === todayStartMs &&
        nowMs >= cached.computedAtMs &&
        nowMs <= cached.validUntilMs
      ) {
        return cloneAiUsageSummary(cached.summary, nowMs);
      }

      const sevenDaysCutoffMs = nowMs - 7 * DAY_MS;
      const thirtyDaysCutoffMs = nowMs - 30 * DAY_MS;
      const windowCutoffMs = nowMs - windowDays * DAY_MS;
      const totals = queryCombinedWindowTotals(
        todayStartMs,
        sevenDaysCutoffMs,
        thirtyDaysCutoffMs,
      );
      const { byPurpose, byModel, bySite } =
        queryWindowBreakdowns(windowCutoffMs);
      let windowEarliestAt =
        windowDays === 30
          ? totals.d30EarliestAt
          : windowDays === 7
            ? totals.d7EarliestAt
            : null;
      if (windowDays !== 30 && windowDays !== 7) {
        const earliestRow = sql(
          "SELECT MIN(created_at) AS earliestAt FROM ai_usage WHERE created_at >= ?",
        ).get(windowCutoffMs) as { earliestAt: number | null } | undefined;
        windowEarliestAt =
          earliestRow?.earliestAt === null ||
          earliestRow?.earliestAt === undefined
            ? null
            : Number(earliestRow.earliestAt);
      }

      let validUntilMs = Number.POSITIVE_INFINITY;
      if (totals.d7EarliestAt !== null) {
        validUntilMs = Math.min(validUntilMs, totals.d7EarliestAt + 7 * DAY_MS);
      }
      if (totals.d30EarliestAt !== null) {
        validUntilMs = Math.min(
          validUntilMs,
          totals.d30EarliestAt + 30 * DAY_MS,
        );
      }
      if (windowEarliestAt !== null) {
        validUntilMs = Math.min(
          validUntilMs,
          windowEarliestAt + windowDays * DAY_MS,
        );
      }

      const computed: AiUsageSummary = {
        generatedAt: new Date(nowMs).toISOString(),
        windowDays,
        today: totals.today,
        last7d: totals.last7d,
        last30d: totals.last30d,
        byStage: buildStageBreakdown(byPurpose),
        byPurpose,
        byModel,
        bySite,
      };
      if (revision !== undefined) {
        byWindow.set(windowDays, {
          revision,
          todayStartMs,
          computedAtMs: nowMs,
          validUntilMs,
          summary: computed,
        });
      } else {
        byWindow.clear();
      }
      return cloneAiUsageSummary(computed, nowMs);
    },

    bySearchId(searchIdInput: string): AiUsageSearchSummary {
      const { searchId } = AiUsageSearchQuerySchema.parse({
        searchId: searchIdInput,
      });
      return {
        searchId,
        totals: queryWindowTotals("search_id = ?", searchId),
        byPurpose: queryByPurpose("search_id = ?", searchId),
        byModel: queryByModel("search_id = ?", searchId),
        bySite: queryBySite("search_id = ?", searchId),
      };
    },

    siteYieldMetrics(
      options: JobSiteYieldMetricsQuery & { nowMs?: number } = {},
    ): JobSiteYieldMetricsResponse {
      const query = JobSiteYieldMetricsQuerySchema.parse({
        ...(options.windowDays !== undefined
          ? { windowDays: options.windowDays }
          : {}),
        ...(options.siteIds !== undefined ? { siteIds: options.siteIds } : {}),
      });
      const nowMs = options.nowMs ?? Date.now();
      const cutoffMs = nowMs - query.windowDays * DAY_MS;
      const filterSites = query.siteIds && query.siteIds.length > 0;
      const siteFilterSql = filterSites
        ? "WHERE s.id IN (SELECT value FROM json_each(?))"
        : "";
      const params: SQLInputValue[] = [cutoffMs, cutoffMs, cutoffMs];
      if (filterSites) params.push(JSON.stringify(query.siteIds));

      const rows = sql(
        `WITH usage_by_site AS (
           SELECT
             site_id,
             COALESCE(SUM(estimated_cost_usd), 0) AS spend_usd,
             COUNT(*) AS ai_calls
           FROM ai_usage
           WHERE created_at >= ? AND site_id IS NOT NULL
           GROUP BY site_id
         ),
         jobs_by_site AS (
           SELECT
             js.source_id,
             COUNT(DISTINCT j.id) AS jobs_found,
             COUNT(DISTINCT CASE WHEN j.fit_score >= 65 THEN j.id END) AS fit65_found,
             COUNT(DISTINCT CASE WHEN NOT EXISTS (
               SELECT 1 FROM job_sightings other
               WHERE other.job_id = j.id AND other.source_id <> js.source_id
             ) THEN j.id END) AS jobs_only_here,
             COUNT(DISTINCT CASE WHEN j.fit_score >= 65 AND NOT EXISTS (
               SELECT 1 FROM job_sightings other
               WHERE other.job_id = j.id AND other.source_id <> js.source_id
             ) THEN j.id END) AS fit65_only_here
           FROM job_sightings js
           JOIN jobs j ON j.id = js.job_id
           WHERE j.found_at >= ?
             AND j.hide_owner IS NOT 'closed_listing'
             AND COALESCE(j.stage_note, '') NOT LIKE 'Closed:%'
             AND NOT EXISTS (
               SELECT 1 FROM resumes r
               WHERE r.job_id = j.id
                 AND r.state = 'failed'
                 AND json_extract(r.posting_result_json, '$.category') = 'closed'
                 AND (j.verified_open_at IS NULL OR r.updated_at > j.verified_open_at)
             )
             AND NOT EXISTS (
               SELECT 1 FROM applications a
               WHERE a.job_id = j.id
                 AND a.submitted_at IS NULL
                 AND a.posting_closed = 1
                 AND (j.verified_open_at IS NULL OR a.updated_at > j.verified_open_at)
             )
           GROUP BY js.source_id
         ),
         apps_by_site AS (
           SELECT
             js.source_id,
             COUNT(DISTINCT a.id) AS apps_started,
             COUNT(DISTINCT CASE WHEN a.state = 'submitted' THEN a.id END) AS apps_submitted
           FROM job_sightings js
           JOIN applications a ON a.job_id = js.job_id
           WHERE COALESCE(a.submitted_at, a.updated_at, a.queued_at) >= ?
             AND (a.attempt > 0 OR a.state <> 'queued')
           GROUP BY js.source_id
         )
         SELECT
           s.id AS siteId,
           COALESCE(u.spend_usd, 0) AS spendUsd,
           COALESCE(u.ai_calls, 0) AS aiCalls,
           COALESCE(jb.jobs_found, 0) AS jobsFound,
           COALESCE(jb.fit65_found, 0) AS fit65Found,
           COALESCE(jb.jobs_only_here, 0) AS jobsOnlyHere,
           COALESCE(jb.fit65_only_here, 0) AS fit65OnlyHere,
           COALESCE(ap.apps_started, 0) AS applicationsStarted,
           COALESCE(ap.apps_submitted, 0) AS applicationsSubmitted
         FROM job_sites s
         LEFT JOIN usage_by_site u ON u.site_id = s.id
         LEFT JOIN jobs_by_site jb ON jb.source_id = CAST(s.id AS TEXT)
         LEFT JOIN apps_by_site ap ON ap.source_id = CAST(s.id AS TEXT)
         ${siteFilterSql}
         ORDER BY s.id ASC`,
      ).all(...params) as SiteYieldRow[];

      const bySiteId: Record<string, JobSiteYieldMetrics> = {};
      for (const row of rows) {
        const spendUsd = normalizeCost(row.spendUsd);
        const fit65Found = Number(row.fit65Found);
        const applicationsStarted = Number(row.applicationsStarted);
        const applicationsSubmitted = Number(row.applicationsSubmitted);
        bySiteId[String(row.siteId)] = {
          siteId: Number(row.siteId),
          windowDays: query.windowDays,
          spendUsd,
          aiCalls: Number(row.aiCalls),
          jobsFound: Number(row.jobsFound),
          fit65Found,
          jobsOnlyHere: Number(row.jobsOnlyHere),
          fit65OnlyHere: Number(row.fit65OnlyHere),
          costPerFit65Usd: fit65Found > 0 ? spendUsd / fit65Found : null,
          applicationsStarted,
          applicationsSubmitted,
          submitRate:
            applicationsStarted > 0
              ? applicationsSubmitted / applicationsStarted
              : null,
        };
      }
      return {
        windowDays: query.windowDays,
        generatedAt: new Date(nowMs).toISOString(),
        bySiteId,
      };
    },
  };
}
export type AiUsageStore = ReturnType<typeof createAiUsageStore>;
