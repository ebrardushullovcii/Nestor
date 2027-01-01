import type { StatementSync } from "node:sqlite";
import type { JobStage, PaletteJobMatch } from "@nestor/contracts";
import { fixedPlan, type Statements } from "../../shared/statements";
import { REAPPROVED_AFTER_STOP } from "../../status/shortlist-status";
import { APPLICATION_STATUS_VIEW } from "../../status/status";
import {
  LITERAL_JOB_TEXT_CLAUSE,
  parseJobTextQuery,
  literalTermsParam,
  type ParsedJobTextQuery,
} from "./job-text-query";
import {
  type PaletteCandidateRow,
  isAsciiString,
  matchesAsciiPaletteRow,
  searchPaletteStagesViaFts,
  searchPaletteStagesByLiteral,
} from "./job-palette-query";
import { FRESH_AT } from "./job-list-sql";

const PALETTE_STAGES: readonly JobStage[] = [
  "found",
  "shortlisted",
  "resume",
  "applied",
  "hidden",
];

const PALETTE_FTS_PROBE_LIMIT = 256;

const ASCII_ALNUM_WORD = /^[A-Za-z0-9]+$/u;

/**
 * The application status search shows beside a job `j` (its application `a`):
 * the one rule's reason, for a job past Find jobs. A job the person approved
 * again after a stop reads by its resume, and an archived application is
 * named only in the Archived view.
 */
const PALETTE_APPLICATION_REASON = `CASE
  WHEN j.stage NOT IN ('shortlisted','resume','applied') THEN NULL
  WHEN j.stage = 'resume' AND ${REAPPROVED_AFTER_STOP} THEN NULL
  ELSE (SELECT s.reason FROM ${APPLICATION_STATUS_VIEW} s
    WHERE s.job_id = j.id AND s.archived = 0)
END`;

function attachPaletteApplicationReasons(
  sql: Statements,
  candidateRows: readonly PaletteCandidateRow[],
): Map<number, PaletteJobMatch["applicationReason"]> {
  const reasons = new Map<number, PaletteJobMatch["applicationReason"]>();
  if (candidateRows.length === 0) return reasons;
  const found = sql(
    `SELECT a.job_id, ${PALETTE_APPLICATION_REASON} AS reason FROM applications a
     JOIN jobs j ON j.id = a.job_id
     WHERE a.job_id IN (SELECT value FROM json_each(?))`,
  ).all(JSON.stringify(candidateRows.map((row) => row.id))) as {
    job_id: number;
    reason: PaletteJobMatch["applicationReason"];
  }[];
  for (const row of found) reasons.set(row.job_id, row.reason);
  return reasons;
}

/**
 * Single-query cross-stage palette search with exact FTS5 semantics and zero
 * cache:
 *  - Selective queries (<= 256 FTS hits) stop after a bounded FTS5 probe and
 *    fetch only the matching rows by primary key.
 *  - Broad pure-ASCII queries (> 256 FTS hits) read top rows per stage in
 *    `jobs_by_fit` order and match ASCII `unicode61` word prefixes directly,
 *    falling back to materialized FTS5 only for any stage that hits non-ASCII
 *    text or does not fill `limit` within the initial index window.
 */
