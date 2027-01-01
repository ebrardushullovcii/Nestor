import type { SQLInputValue } from "node:sqlite";

const PURE_FTS_WORD = /^[\p{L}\p{N}][\p{L}\p{N}\p{M}]*$/u;

// Every ASCII punctuation character is a separator in SQLite FTS5 `unicode61`,
// so any ASCII alphanumeric run of length >= 2 right after one is guaranteed to
// start an FTS5 token in every string that contains the literal term.
const ASCII_SEP_TOKEN =
  /[\x21-\x2F\x3A-\x40\x5B-\x60\x7B-\x7E]([A-Za-z0-9]{2,})/g;

export const LITERAL_JOB_TEXT_CLAUSE = `NOT EXISTS (
  SELECT 1 FROM json_each(?) term WHERE NOT (
    j.title LIKE term.value ESCAPE '\\'
    OR j.company LIKE term.value ESCAPE '\\'
    OR j.location LIKE term.value ESCAPE '\\'
  )
)`;

export function asciiLower(text: string): string {
  return text.replace(/[A-Z]+/g, (part) => part.toLowerCase());
}

function escapeLikePattern(term: string): string {
  return `%${term.replace(/[\\%_]/gu, "\\$&")}%`;
}

export interface ParsedJobTextQuery {
  ftsWords: string[];
  literalTerms: string[];
  ftsMatch: string | null;
}

export function parseJobTextQuery(text: string): ParsedJobTextQuery {
  const raw = text.trim().split(/\s+/u);
  const ftsWords: string[] = [];
  const literalTerms: string[] = [];
  const ftsTokens: string[] = [];
  const seenWords = new Set<string>();
  const seenFts = new Set<string>();
  const seenLiteral = new Set<string>();

  const pushFtsToken = (token: string) => {
    const key = token.toLowerCase();
    if (seenFts.has(key)) return;
    seenFts.add(key);
    ftsTokens.push(token);
  };

  for (const term of raw) {
    if (!term) continue;
    if (PURE_FTS_WORD.test(term)) {
      const key = term.toLowerCase();
      if (!seenWords.has(key)) {
        seenWords.add(key);
        ftsWords.push(term);
      }
      pushFtsToken(term);
      continue;
    }
    const litKey = asciiLower(term);
    if (!seenLiteral.has(litKey)) {
      seenLiteral.add(litKey);
      literalTerms.push(term);
    }
    for (const match of term.matchAll(ASCII_SEP_TOKEN)) {
      if (match[1]) pushFtsToken(match[1]);
    }
  }

  return {
    ftsWords,
    literalTerms,
    ftsMatch:
      ftsTokens.length > 0
        ? ftsTokens.map((token) => `"${token}"*`).join(" ")
        : null,
  };
}

export function literalTermsParam(
  literalTerms: readonly string[],
): string | null {
  return literalTerms.length > 0
    ? JSON.stringify(literalTerms.map(escapeLikePattern))
    : null;
}

/**
 * FTS5 prefix query for the safe tokenizable parts of `text`.
 * Pure punctuation terms (e.g. `-`) never emit empty FTS5 phrases.
 */
export function toTextMatch(text: string): string | null {
  return parseJobTextQuery(text).ftsMatch;
}

/**
 * Shared text-filter predicates for `jobs j` (`listJobs`, `countJobs`, bulk
 * actions, and `tracker`): pure words use FTS5 `unicode61` prefix matching
 * (preserving diacritic folding), while terms with punctuation or symbols
 * require literal case-insensitive substring matches on title/company/location
 * (with sound FTS5 narrowing whenever available).
 */
export function jobTextFilterSql(text: string): {
  clauses: string[];
  params: SQLInputValue[];
} {
  const parsed = parseJobTextQuery(text);
  const clauses: string[] = [];
  const params: SQLInputValue[] = [];
  if (parsed.ftsMatch) {
    clauses.push(
      "j.rowid IN (SELECT rowid FROM jobs_text WHERE jobs_text MATCH ?)",
    );
    params.push(parsed.ftsMatch);
  }
  const literalParam = literalTermsParam(parsed.literalTerms);
  if (literalParam !== null) {
    clauses.push(LITERAL_JOB_TEXT_CLAUSE);
    params.push(literalParam);
  }
  return { clauses, params };
}
