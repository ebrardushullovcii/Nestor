import {
  AiUsageSummaryQuerySchema,
  type AiUsageSummary,
} from "@nestor/contracts";
import type { JobStore } from "../shared/store";
import { queryCombinedWindowTotals } from "./ai-usage-totals";
import {
  buildStageBreakdown,
  queryWindowBreakdowns,
} from "./ai-usage-breakdowns";
import { DAY_MS } from "../shared/dates";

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

function startOfLocalDayMs(nowMs: number): number {
  const date = new Date(nowMs);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

/** When the oldest counted call leaves its window, so a cached count stays exact. */
function readValidUntil(
  sql: JobStore["sql"],
  {
    windowDays,
    windowCutoffMs,
    totals,
  }: {
    windowDays: number;
    windowCutoffMs: number;
    totals: Pick<
      ReturnType<typeof queryCombinedWindowTotals>,
      "d7EarliestAt" | "d30EarliestAt"
    >;
  },
): number {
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
      earliestRow?.earliestAt === null || earliestRow?.earliestAt === undefined
        ? null
        : Number(earliestRow.earliestAt);
  }

  let validUntilMs = Number.POSITIVE_INFINITY;
  if (totals.d7EarliestAt !== null) {
    validUntilMs = Math.min(validUntilMs, totals.d7EarliestAt + 7 * DAY_MS);
  }
  if (totals.d30EarliestAt !== null) {
    validUntilMs = Math.min(validUntilMs, totals.d30EarliestAt + 30 * DAY_MS);
  }
  if (windowEarliestAt !== null) {
    validUntilMs = Math.min(
      validUntilMs,
      windowEarliestAt + windowDays * DAY_MS,
    );
  }
  return validUntilMs;
}

export function readAiUsageSummary(
  store: JobStore,
  options: { windowDays?: number; nowMs?: number },
): AiUsageSummary {
  const { sql } = store;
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
    sql,
    todayStartMs,
    sevenDaysCutoffMs,
    thirtyDaysCutoffMs,
  );
  const { byPurpose, byModel, bySite } = queryWindowBreakdowns(
    sql,
    windowCutoffMs,
  );
  const validUntilMs = readValidUntil(sql, {
    windowDays,
    windowCutoffMs,
    totals,
  });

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
}
