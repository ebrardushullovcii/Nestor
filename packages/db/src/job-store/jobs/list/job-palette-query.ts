import type { JobStage, PaletteJobMatch } from "@nestor/contracts";
import type { Statements } from "../../shared/statements";
import { LITERAL_JOB_TEXT_CLAUSE } from "./job-text-query";
import { FRESH_AT } from "./job-list-sql";

export type PaletteCandidateRow = {
  id: number;
  stage: JobStage;
  title: string;
  company: string;
  location: string;
  app_state?: PaletteJobMatch["applicationReason"];
};

export function isAsciiString(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) >= 128) return false;
  }
  return true;
}

function isAsciiTokenChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  );
}

/**
 * Exact equivalent of SQLite FTS5 default `unicode61` prefix matching on pure
 * ASCII strings: tokens are contiguous `[0-9A-Za-z]` runs folded to lowercase.
 */
function hasAsciiTokenPrefix(text: string, lowerPrefix: string): boolean {
  const prefixLen = lowerPrefix.length;
  const textLen = text.length;
  let atTokenStart = true;
  for (let i = 0; i < textLen; i += 1) {
    const code = text.charCodeAt(i);
    if (!isAsciiTokenChar(code)) {
      atTokenStart = true;
      continue;
    }
    if (!atTokenStart) continue;
    atTokenStart = false;
    if (i + prefixLen > textLen) continue;
    let matched = true;
    for (let k = 0; k < prefixLen; k += 1) {
      const ch = text.charCodeAt(i + k);
      const folded = ch >= 65 && ch <= 90 ? ch + 32 : ch;
      if (folded !== lowerPrefix.charCodeAt(k)) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

export function matchesAsciiPaletteRow(
  row: PaletteCandidateRow,
  lowerWords: readonly string[],
): boolean {
  for (let i = 0; i < lowerWords.length; i += 1) {
    const word = lowerWords[i]!;
    if (
      !hasAsciiTokenPrefix(row.title, word) &&
      !hasAsciiTokenPrefix(row.company, word) &&
      !hasAsciiTokenPrefix(row.location, word)
    ) {
      return false;
    }
  }
  return true;
}

export function searchPaletteStagesViaFts(
  sql: Statements,
  match: string,
  literalParam: string | null,
  stages: readonly JobStage[],
  limit: number,
): Map<JobStage, PaletteCandidateRow[]> {
  const byStage = new Map<JobStage, PaletteCandidateRow[]>();
  for (const stage of stages) byStage.set(stage, []);
  if (stages.length === 0) return byStage;
  const literalClause =
    literalParam !== null ? ` AND ${LITERAL_JOB_TEXT_CLAUSE}` : "";
  const arms = stages.map(
    (stage, ord) =>
      `SELECT ${ord} AS stage_ord, id, stage, title, company, location, fit_score, fresh_at, found_at FROM (
         SELECT j.id, j.stage, j.title, j.company, j.location, j.fit_score, ${FRESH_AT} AS fresh_at, j.found_at
         FROM jobs j
         WHERE j.stage = '${stage}' AND j.id IN (SELECT id FROM hits)${literalClause}
         ORDER BY j.fit_score DESC, ${FRESH_AT} DESC, j.found_at DESC, j.id DESC
         LIMIT ?
       )`,
  );
  const rows = sql(
    `WITH hits(id) AS MATERIALIZED (
       SELECT rowid FROM jobs_text WHERE jobs_text MATCH ?
     ),
     top_rows AS (
       ${arms.join("\n       UNION ALL\n       ")}
     )
     SELECT t.id, t.stage, t.title, t.company, t.location
     FROM top_rows t
     ORDER BY t.stage_ord ASC, t.fit_score DESC, t.fresh_at DESC, t.found_at DESC, t.id DESC`,
  ).all(
    match,
    ...stages.flatMap(() =>
      literalParam !== null ? [literalParam, limit] : [limit],
    ),
  ) as PaletteCandidateRow[];
  for (const row of rows) {
    byStage.get(row.stage)?.push(row);
  }
  return byStage;
}

export function searchPaletteStagesByLiteral(
  sql: Statements,
  literalParam: string,
  stages: readonly JobStage[],
  limit: number,
): Map<JobStage, PaletteCandidateRow[]> {
  const byStage = new Map<JobStage, PaletteCandidateRow[]>();
  for (const stage of stages) byStage.set(stage, []);
  if (stages.length === 0) return byStage;
  const arms = stages.map(
    (stage, ord) =>
      `SELECT ${ord} AS stage_ord, id, stage, title, company, location, fit_score, fresh_at, found_at FROM (
         SELECT j.id, j.stage, j.title, j.company, j.location, j.fit_score, ${FRESH_AT} AS fresh_at, j.found_at
         FROM jobs j
         WHERE j.stage = '${stage}' AND ${LITERAL_JOB_TEXT_CLAUSE}
         ORDER BY j.fit_score DESC, ${FRESH_AT} DESC, j.found_at DESC, j.id DESC
         LIMIT ?
       )`,
  );
  const rows = sql(
    `WITH top_rows AS (
       ${arms.join("\n       UNION ALL\n       ")}
     )
     SELECT t.id, t.stage, t.title, t.company, t.location
     FROM top_rows t
     ORDER BY t.stage_ord ASC, t.fit_score DESC, t.fresh_at DESC, t.found_at DESC, t.id DESC`,
  ).all(
    ...stages.flatMap(() => [literalParam, limit]),
  ) as PaletteCandidateRow[];
  for (const row of rows) {
    byStage.get(row.stage)?.push(row);
  }
  return byStage;
}