export function searchPaletteJobs(
  sql: Statements,
  text: string,
  perStage = 8,
): PaletteJobMatch[] {
  const parsed = parseJobTextQuery(text);
  if (parsed.ftsWords.length === 0 && parsed.literalTerms.length === 0) {
    return [];
  }
  const limit = Math.max(1, Math.min(Math.trunc(perStage) || 8, 50));
  const literalParam = literalTermsParam(parsed.literalTerms);

  if (!parsed.ftsMatch) {
    const byStage = searchPaletteStagesByLiteral(
      sql,
      literalParam!,
      PALETTE_STAGES,
      limit,
    );
    const appStates = attachPaletteApplicationReasons(
      sql,
      [...byStage.values()].flat(),
    );
    return PALETTE_STAGES.flatMap((stage) =>
      (byStage.get(stage) ?? []).map((row) => ({
        id: row.id,
        stage: row.stage,
        title: row.title,
        company: row.company,
        location: row.location,
        applicationReason: appStates.get(row.id) ?? null,
      })),
    );
  }

  const probe = sql(
    "SELECT rowid AS id FROM jobs_text WHERE jobs_text MATCH ? LIMIT ?",
  ).all(parsed.ftsMatch, PALETTE_FTS_PROBE_LIMIT + 1) as { id: number }[];
  if (probe.length === 0) return [];

  if (probe.length <= PALETTE_FTS_PROBE_LIMIT) {
    const literalClause =
      literalParam !== null ? ` AND ${LITERAL_JOB_TEXT_CLAUSE}` : "";
    const rows = sql(
      fixedPlan(`SELECT j.id, j.stage, j.title, j.company, j.location,
              ${PALETTE_APPLICATION_REASON} AS app_state
       FROM jobs j
       LEFT JOIN applications a ON a.job_id = j.id
       WHERE j.id IN (SELECT value FROM json_each(?))${literalClause}
       ORDER BY j.fit_score DESC, ${FRESH_AT} DESC, j.found_at DESC, j.id DESC`),
    ).all(
      JSON.stringify(probe.map((hit) => hit.id)),
      ...(literalParam !== null ? [literalParam] : []),
    ) as (PaletteCandidateRow & {
      app_state: PaletteJobMatch["applicationReason"];
    })[];
    const byStage = new Map<JobStage, PaletteJobMatch[]>();
    for (const stage of PALETTE_STAGES) byStage.set(stage, []);
    for (const row of rows) {
      const bucket = byStage.get(row.stage);
      if (!bucket || bucket.length >= limit) continue;
      bucket.push({
        id: row.id,
        stage: row.stage,
        title: row.title,
        company: row.company,
        location: row.location,
        applicationReason: row.app_state,
      });
    }
    return PALETTE_STAGES.flatMap((stage) => byStage.get(stage) ?? []);
  }

  const { byStage } = collectPaletteCandidates({
    literalParam,
    parsed,
    limit,
    sql,
  });

  const appStates = attachPaletteApplicationReasons(
    sql,
    [...byStage.values()].flat(),
  );
  return PALETTE_STAGES.flatMap((stage) =>
    (byStage.get(stage) ?? []).map((row) => ({
      id: row.id,
      stage: row.stage,
      title: row.title,
      company: row.company,
      location: row.location,
      applicationReason: appStates.get(row.id) ?? null,
    })),
  );
}

function readAsciiStage(input: {
  stageStmt: StatementSync;
  stage: "found" | "hidden" | "shortlisted" | "resume" | "applied";
  batchSize: number;
  lowerWords: string[];
  limit: number;
  byStage: Map<
    "found" | "hidden" | "shortlisted" | "resume" | "applied",
    PaletteCandidateRow[]
  >;
  fallbackStages: ("found" | "hidden" | "shortlisted" | "resume" | "applied")[];
}) {
  const {
    stageStmt,
    stage,
    batchSize,
    lowerWords,
    limit,
    byStage,
    fallbackStages,
  } = input;
  const batch = stageStmt.all(stage, batchSize) as PaletteCandidateRow[];
  const matched: PaletteCandidateRow[] = [];
  let needsFallback = false;
  for (let i = 0; i < batch.length; i += 1) {
    const row = batch[i]!;
    if (
      !isAsciiString(row.title) ||
      !isAsciiString(row.company) ||
      !isAsciiString(row.location)
    ) {
      needsFallback = true;
      break;
    }
    if (matchesAsciiPaletteRow(row, lowerWords)) {
      matched.push(row);
      if (matched.length >= limit) break;
    }
  }
  if (!needsFallback && (matched.length >= limit || batch.length < batchSize)) {
    byStage.set(stage, matched);
  } else {
    fallbackStages.push(stage);
  }
}

function collectPaletteCandidates(input: {
  literalParam: string | null;
  parsed: ParsedJobTextQuery;
  limit: number;
  sql: Statements;
}) {
  const { literalParam, parsed, limit, sql } = input;
  const byStage = new Map<JobStage, PaletteCandidateRow[]>();
  const fallbackStages: JobStage[] = [];
  const asciiQuery =
    literalParam === null &&
    parsed.ftsWords.every((word) => ASCII_ALNUM_WORD.test(word));

  if (asciiQuery) {
    const lowerWords = parsed.ftsWords.map((word) => word.toLowerCase());
    const batchSize = Math.max(limit * 8, 64);
    const stageStmt = sql(
      `SELECT j.id, j.stage, j.title, j.company, j.location
       FROM jobs j
       WHERE j.stage = ?
       ORDER BY j.fit_score DESC, ${FRESH_AT} DESC, j.found_at DESC, j.id DESC
       LIMIT ?`,
    );
    for (const stage of PALETTE_STAGES) {
      readAsciiStage({
        stageStmt,
        stage,
        batchSize,
        lowerWords,
        limit,
        byStage,
        fallbackStages,
      });
    }
  } else {
    fallbackStages.push(...PALETTE_STAGES);
  }

  if (fallbackStages.length > 0) {
    const fallback = searchPaletteStagesViaFts(
      sql,
      parsed.ftsMatch!,
      literalParam,
      fallbackStages,
      limit,
    );
    for (const [stage, rows] of fallback) {
      byStage.set(stage, rows);
    }
  }

  return { byStage };
}
