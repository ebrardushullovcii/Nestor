import type { StatementSync } from "node:sqlite";
import type { Statements } from "../../shared/statements";
import { normalizeUrl } from "../../postings/urls";
import { rolePrefix } from "../../postings/employer-names";
import { savedPostingFacts } from "./posting-facts";
import {
  samePostingCandidates,
  savedRequisitionsConflict,
} from "./posting-matches";
import type { SamePostingMergeReport } from "../../shared/store";
import {
  jobReferences,
  mergePair,
  type MergeReferenceState,
} from "./same-posting-pair";

export function* mergeRoleGroups(input: {
  groups: Map<string, number[]>;
  resolve: (id: number) => number;
  exists: StatementSync;
  sql: Statements;
  apart: Set<string>;
  mergeState: MergeReferenceState;
  report: SamePostingMergeReport;
  mergedInto: Map<number, number>;
}) {
  const { groups, resolve, exists, sql, apart, report, mergedInto } = input;
  const { mergeState } = input;
  for (const [prefix, ids] of groups) {
    yield;
    if (ids.length < 2) continue;
    // Cross-board collapse for distinct-board sightings sharing normalized
    // employer+title. Same-board or shared generic-portal postings without
    // posting-level evidence stay distinct.
    const surviving = [
      ...new Set(ids.map(resolve).filter((id) => Boolean(exists.get(id)))),
    ].sort((a, b) => a - b);
    if (surviving.length < 2) continue;
    for (const id of surviving) {
      yield;
      if (!exists.get(id)) continue;
      const own = savedPostingFacts(sql, id);
      // Only earlier jobs: a later one meets this job from its own turn.
      const candidates = samePostingCandidates(sql, prefix, own, id).filter(
        (other) => other < id,
      );
      if (candidates.length !== 1) continue;
      const other = candidates[0]!;
      const pair = `${other}:${id}`;
      if (apart.has(pair)) continue;
      mergeState.references ??= jobReferences(sql);
      const result = mergePair(sql, mergeState.references, other, id);
      if ("tables" in result) {
        apart.add(pair);
        report.keptApart.push({ ids: [other, id], tables: result.tables });
      } else {
        mergedInto.set(result.merged, result.kept);
        report.merged.push(result);
      }
    }
  }
}

export function* indexRoleGroups(
  report: SamePostingMergeReport,
  sql: Statements,
  addKey: StatementSync,
) {
  // Ensure every surviving job carries a normalized legal-form role key so
  // aliases such as "Proxify" and "Proxify AB" land in one role group.
  // Jobs just untangled had corrupted metadata; wait for their own page read.
  const untangledIds = new Set(report.untangled.map((entry) => entry.id));
  const existingRoleKeys = new Map<number, string[]>();
  for (const row of sql(
    "SELECT key, job_id FROM job_keys WHERE key >= 'role:' AND key < 'role;'",
  ).all() as { key: string; job_id: number }[]) {
    yield;
    const keys = existingRoleKeys.get(row.job_id) ?? [];
    keys.push(row.key);
    existingRoleKeys.set(row.job_id, keys);
  }
  for (const job of sql(
    "SELECT id, company, title FROM jobs ORDER BY id",
  ).all() as { id: number; company: string; title: string }[]) {
    yield;
    if (untangledIds.has(job.id)) continue;
    const prefix = rolePrefix(job.company, job.title);
    const currentKeys = existingRoleKeys.get(job.id) ?? [];
    if (!prefix) {
      if (currentKeys.length) {
        sql(
          "DELETE FROM job_keys WHERE job_id = ? AND key >= 'role:' AND key < 'role;'",
        ).run(job.id);
      }
      continue;
    }
    const hasNormalized = currentKeys.some((key) => key.startsWith(prefix));
    const hasStale = currentKeys.some((key) => !key.startsWith(prefix));
    if (hasStale) {
      sql(
        "DELETE FROM job_keys WHERE job_id = ? AND key >= 'role:' AND key < 'role;'",
      ).run(job.id);
      addKey.run(`${prefix}${job.id}`, job.id);
    } else if (!hasNormalized) {
      addKey.run(`${prefix}${job.id}`, job.id);
    }
  }
  const groups = new Map<string, number[]>();
  for (const row of sql(
    "SELECT key, job_id FROM job_keys WHERE key >= 'role:' AND key < 'role;' ORDER BY key",
  ).all() as { key: string; job_id: number }[]) {
    yield;
    const prefix = row.key.slice(0, row.key.lastIndexOf("|") + 1);
    const ids = groups.get(prefix) ?? [];
    if (!ids.includes(row.job_id)) ids.push(row.job_id);
    groups.set(prefix, ids);
  }

  return { groups };
}

export function* mergeRedirectedListings(input: {
  sql: Statements;
  resolve: (id: number) => number;
  exists: StatementSync;
  apart: Set<string>;
  mergeState: MergeReferenceState;
  report: SamePostingMergeReport;
  mergedInto: Map<number, number>;
  addKey: StatementSync;
}) {
  const { sql, resolve, exists, apart, report, mergedInto, addKey } = input;
  const { mergeState } = input;
  // Pre-existing redirect duplicates: a listing card read whose source URL
  // matched an earlier job's key but was saved as a separate job under its
  // redirected canonical URL.
  const redirectLinks = sql(
    `SELECT DISTINCT k.job_id AS first_id, e.job_id AS second_id, e.url AS card_url
     FROM listing_card_evidence e
     JOIN job_keys k ON k.key = 'url:' || e.url
     WHERE e.job_id <> k.job_id
     ORDER BY min(k.job_id, e.job_id), max(k.job_id, e.job_id)`,
  ).all() as { first_id: number; second_id: number; card_url: string }[];
  for (const link of redirectLinks) {
    yield;
    const left = resolve(link.first_id);
    const right = resolve(link.second_id);
    if (left === right || !exists.get(left) || !exists.get(right)) continue;
    if (savedRequisitionsConflict(sql, left, right)) continue;
    const [first, second] = left < right ? [left, right] : [right, left];
    const pair = `${first}:${second}`;
    if (apart.has(pair)) continue;
    const urls = (
      sql(
        `SELECT url FROM jobs WHERE id IN (?, ?)
         UNION
         SELECT url FROM job_sightings WHERE job_id IN (?, ?)`,
      ).all(first, second, first, second) as { url: string }[]
    ).map((row) => row.url);
    mergeState.references ??= jobReferences(sql);
    const result = mergePair(sql, mergeState.references, first, second);
    if ("tables" in result) {
      apart.add(pair);
      report.keptApart.push({ ids: [first, second], tables: result.tables });
    } else {
      mergedInto.set(result.merged, result.kept);
      addKey.run(`alias:${link.card_url}`, result.kept);
      for (const url of urls)
        addKey.run(`alias:${normalizeUrl(url)}`, result.kept);
      report.merged.push(result);
    }
  }
}
