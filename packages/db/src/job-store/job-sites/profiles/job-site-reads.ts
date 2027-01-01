import {
  canonicalJobSiteUrl,
  siteComparisonKey,
  siteHostKey,
  type JobSite,
  type JobSiteListQuery,
  type JobSitePage,
} from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import { listSites } from "./site-list";
import {
  NEEDS_ATTENTION,
  UNCHECKED_ENABLED,
  COLUMNS,
  type SiteRow,
  toSite,
} from "./job-site-rows";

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
    list: (input?: JobSiteListQuery, scope?: Parameters<typeof listSites>[2]) =>
      listSites(store, input, scope),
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
