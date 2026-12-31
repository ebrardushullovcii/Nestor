import { randomUUID } from "node:crypto";
import {
  AddJobSitesInputSchema,
  BatchManageJobSourcesInputSchema,
  SetJobSitesEnabledInputSchema,
  type SetJobSitesEnabledInput,
  JobSiteListQuerySchema,
  JobSiteProfileStateSchema,
  type JobSiteProfileReport,
  type JobSiteProfileState,
  JobSiteRuntimeUpdateSchema,
  type JobSiteRuntimeUpdate,
  UpdateJobSiteInputSchema,
  parseJobSiteUrls,
  canonicalJobSiteUrl,
  jobSiteLabel,
  siteComparisonKey,
  siteHostKey,
  type AddJobSitesInput,
  type AddJobSitesResult,
  type BatchAddedJobSite,
  type BatchManageJobSourcesInput,
  type BatchManageJobSourcesResult,
  type BatchRemovedJobSite,
  type BatchSkippedJobSite,
  type JobSite,
  type JobSiteListQuery,
  type JobSitePage,
  type NeedsYouCounts,
  type UpdateJobSiteInput,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import { createRowUndo } from "../shared/row-undo";

import type { JobStore } from "../shared/store";

// Read reminders from the current report. Reviewing, replacing or removing
// it cannot leave a detached task. Apply has its own handoff on the job.
const SITE_PROFILE_STEP = `
  site_profile_json IS NOT NULL
  AND json_extract(site_profile_json, '$.status') = 'finished'
  AND json_extract(site_profile_json, '$.reportedAt') IS NOT NULL
  AND json_extract(site_profile_json, '$.reportedDuring') IS NOT 'application'
  AND json_extract(site_profile_json, '$.reviewedAt') IS NULL
  AND (json_extract(site_profile_json, '$.report.account') = 'sign_in_needed'
    OR json_extract(site_profile_json, '$.report.personStep') IS NOT NULL)`;

// A site needs attention when searching it fails or its account setup waits
// on something: failed, a sign-in, an incomplete profile or an unreviewed
// step for the person. The card's warning states, so the filter, the Job
// sites banner and the rows agree. (A signed-out site already has
// needs_sign_in health.)
const NEEDS_ATTENTION = `(attention = 1 OR (site_profile_json IS NOT NULL AND (
  json_extract(site_profile_json, '$.status') = 'failed'
  OR (json_extract(site_profile_json, '$.status') <> 'running' AND (
    json_extract(site_profile_json, '$.report.account') = 'sign_in_needed'
    OR json_extract(site_profile_json, '$.report.profile') = 'partial'
    OR (json_extract(site_profile_json, '$.report.personStep') IS NOT NULL
      AND NOT coalesce(json_extract(site_profile_json, '$.reviewedAt')
        >= json_extract(site_profile_json, '$.reportedAt'), 0)))))))`;

const UNCHECKED_ENABLED = `(enabled = 1 AND instruction_status <> 'validated')`;

export function readSiteProfileSteps(store: JobStore) {
  return store
    .sql(
      `SELECT id AS siteId, label,
      CASE WHEN json_extract(site_profile_json, '$.report.account') = 'sign_in_needed'
        THEN 'sign_in' ELSE 'details' END AS kind,
      -- A sign-in without its own instruction reads as one; remaining holds
      -- field labels such as "Sign-in", not instructions.
      COALESCE(json_extract(site_profile_json, '$.report.personStep'),
        'Sign in on the job site to continue setup.') AS instruction,
      json_extract(site_profile_json, '$.reportedAt') AS reportedAt
    FROM job_sites WHERE ${SITE_PROFILE_STEP}
    ORDER BY label, id`,
    )
    .all() as NonNullable<NeedsYouCounts["siteProfileSteps"]>;
}

export const JOB_SITES_SCHEMA = `
CREATE TABLE IF NOT EXISTS job_site_undo (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, items_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS job_sites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL COLLATE NOCASE,
  url TEXT NOT NULL UNIQUE,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  provider TEXT,
  lane TEXT NOT NULL DEFAULT 'auto' CHECK (lane IN ('auto', 'http', 'browser')),
  health TEXT NOT NULL DEFAULT 'unknown' CHECK (health IN ('unknown', 'healthy', 'needs_sign_in', 'blocked', 'failed')),
  last_searched_at TEXT,
  sign_in_state TEXT NOT NULL DEFAULT 'unknown' CHECK (sign_in_state IN ('unknown', 'not_required', 'required', 'signed_in')),
  custom_instructions TEXT,
  instruction_status TEXT NOT NULL DEFAULT 'missing',
  validated_instruction_id TEXT,
  draft_instruction_id TEXT,
  last_debug_run_id TEXT,
  last_verified_at TEXT,
  stale_reason TEXT,
  added_by TEXT NOT NULL DEFAULT 'user' CHECK (added_by IN ('user', 'assistant')),
  batch_id TEXT,
  added_reason TEXT,
  added_request_summary TEXT,
  site_profile_json TEXT,
  attention INTEGER GENERATED ALWAYS AS (health IN ('needs_sign_in', 'blocked', 'failed') OR instruction_status IN ('stale', 'unsupported')) STORED
);
CREATE INDEX IF NOT EXISTS job_sites_label ON job_sites(label, id);
CREATE INDEX IF NOT EXISTS job_sites_enabled ON job_sites(enabled, label, id);
CREATE INDEX IF NOT EXISTS job_sites_attention ON job_sites(attention, label, id);
CREATE INDEX IF NOT EXISTS job_sites_provider ON job_sites(provider, label, id);
CREATE INDEX IF NOT EXISTS job_sites_lane ON job_sites(lane, label, id);
CREATE INDEX IF NOT EXISTS job_sites_health ON job_sites(health, label, id);
CREATE INDEX IF NOT EXISTS job_sites_searched ON job_sites(last_searched_at, id);
CREATE INDEX IF NOT EXISTS job_sites_sign_in ON job_sites(sign_in_state, label, id);
CREATE INDEX IF NOT EXISTS job_sites_batch_id ON job_sites(batch_id, id);
CREATE INDEX IF NOT EXISTS job_sites_profile_steps ON job_sites(label, id) WHERE ${SITE_PROFILE_STEP};
CREATE VIRTUAL TABLE IF NOT EXISTS job_sites_fts USING fts5(label, url, content='job_sites', content_rowid='rowid', tokenize='trigram');
CREATE TRIGGER IF NOT EXISTS job_sites_fts_add AFTER INSERT ON job_sites BEGIN
  INSERT INTO job_sites_fts(rowid, label, url) VALUES (new.rowid, new.label, new.url);
END;
CREATE TRIGGER IF NOT EXISTS job_sites_fts_remove AFTER DELETE ON job_sites BEGIN
  INSERT INTO job_sites_fts(job_sites_fts, rowid, label, url) VALUES ('delete', old.rowid, old.label, old.url);
END;
CREATE TRIGGER IF NOT EXISTS job_sites_fts_update AFTER UPDATE OF label, url ON job_sites BEGIN
  INSERT INTO job_sites_fts(job_sites_fts, rowid, label, url) VALUES ('delete', old.rowid, old.label, old.url);
  INSERT INTO job_sites_fts(rowid, label, url) VALUES (new.rowid, new.label, new.url);
END;
`;

const COLUMNS = `s.id, s.label, s.url, s.enabled, s.provider, s.lane, s.health,
 s.last_searched_at AS lastSearchedAt, s.sign_in_state AS signInState,
 s.custom_instructions AS customInstructions, s.instruction_status AS instructionStatus,
 s.validated_instruction_id AS validatedInstructionId, s.draft_instruction_id AS draftInstructionId,
 s.last_debug_run_id AS lastDebugRunId, s.last_verified_at AS lastVerifiedAt, s.stale_reason AS staleReason,
 s.added_by AS addedBy, s.batch_id AS batchId, s.added_reason AS addedReason,
 s.added_request_summary AS addedRequestSummary, s.site_profile_json AS siteProfileJson`;
type SiteRow = Omit<JobSite, "enabled" | "siteProfile"> & {
  enabled: number;
  siteProfileJson: string | null;
};
const toSite = ({ siteProfileJson, ...row }: SiteRow): JobSite => ({
  ...row,
  enabled: Boolean(row.enabled),
  ...(siteProfileJson
    ? {
        siteProfile: JobSiteProfileStateSchema.parse(
          JSON.parse(siteProfileJson),
        ),
      }
    : {}),
});

export function createJobSitesStore(store: JobStore) {
  const { sql } = store;
  const undo = createRowUndo(store, {
    journal: "job_site_undo",
    cause: "sites",
  });
  let lastChange = { undoId: null as number | null, undoCount: 0 };
  const changed = () =>
    store.notify({ cause: "sites", stages: [], ids: [], searchId: null });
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
  function setSiteProfile(
    id: number,
    expectedUrl: string,
    state: JobSiteProfileState,
  ) {
    const updated = sql(
      "UPDATE job_sites SET site_profile_json = ? WHERE id = ? AND url = ?",
    ).run(
      JSON.stringify(JobSiteProfileStateSchema.parse(state)),
      id,
      expectedUrl,
    );
    if (updated.changes) changed();
    return Boolean(updated.changes);
  }
  return {
    get,
    setSiteProfile,
    /** A board may be set up from Job sites or as part of a selected job.
     * Read the current row in the same transaction. An Apply report never
     * stops an explicit setup, and a late reply can't follow a URL edit. */
    recordSiteProfile(
      id: number,
      expectedUrl: string,
      input: {
        report: JobSiteProfileReport;
        originalFileName: string | null;
        intendedEmail?: string | null;
      } & ({ during: "setup"; startedAt: string } | { during: "application" }),
    ) {
      return store.transaction(() => {
        const site = get(id);
        if (site?.url !== expectedUrl) return null;
        const prior = site.siteProfile;
        if (
          input.during === "setup" &&
          (prior?.status !== "running" || prior.startedAt !== input.startedAt)
        )
          return null;
        const reportedAt = new Date(
          Math.max(
            Date.now(),
            prior?.reportedAt ? Date.parse(prior.reportedAt) + 1 : 0,
          ),
        ).toISOString();
        const running =
          input.during === "application" && prior?.status === "running";
        const { report } = input;
        const state: JobSiteProfileState = {
          status: running ? "running" : "finished",
          startedAt:
            input.during === "setup"
              ? input.startedAt
              : running
                ? prior.startedAt
                : reportedAt,
          reportedAt,
          reportedDuring: input.during,
          intendedEmail: input.intendedEmail ?? null,
          reviewedAt: null,
          creationReportedAt:
            prior?.creationReportedAt ??
            (report.account === "created" ? reportedAt : null),
          originalFileName:
            report.resume === "uploaded" ? input.originalFileName : null,
          report,
          error: null,
        };
        const saved = setSiteProfile(id, expectedUrl, state);
        if (
          saved &&
          (report.account === "created" || report.account === "signed_in")
        ) {
          sql(
            "UPDATE job_sites SET sign_in_state = 'signed_in' WHERE id = ? AND url = ? AND sign_in_state <> 'signed_in'",
          ).run(id, expectedUrl);
        }
        return saved ? state : null;
      });
    },
    reviewSiteProfile(id: number, reportedAt: string) {
      return store.transaction(() => {
        const site = get(id);
        const prior = site?.siteProfile;
        if (!site || !prior?.report || prior.reportedAt !== reportedAt)
          return false;
        return (
          prior.reviewedAt !== null ||
          setSiteProfile(id, site.url, {
            ...prior,
            reviewedAt: new Date().toISOString(),
          })
        );
      });
    },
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
    /** Only the owning desktop process calls this, once on startup. A read
     * from another process must never stop an account setup in progress. */
    interruptSiteProfiles() {
      const result = sql(`UPDATE job_sites
        SET site_profile_json = json_set(site_profile_json, '$.status', 'stopped')
        WHERE site_profile_json IS NOT NULL AND json_extract(site_profile_json, '$.status') = 'running'`).run();
      if (result.changes) changed();
      return Number(result.changes);
    },
    takeUndo() {
      const value = lastChange;
      lastChange = { undoId: null, undoCount: 0 };
      return value;
    },
    undo: (undoId: number) => undo.undo(undoId),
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
    add(input: AddJobSitesInput): AddJobSitesResult {
      const parsed = parseJobSiteUrls(AddJobSitesInputSchema.parse(input).text);
      return store.transaction(() => {
        const change = undo.begin();
        let added = 0,
          duplicates = parsed.duplicates;
        const duplicateUrls = new Set(parsed.duplicateUrls);
        let firstAddedId: number | null = null;
        const insert = sql(
          "INSERT INTO job_sites (label, url) VALUES (?, ?) ON CONFLICT(url) DO NOTHING RETURNING id",
        );
        for (const url of parsed.urls) {
          if (sql("SELECT 1 FROM job_sites WHERE url = ?").get(url)) {
            duplicates++;
            duplicateUrls.add(url);
            continue;
          }
          const label = jobSiteLabel(url);
          const inserted = insert.get(label, url) as { id: number } | undefined;
          if (inserted) {
            change.capture({ table: "job_sites", id: inserted.id }, null);
            added++;
            firstAddedId ??= inserted.id;
          } else {
            duplicates++;
            duplicateUrls.add(url);
          }
        }
        lastChange = change.finish();
        if (added) changed();
        return {
          added,
          duplicates,
          duplicateUrls: [...duplicateUrls],
          invalid: parsed.invalid,
          firstAddedId,
        };
      });
    },
    update(input: UpdateJobSiteInput): JobSite | null {
      const value = UpdateJobSiteInputSchema.parse(input);
      return store.transaction(() => {
        const before = get(value.id);
        lastChange = { undoId: null, undoCount: 0 };
        if (!before) return null;
        const change = undo.begin();
        change.capture({ table: "job_sites", id: value.id });
        const columns: string[] = [];
        const values: SQLInputValue[] = [];
        const keys = {
          label: "label",
          enabled: "enabled",
          lane: "lane",
          customInstructions: "custom_instructions",
        } as const;
        for (const [key, column] of Object.entries(keys)) {
          const name = key as keyof typeof keys;
          if (value[name] !== undefined && value[name] !== before[name]) {
            columns.push(`${column} = ?`);
            values.push(
              typeof value[name] === "boolean"
                ? Number(value[name])
                : (value[name] ?? null),
            );
          }
        }
        const url =
          value.url === undefined
            ? before.url
            : canonicalJobSiteUrl(value.url)!;
        if (url !== before.url) {
          if (
            sql("SELECT 1 FROM job_sites WHERE url = ? AND id <> ?").get(
              url,
              value.id,
            )
          )
            throw new Error("That site is already in your list.");
          columns.push(
            "url = ?",
            "health = 'unknown'",
            "provider = NULL",
            "lane = 'auto'",
            "last_debug_run_id = NULL",
            "last_verified_at = NULL",
            "stale_reason = NULL",
            "sign_in_state = 'unknown'",
            "site_profile_json = NULL",
            "last_searched_at = NULL",
            "validated_instruction_id = NULL",
            "draft_instruction_id = NULL",
            "instruction_status = 'missing'",
          );
          values.push(url);
        }
        if (columns.length) {
          sql(`UPDATE job_sites SET ${columns.join(", ")} WHERE id = ?`).run(
            ...values,
            value.id,
          );
          changed();
        }
        lastChange = change.finish();
        return get(value.id);
      });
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
    record(
      id: number,
      input: JobSiteRuntimeUpdate,
      notify = true,
    ): JobSite | null {
      const patch = JobSiteRuntimeUpdateSchema.parse(input);
      return store.transaction(() => {
        const site = get(id);
        if (!site) return null;
        const names = {
          provider: "provider",
          lane: "lane",
          health: "health",
          lastSearchedAt: "last_searched_at",
          signInState: "sign_in_state",
          instructionStatus: "instruction_status",
          validatedInstructionId: "validated_instruction_id",
          draftInstructionId: "draft_instruction_id",
          lastDebugRunId: "last_debug_run_id",
          lastVerifiedAt: "last_verified_at",
          staleReason: "stale_reason",
        } as const;
        const columns: string[] = [],
          values: SQLInputValue[] = [];
        for (const name of Object.keys(names) as (keyof typeof names)[]) {
          if (patch[name] !== undefined && patch[name] !== site[name]) {
            columns.push(`${names[name]} = ?`);
            values.push(patch[name] ?? null);
            Object.assign(site, { [name]: patch[name] });
          }
        }
        if (columns.length) {
          sql(`UPDATE job_sites SET ${columns.join(", ")} WHERE id = ?`).run(
            ...values,
            id,
          );
          if (notify) changed();
        }
        return site;
      });
    },
    setEnabled(input: SetJobSitesEnabledInput): number {
      const value = SetJobSitesEnabledInputSchema.parse(input);
      return store.transaction(() => {
        const ids =
          "all" in value.selection
            ? value.selection.except
            : value.selection.ids;
        const selection = `id ${"all" in value.selection ? "NOT IN" : "IN"} (SELECT value FROM json_each(?))`;
        const text = value.text.toLowerCase();
        const filter =
          value.filter === "enabled"
            ? "enabled = 1"
            : value.filter === "disabled"
              ? "enabled = 0"
              : value.filter === "needs_attention"
                ? NEEDS_ATTENTION
                : value.filter === "unchecked"
                  ? UNCHECKED_ENABLED
                  : "1";
        const change = undo.begin();
        const selected =
          sql(`SELECT id FROM job_sites WHERE enabled <> ? AND ${selection} AND ${filter}
          AND (instr(lower(label), ?) > 0 OR instr(lower(url), ?) > 0)`).all(
            Number(value.enabled),
            JSON.stringify(ids),
            text,
            text,
          ) as { id: number }[];
        for (const row of selected)
          change.capture({ table: "job_sites", id: row.id });
        const result = sql(
          `UPDATE job_sites SET enabled = ? WHERE enabled <> ? AND ${selection} AND ${filter} AND (instr(lower(label), ?) > 0 OR instr(lower(url), ?) > 0)`,
        ).run(
          Number(value.enabled),
          Number(value.enabled),
          JSON.stringify(ids),
          text,
          text,
        );
        lastChange = change.finish();
        if (result.changes) changed();
        return Number(result.changes);
      });
    },
    remove(id: number): boolean {
      return store.transaction(() => {
        const change = undo.begin();
        change.capture({ table: "job_sites", id });
        const removed = Boolean(
          sql("DELETE FROM job_sites WHERE id = ?").run(id).changes,
        );
        lastChange = change.finish();
        if (removed) changed();
        return removed;
      });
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
    batchManage(
      input: BatchManageJobSourcesInput,
      /** Additional identities for provider host aliases, resolved by Job Finder. */
      aliasKey?: (url: string) => string | null,
    ): BatchManageJobSourcesResult {
      const parsed = BatchManageJobSourcesInputSchema.parse(input);
      return store.transaction(() => {
        const change = undo.begin();
        const { keysFor, existingByKey, existingRows } = siteIndex(
          parsed.action === "add" ? aliasKey : undefined,
        );

        if (parsed.action === "add") {
          const batchId =
            parsed.batchId ??
            `site_batch_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
          const added: BatchAddedJobSite[] = [];
          const skippedDuplicates: BatchSkippedJobSite[] = [];
          const invalid: string[] = [];
          const insert = sql(
            `INSERT INTO job_sites
              (label, url, provider, added_by, batch_id, added_reason, added_request_summary)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(url) DO NOTHING RETURNING id`,
          );
          for (const source of parsed.sources) {
            const canonical = canonicalJobSiteUrl(source.url);
            if (!canonical) {
              invalid.push(source.url);
              continue;
            }
            const keys = keysFor(canonical);
            const existing = keys
              .map((key) => existingByKey.get(key))
              .find(Boolean);
            if (existing) {
              skippedDuplicates.push({
                url: source.url,
                canonicalUrl: canonical,
                label: existing.label,
                existingId: existing.id,
              });
              continue;
            }
            const label = source.label?.trim() || jobSiteLabel(canonical);
            const reason = source.reason?.trim() || null;
            const region = source.region?.trim() || null;
            const storedReason = reason
              ? region && !reason.toLowerCase().includes(region.toLowerCase())
                ? `${reason} (${region})`.slice(0, 500)
                : reason.slice(0, 500)
              : region
                ? `Region: ${region}`.slice(0, 500)
                : null;
            const provider = source.provider?.trim() || null;
            const inserted = insert.get(
              label,
              canonical,
              provider,
              parsed.addedBy,
              batchId,
              storedReason,
              parsed.requestSummary ?? null,
            ) as { id: number } | undefined;
            if (inserted) {
              change.capture({ table: "job_sites", id: inserted.id }, null);
              const row = {
                id: inserted.id,
                label,
                url: canonical,
                batchId,
                enabled: 1,
              };
              for (const key of keys) existingByKey.set(key, row);
              added.push({
                id: inserted.id,
                label,
                url: canonical,
                provider,
                reason,
                region,
                addedBy: parsed.addedBy,
                batchId,
              });
            } else {
              const race = sql(
                "SELECT id, label FROM job_sites WHERE url = ?",
              ).get(canonical) as { id: number; label: string } | undefined;
              skippedDuplicates.push({
                url: source.url,
                canonicalUrl: canonical,
                label: race?.label ?? label,
                existingId: race?.id ?? null,
              });
            }
          }
          lastChange = change.finish();
          if (added.length > 0) changed();
          return {
            action: "add",
            batchId,
            added,
            skippedDuplicates,
            removed: [],
            invalid,
          };
        }

        const removed: BatchRemovedJobSite[] = [];
        const invalid: string[] = [];
        const targets: {
          id: number;
          label: string;
          url: string;
          batchId: string | null;
        }[] = [];
        const seenIds = new Set<number>();
        if (parsed.sources.length > 0) {
          for (const source of parsed.sources) {
            const canonical = canonicalJobSiteUrl(source.url);
            if (!canonical) {
              invalid.push(source.url);
              continue;
            }
            const existing = existingByKey.get(siteComparisonKey(canonical));
            if (
              existing &&
              (!parsed.batchId || existing.batchId === parsed.batchId) &&
              !seenIds.has(existing.id)
            ) {
              seenIds.add(existing.id);
              targets.push(existing);
            }
          }
        } else if (parsed.batchId) {
          for (const row of existingRows) {
            if (row.batchId === parsed.batchId && !seenIds.has(row.id)) {
              seenIds.add(row.id);
              targets.push(row);
            }
          }
        }
        for (const target of targets) {
          change.capture({ table: "job_sites", id: target.id });
          const deleted = Boolean(
            sql("DELETE FROM job_sites WHERE id = ?").run(target.id).changes,
          );
          if (deleted) {
            removed.push({
              id: target.id,
              label: target.label,
              url: target.url,
              batchId: target.batchId,
            });
          }
        }
        lastChange = change.finish();
        if (removed.length > 0) changed();
        return {
          action: "remove",
          batchId: parsed.batchId ?? null,
          added: [],
          skippedDuplicates: [],
          removed,
          invalid,
        };
      });
    },
  };
}
export type JobSitesStore = ReturnType<typeof createJobSitesStore>;
