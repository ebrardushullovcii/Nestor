import type { JobStage, SourcePostingDate } from "@nestor/contracts";
import {
  extractSourcePostingDatesFromJob,
  mergeSourcePostingDates,
  selectAuthoritativePostedAtMs,
} from "../../postings/source-posting-dates";
import type { Statements } from "../../shared/statements";
import { normalizeUrl } from "../../postings/urls";
import { isEmployerOrAtsListingUrl } from "../../postings/apply-targets";
import { savedRequisitionsConflict } from "./posting-matches";
import type { SamePostingMerge } from "../../shared/store";

/** Strictly preserves applied > resume > shortlisted > found > hidden. */
export function progress(stage: JobStage, hideOwner: string | null): number {
  switch (stage) {
    case "applied":
      return 5;
    case "resume":
      return 4;
    case "shortlisted":
      return 3;
    case "found":
      return 2;
    case "hidden":
      return hideOwner === "person" || hideOwner === null ? 1 : 0;
  }
}

/** Tables that reference jobs, with the column and whether it holds one row per job. */
export function jobReferences(
  sql: Statements,
): { table: string; column: string; onePerJob: boolean }[] {
  const tables = (
    sql(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
    ).all() as { name: string }[]
  ).map((row) => row.name);
  const references: { table: string; column: string; onePerJob: boolean }[] =
    [];
  for (const table of tables) {
    const keys = sql(
      "SELECT [table] AS target, [from] AS column FROM pragma_foreign_key_list(?)",
    ).all(table) as { target: string; column: string }[];
    for (const key of keys) {
      if (key.target !== "jobs") continue;
      const unique = (
        sql(
          `SELECT il.name FROM pragma_index_list(?) il WHERE il."unique" = 1`,
        ).all(table) as { name: string }[]
      ).some((index) => {
        const columns = (
          sql("SELECT name FROM pragma_index_info(?)").all(index.name) as {
            name: string | null;
          }[]
        ).map((column) => column.name);
        return columns.length === 1 && columns[0] === key.column;
      });
      const primary = (
        sql("SELECT name, pk FROM pragma_table_info(?) WHERE pk > 0").all(
          table,
        ) as { name: string; pk: number }[]
      ).map((column) => column.name);
      references.push({
        table,
        column: key.column,
        onePerJob:
          unique || (primary.length === 1 && primary[0] === key.column),
      });
    }
  }
  return references;
}

/**
 * Joins two saved jobs found to be one posting, by the same rule as the
 * startup merge. Returns the kept job, or null when each has its own
 * application, tracker entry or resume and they stay apart.
 */
export function joinSavedJobs(
  sql: Statements,
  left: number,
  right: number,
): number | null {
  if (savedRequisitionsConflict(sql, left, right)) return null;
  const result = mergePair(
    sql,
    jobReferences(sql),
    Math.min(left, right),
    Math.max(left, right),
  );
  return "kept" in result ? result.kept : null;
}

