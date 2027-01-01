import {
  JobSiteListQuerySchema,
  type JobSite,
  type JobSiteListQuery,
  type JobSitePage,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import type { JobStore } from "../../shared/store";
import {
  NEEDS_ATTENTION,
  UNCHECKED_ENABLED,
  COLUMNS,
  type SiteRow,
  toSite,
} from "./job-site-rows";

/** Which sites a page is taken from, and the values that go with it. */
interface SiteMatch {
  query: ReturnType<typeof JobSiteListQuerySchema.parse>;
  match: string;
  filter: string;
  values: SQLInputValue[];
}

interface SiteRowsPage {
  rows: JobSite[];
  nextCursor: string | null;
}

function pageByLabel(
  store: JobStore,
  { query, match, filter, values }: SiteMatch,
): SiteRowsPage {
  const { sql } = store;
  let cursor = "1";
  if (query.cursor) {
    const data: unknown = JSON.parse(
      Buffer.from(query.cursor, "base64url").toString(),
    );
    if (
      !Array.isArray(data) ||
      data.length !== 2 ||
      typeof data[0] !== "string" ||
      typeof data[1] !== "number"
    )
      throw new Error("Invalid site page.");
    cursor = "(s.label, s.id) > (?, ?)";
    values.push(data[0], data[1]);
  }
  const rows = (
    sql(`SELECT ${COLUMNS} FROM job_sites s WHERE ${match} AND ${filter} AND ${cursor}
    ORDER BY s.label, s.id LIMIT ?`).all(
      ...values,
      query.limit + 1,
    ) as SiteRow[]
  ).map(toSite);
  const visible = rows.slice(0, query.limit);
  const last = visible.at(-1);
  const nextCursor =
    rows.length > query.limit && last
      ? Buffer.from(JSON.stringify([last.label, last.id])).toString("base64url")
      : null;
  return { rows: visible, nextCursor };
}

/** Dearest first, or most good matches first, within the reported days. */
function pageByMetric(
  store: JobStore,
  { query, match, filter, values }: SiteMatch,
  cutoffMs: number,
): SiteRowsPage {
  const { sql } = store;
  const sort = query.sort;
  let cursor = "1";
  const cteSql =
    sort === "spend_desc"
      ? `WITH metric AS (
           SELECT site_id, ROUND(COALESCE(SUM(estimated_cost_usd), 0), 8) AS sort_metric
           FROM ai_usage
           WHERE created_at >= ? AND site_id IS NOT NULL
           GROUP BY site_id
         )`
      : `WITH metric AS (
           SELECT CAST(js.source_id AS INTEGER) AS site_id,
                  COUNT(DISTINCT CASE WHEN j.fit_score >= 65 THEN j.id END) AS sort_metric
           FROM job_sightings js
           JOIN jobs j ON j.id = js.job_id
           WHERE j.found_at >= ? AND js.source_id <> '' AND js.source_id NOT GLOB '*[^0-9]*'
           GROUP BY js.source_id
         )`;
  const metricValues: SQLInputValue[] = [cutoffMs, ...values];
  if (query.cursor) {
    const data: unknown = JSON.parse(
      Buffer.from(query.cursor, "base64url").toString(),
    );
    if (
      !Array.isArray(data) ||
      data.length !== 3 ||
      typeof data[0] !== "number" ||
      typeof data[1] !== "string" ||
      typeof data[2] !== "number"
    )
      throw new Error("Invalid site page.");
    cursor =
      "(COALESCE(m.sort_metric, 0) < ? OR (COALESCE(m.sort_metric, 0) = ? AND (s.label, s.id) > (?, ?)))";
    metricValues.push(data[0], data[0], data[1], data[2]);
  }
  const rawRows = sql(
    `${cteSql}
     SELECT ${COLUMNS}, COALESCE(m.sort_metric, 0) AS sortMetric
     FROM job_sites s
     LEFT JOIN metric m ON m.site_id = s.id
     WHERE ${match} AND ${filter} AND ${cursor}
     ORDER BY COALESCE(m.sort_metric, 0) DESC, s.label ASC, s.id ASC
     LIMIT ?`,
  ).all(...metricValues, query.limit + 1) as (SiteRow & {
    sortMetric: number;
  })[];
  const visibleRaw = rawRows.slice(0, query.limit);
  const lastRaw = visibleRaw.at(-1);
  const nextCursor =
    rawRows.length > query.limit && lastRaw
      ? Buffer.from(
          JSON.stringify([
            Number(lastRaw.sortMetric),
            lastRaw.label,
            lastRaw.id,
          ]),
        ).toString("base64url")
      : null;
  const rows = visibleRaw.map(({ sortMetric: _metric, ...siteRow }) => {
    void _metric;
    return toSite(siteRow);
  });
  return { rows, nextCursor };
}

/** One page of the saved sites, with the counts beside its filters. */
export function listSites(
  store: JobStore,
  input: JobSiteListQuery = {},
  scope?: { cutoffMs: number; siteIds?: number[] | undefined },
): JobSitePage {
  const { sql } = store;
  const query = JobSiteListQuerySchema.parse(input);
  const values: SQLInputValue[] = [];
  let match = "1";
  if (query.text.length >= 3) {
    match =
      "s.rowid IN (SELECT rowid FROM job_sites_fts WHERE job_sites_fts MATCH ?)";
    values.push(`"${query.text.replaceAll('"', '""')}"`);
  } else if (query.text) {
    match = "(s.label LIKE ? ESCAPE '\\' OR s.url LIKE ? ESCAPE '\\')";
    const text = `%${query.text.replace(/[\\%_]/gu, "\\$&")}%`;
    values.push(text, text);
  }
  if (scope?.siteIds) {
    match = `(${match}) AND s.id IN (SELECT value FROM json_each(?))`;
    values.push(JSON.stringify(scope.siteIds));
  }
  const counts =
    sql(`SELECT count(*) AS "all", coalesce(sum(enabled), 0) AS enabled,
    coalesce(sum(NOT enabled), 0) AS disabled, coalesce(sum(${NEEDS_ATTENTION}), 0) AS needs_attention,
    coalesce(sum(${UNCHECKED_ENABLED}), 0) AS unchecked
    FROM job_sites s WHERE ${match}`).get(...values) as JobSitePage["counts"];
  const filter =
    query.filter === "enabled"
      ? "s.enabled = 1"
      : query.filter === "disabled"
        ? "s.enabled = 0"
        : query.filter === "needs_attention"
          ? NEEDS_ATTENTION
          : query.filter === "unchecked"
            ? UNCHECKED_ENABLED
            : "1";
  const matched = { query, match, filter, values };
  const { rows, nextCursor } =
    query.sort === "label"
      ? pageByLabel(store, matched)
      : pageByMetric(
          store,
          matched,
          scope?.cutoffMs ?? Date.now() - 30 * 86_400_000,
        );
  const selected =
    query.selection === undefined
      ? 0
      : (
          sql(
            `SELECT count(*) AS n FROM job_sites WHERE enabled = 1 AND id ${"all" in query.selection ? "NOT IN" : "IN"} (SELECT value FROM json_each(?))`,
          ).get(
            JSON.stringify(
              "all" in query.selection
                ? query.selection.except
                : query.selection.ids,
            ),
          ) as { n: number }
        ).n;
  return {
    selected,
    enabledTotal:
      query.text || scope?.siteIds
        ? (
            sql(
              "SELECT count(*) AS n FROM job_sites WHERE enabled = 1",
            ).get() as { n: number }
          ).n
        : counts.enabled,
    rows,
    counts,
    total: counts[query.filter],
    nextCursor,
  };
}
