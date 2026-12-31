import {
  JobSiteListQuerySchema,
  canonicalJobSiteUrl,
  siteComparisonKey,
  siteHostKey,
  type JobSite,
  type JobSiteListQuery,
  type JobSitePage,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import type { JobStore } from "../shared/store";
import {
  NEEDS_ATTENTION,
  UNCHECKED_ENABLED,
  COLUMNS,
  type SiteRow,
  toSite,
} from "./site-rows";

/** The saved job sites, their counts and their health. */
export function createSiteReads(store: JobStore) {
  const { sql } = store;

  // Preview and insertion must agree even across provider aliases. No need to
  // compute health, instructions or search history to resolve this list.
  function siteIndex(aliasKey?: (url: string) => string | null) {
    const rows = sql(
      "SELECT id, label, url, enabled, batch_id AS batchId FROM job_sites ORDER BY id",
    ).all() as {
      id: number;
      label: string;
      url: string;
      enabled: number;
      batchId: string | null;
    }[];
    const existingByKey = new Map<string, (typeof rows)[number]>();
    const keysFor = (url: string) => {
      const key = siteComparisonKey(url);
      const alias = aliasKey?.(url);
      return alias ? [key, alias] : [key];
    };
    for (const row of rows) {
      for (const key of keysFor(row.url)) {
        if (!existingByKey.has(key)) existingByKey.set(key, row);
      }
    }
    return { keysFor, existingByKey, existingRows: rows };
  }

  const get = (id: number): JobSite | null => {
    const row = sql(`SELECT ${COLUMNS} FROM job_sites s WHERE id = ?`).get(
      id,
    ) as SiteRow | undefined;
    return row ? toSite(row) : null;
  };

  return {
    siteIndex,
    get,
    /** The saved site whose reported account lives on the same host as this
     * address, for a job that reached the board another way. A host with
     * several such sites resolves only by the one whose path holds the page. */
    findAccountSiteForUrl(address: string): JobSite | null {
      const host = siteHostKey(address);
      if (!host) return null;
      const candidates = (
        sql(
          `SELECT ${COLUMNS} FROM job_sites s
            WHERE site_profile_json IS NOT NULL
              AND json_extract(site_profile_json, '$.report.account') IN ('created', 'signed_in', 'sign_in_needed')
            ORDER BY id`,
        ).all() as SiteRow[]
      )
        .map(toSite)
        .filter((site) => siteHostKey(site.url) === host);
      if (candidates.length <= 1) return candidates[0] ?? null;
      const path = new URL(
        canonicalJobSiteUrl(address)!,
      ).pathname.toLowerCase();
      const holding = candidates.filter((site) => {
        const prefix = new URL(site.url).pathname
          .toLowerCase()
          .replace(/\/+$/u, "");
        return (
          prefix !== "" && (path === prefix || path.startsWith(`${prefix}/`))
        );
      });
      return holding.length === 1 ? holding[0]! : null;
    },
    list(
      input: JobSiteListQuery = {},
      scope?: { cutoffMs: number; siteIds?: number[] | undefined },
    ): JobSitePage {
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
        FROM job_sites s WHERE ${match}`).get(
          ...values,
        ) as JobSitePage["counts"];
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
      let cursor = "1";
      const sort = query.sort;
      const cutoffMs = scope?.cutoffMs ?? Date.now() - 30 * 86_400_000;
      let rows: JobSite[];
      let nextCursor: string | null = null;
      if (sort === "label") {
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
        rows = (
          sql(`SELECT ${COLUMNS} FROM job_sites s WHERE ${match} AND ${filter} AND ${cursor}
          ORDER BY s.label, s.id LIMIT ?`).all(
            ...values,
            query.limit + 1,
          ) as SiteRow[]
        ).map(toSite);
        const visible = rows.slice(0, query.limit);
        const last = visible.at(-1);
        nextCursor =
          rows.length > query.limit && last
            ? Buffer.from(JSON.stringify([last.label, last.id])).toString(
                "base64url",
              )
            : null;
        rows = visible;
      } else {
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
        nextCursor =
          rawRows.length > query.limit && lastRaw
            ? Buffer.from(
                JSON.stringify([
                  Number(lastRaw.sortMetric),
                  lastRaw.label,
                  lastRaw.id,
                ]),
              ).toString("base64url")
            : null;
        rows = visibleRaw.map(({ sortMetric: _metric, ...siteRow }) => {
          void _metric;
          return toSite(siteRow);
        });
      }
      const visible = rows;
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
        rows: visible,
        counts,
        total: counts[query.filter],
        nextCursor,
      };
    },
    /** The runner needs enabled sites, not a workspace snapshot. */
    enabled(): JobSite[] {
      return (
        sql(
          `SELECT ${COLUMNS} FROM job_sites s WHERE enabled = 1 ORDER BY label, id`,
        ).all() as SiteRow[]
      ).map(toSite);
    },
    counts(): JobSitePage["counts"] {
      return sql(
        `SELECT count(*) AS "all", coalesce(sum(enabled), 0) AS enabled, coalesce(sum(NOT enabled), 0) AS disabled, coalesce(sum(${NEEDS_ATTENTION}), 0) AS needs_attention, coalesce(sum(${UNCHECKED_ENABLED}), 0) AS unchecked FROM job_sites`,
      ).get() as JobSitePage["counts"];
    },
    healthCounts() {
      const counts = sql(`SELECT count(*) AS total,
        coalesce(sum(NOT attention),0) AS healthy,
        coalesce(sum(attention),0) AS needsAttention
        FROM job_sites WHERE enabled=1`).get() as {
        total: number;
        healthy: number;
        needsAttention: number;
      };
      return { ...counts, running: 0 };
    },
    // Include writes on other SQLite connections as well as this one.
    // Never reuse or publish an index built inside a transaction.
    sourceLeadRevision() {
      if (store.db.isTransaction) return null;
      return sql(
        "SELECT total_changes() || ':' || data_version AS revision FROM pragma_data_version",
      ).get()!.revision as string;
    },
    sourceLeadHistory() {
      // Most sightings repeat the original posting and application links.
      // Keep the original even if it has no sighting or the apply link changed.
      return sql(
        `SELECT j.id AS jobId, j.title, j.company, NULLIF(j.location, '') AS location,
                NULLIF(j.fit_score, -1) AS fitScore, j.url, j.apply_url AS applyUrl,
                s.url AS sightingUrl, s.apply_url AS sightingApplyUrl
           FROM jobs j LEFT JOIN job_sightings s ON s.job_id = j.id
            AND (s.url <> j.url OR s.apply_url IS NOT j.apply_url)
           ORDER BY j.id`,
      ).iterate() as Iterable<{
        jobId: number;
        title: string;
        company: string;
        location: string | null;
        fitScore: number | null;
        url: string;
        applyUrl: string | null;
        sightingUrl: string | null;
        sightingApplyUrl: string | null;
      }>;
    },
    matchRecommendations(
      urls: string[],
      aliasKey: (url: string) => string | null,
    ) {
      const { keysFor, existingByKey } = siteIndex(aliasKey);
      return urls.map((url) => {
        const keys = keysFor(canonicalJobSiteUrl(url) ?? url);
        const row = keys.map((key) => existingByKey.get(key)).find(Boolean);
        return {
          url,
          identity: keys.at(-1)!,
          saved: row
            ? { id: row.id, label: row.label, enabled: Boolean(row.enabled) }
            : null,
        };
      });
    },
  };
}
