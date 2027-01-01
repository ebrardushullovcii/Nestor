import {
  classifyAiUsageStage,
  type AiUsageModelBreakdown,
  type AiUsagePurposeBreakdown,
  type AiUsageSiteBreakdown,
  type AiUsageStageBreakdown,
  type AiUsageStageBucket,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import type { JobStore } from "../shared/store";
import { normalizeCost } from "./ai-usage-totals";

const STAGE_ORDER: readonly AiUsageStageBucket[] = [
  "discovery",
  "fit",
  "writing",
  "apply",
  "assistant",
  "other",
];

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

export function buildStageBreakdown(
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

function compareLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function queryWindowBreakdowns(
  sql: JobStore["sql"],
  windowCutoffMs: number,
): {
  byPurpose: AiUsagePurposeBreakdown[];
  byModel: AiUsageModelBreakdown[];
  bySite: AiUsageSiteBreakdown[];
} {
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
  const siteMap = new Map<number, AiUsageSiteBreakdown & { rawCost: number }>();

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
}

export function queryByPurpose(
  sql: JobStore["sql"],
  whereSql: string,
  ...params: SQLInputValue[]
): AiUsagePurposeBreakdown[] {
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
}

export function queryByModel(
  sql: JobStore["sql"],
  whereSql: string,
  ...params: SQLInputValue[]
): AiUsageModelBreakdown[] {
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
}

export function queryBySite(
  sql: JobStore["sql"],
  whereSql: string,
  ...params: SQLInputValue[]
): AiUsageSiteBreakdown[] {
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
}