export function mergePair(
  sql: Statements,
  references: ReturnType<typeof jobReferences>,
  first: number,
  second: number,
  allowResumeOverlap?: boolean,
): SamePostingMerge | { tables: string[] } {
  const owned = (table: string, column: string, id: number) =>
    Boolean(
      sql(`SELECT 1 FROM "${table}" WHERE "${column}" = ? LIMIT 1`).get(id),
    );
  const hasSendOutcome = (id: number) =>
    Boolean(
      sql("SELECT 1 FROM send_outcomes WHERE job_id = ? LIMIT 1").get(
        String(id),
      ),
    );
  // The listing body, fit and other per-job derivations follow the kept job.
  const derived = new Set(["job_details"]);
  const records = references.filter(
    (reference) => reference.onePerJob && !derived.has(reference.table),
  );
  const both = records
    .filter(
      (reference) =>
        owned(reference.table, reference.column, first) &&
        owned(reference.table, reference.column, second),
    )
    .map((reference) => reference.table);
  if (hasSendOutcome(first) && hasSendOutcome(second)) {
    both.push("send_outcomes");
  }
  if (
    both.length &&
    !(allowResumeOverlap && both.every((table) => table === "resumes"))
  ) {
    return { tables: both };
  }
  const rank = (id: number) => {
    const row = sql("SELECT stage, hide_owner FROM jobs WHERE id = ?").get(
      id,
    ) as { stage: JobStage; hide_owner: string | null };
    const records_ = records.filter((reference) =>
      owned(reference.table, reference.column, id),
    ).length;
    return (
      (hasSendOutcome(id) ? 1000 : 0) +
      progress(row.stage, row.hide_owner) * 100 +
      records_ * 10
    );
  };
  const [kept, merged] =
    rank(second) > rank(first) ? [second, first] : [first, second];
  // Shared destinations and requisition keys include the owner in the key.
  // Release the old suffix before SQLite can reuse the deleted job's ID.
  for (const { key } of sql(
    `SELECT key FROM job_keys WHERE job_id=?
       AND ((key >= 'apply:' AND key < 'apply;') OR (key >= 'req:' AND key < 'req;'))`,
  ).all(merged) as { key: string }[]) {
    sql("INSERT OR IGNORE INTO job_keys (key, job_id) VALUES (?, ?)").run(
      key.slice(0, key.lastIndexOf("|") + 1) + kept,
      kept,
    );
    sql("DELETE FROM job_keys WHERE key=?").run(key);
  }
  // Preserve per-source posting dates across both merged rows and ensure
  // employer ATS publication date beats board date.
  const dateRowStmt = sql(
    `SELECT j.url, j.company, j.source_label, j.posted_at, d.facts_json
     FROM jobs j JOIN job_details d ON d.job_id = j.id
     WHERE j.id = ?`,
  );
  const readSourceDates = (id: number): SourcePostingDate[] => {
    const row = dateRowStmt.get(id) as
      | {
          url: string;
          company: string;
          source_label: string;
          posted_at: number;
          facts_json: string;
        }
      | undefined;
    if (!row) return [];
    let facts: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(row.facts_json);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        facts = parsed as Record<string, unknown>;
      }
    } catch {
      facts = {};
    }
    return extractSourcePostingDatesFromJob({
      url: row.url,
      company: row.company,
      sourceId: row.source_label,
      sourceLabel: row.source_label,
      postedAt:
        row.posted_at > 0 ? new Date(row.posted_at).toISOString() : null,
      facts: {
        atsProvider:
          typeof facts.atsProvider === "string" ? facts.atsProvider : null,
        employerPosting:
          facts.employerPosting && typeof facts.employerPosting === "object"
            ? (facts.employerPosting as { pageUrl: string; postedAt?: string })
            : undefined,
        sourcePostingDates: Array.isArray(facts.sourcePostingDates)
          ? (facts.sourcePostingDates as SourcePostingDate[])
          : undefined,
      },
      isEmployerOrAtsUrl: isEmployerOrAtsListingUrl,
    });
  };
  const mergedDates = mergeSourcePostingDates({
    existing: readSourceDates(kept),
    incoming: readSourceDates(merged),
    normalizeUrl,
    now: Date.now(),
    repostMinAdvanceMs: 7 * 24 * 60 * 60 * 1000,
    repostMaxFutureSkewMs: 24 * 60 * 60 * 1000,
  });
  const bestPostedAt = selectAuthoritativePostedAtMs(mergedDates);
  for (const { table, column } of references)
    sql(
      `UPDATE OR IGNORE "${table}" SET "${column}" = ? WHERE "${column}" = ?`,
    ).run(kept, merged);
  sql(
    `UPDATE jobs SET
       found_at = min(found_at, (SELECT found_at FROM jobs WHERE id = ?)),
       seen_at = max(seen_at, (SELECT seen_at FROM jobs WHERE id = ?)),
       posted_at = CASE WHEN ? > 0 THEN ? ELSE posted_at END,
       apply_url = coalesce(apply_url, (SELECT apply_url FROM jobs WHERE id = ?)),
       source_count = (SELECT count(DISTINCT site) FROM job_sightings WHERE job_id = ?)
     WHERE id = ?`,
  ).run(merged, merged, bestPostedAt, bestPostedAt, merged, kept, kept);
  if (mergedDates.length > 0) {
    sql(
      "UPDATE job_details SET facts_json = json_set(facts_json, '$.sourcePostingDates', json(?)) WHERE job_id = ?",
    ).run(JSON.stringify(mergedDates), kept);
  }
  // What could not move is a repeat of the kept job's own row.
  sql("DELETE FROM jobs WHERE id = ?").run(merged);
  return { kept, merged };
}

export type MergeReferenceState = {
  references: ReturnType<typeof jobReferences> | null;
};

export type MergeListing = {
  id: number;
  company: string;
  title: string;
  location: string;
  url: string;
  apply_url: string | null;
  stage: JobStage;
  hide_owner: string | null;
};
