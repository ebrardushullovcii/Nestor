import type { DatabaseSync } from "node:sqlite";
import { JOB_FIT_BANDS, type JobFilter } from "@nestor/contracts";
import type { Statements } from "../../shared/statements";
import { PREVIOUS_FIT_SCORE } from "../../fit/fit-history";
import {
  MAX_INDEXED_JOBS,
  SYNC_INDEX_LIMIT,
  RECENT_CACHE_LIMIT,
  MATCH_NONE,
  MATCH_ALL_FOUND,
  type MatchPayload,
  type RecentEntry,
  type ReviewState,
  caches,
  DROP_TEMP_TRIGGERS_DDL,
} from "./review-index-state";
import {
  resetIndex,
  readFoundCount,
  ensureTracking,
  syncState,
  indexNextSlice,
  scheduleWarmup,
} from "./review-index-lifecycle";
import { parseTerms, isSupersetQuery } from "./review-terms";
import {
  verifyReviewCandidates,
  selectReviewCandidates,
} from "./review-candidates";

// Literal substrings, even for C++, C#, .NET, quotes and SQL wildcards.
// Inspect decoded explanation strings, never JSON keys or fingerprints.
function explanationMatch(column: string) {
  return `EXISTS (SELECT 1 FROM json_tree(${column}) f
    WHERE f.type='text' AND (f.key IN ('summary','short','explanation')
      OR f.path IN ('$.reasons','$.gaps'))
      AND f.atom LIKE term.value ESCAPE '\\')`;
}

const matches = `SELECT j.id FROM jobs j JOIN job_details d ON d.job_id=j.id
  WHERE j.stage='found' AND NOT EXISTS (
    SELECT 1 FROM json_each(?) term WHERE NOT (
      j.title LIKE term.value ESCAPE '\\' OR j.company LIKE term.value ESCAPE '\\'
      OR j.location LIKE term.value ESCAPE '\\' OR d.description LIKE term.value ESCAPE '\\'
      OR ${explanationMatch("d.fit_json")}
      OR EXISTS (SELECT 1 FROM job_fit_history h WHERE h.job_id=j.id AND (
        ${explanationMatch("h.before_json")} OR ${explanationMatch("h.after_json")}))
    )
  )`;

function patterns(text: string) {
  return JSON.stringify(
    text
      .trim()
      .split(/\s+/u)
      .map((word) => `%${word.replace(/[\\%_]/gu, "\\$&")}%`),
  );
}
const matchIds = Symbol("savedJobMatches");

function findSmallestSuperset(
  state: ReviewState,
  curTermsLower: readonly string[],
): RecentEntry | null {
  let best: RecentEntry | null = null;
  for (let i = 0; i < state.recent.length; i++) {
    const entry = state.recent[i]!;
    if (entry.version !== state.indexVersion) continue;
    if (!isSupersetQuery(entry.termsLower, curTermsLower)) continue;
    if (!best || entry.ids.length < best.ids.length) {
      best = entry;
      if (best.ids.length === 0) break;
    }
  }
  return best;
}

function recordRecent(
  state: ReviewState,
  key: string,
  termsLower: string[],
  ids: number[],
): void {
  const existingIdx = state.recent.findIndex((entry) => entry.key === key);
  if (existingIdx !== -1) state.recent.splice(existingIdx, 1);
  state.recent.push({ key, termsLower, ids, version: state.indexVersion });
  if (state.recent.length > RECENT_CACHE_LIMIT) state.recent.shift();
}

export function registerReviewCache(sql: Statements, db: DatabaseSync): void {
  caches.set(sql, {
    db,
    sql,
    trackingReady: false,
    functionsReady: false,
    dataVersion: -1,
    schemaVersion: -1,
    indexVersion: 0,
    capacity: 0,
    count: 0,
    jobToSlot: new Map(),
    slotToJob: new Float64Array(0),
    charRow: new Uint32Array(0),
    biRow: new Uint32Array(0),
    triRow: new Uint32Array(0),
    builtThroughId: 0,
    buildDone: false,
    warmTimer: null,
    readDirtyStmt: null,
    clearDirtyStmt: null,
    activeRegexes: null,
    pendingIndices: [],
    last: undefined,
    recent: [],
  });
}

export function releaseReviewCache(sql: Statements): void {
  const state = caches.get(sql);
  if (!state) return;
  resetIndex(state, true);
  if (state.trackingReady && state.db.isOpen && !state.db.isTransaction) {
    try {
      state.db.exec(DROP_TEMP_TRIGGERS_DDL);
      state.db.exec("DELETE FROM temp._review_dirty");
    } catch {
      // Connection closing or temp table already gone.
    }
    state.readDirtyStmt = null;
    state.clearDirtyStmt = null;
    state.trackingReady = false;
  }
}

export function prepareReview<T extends JobFilter>(
  sql: Statements,
  filter: T,
): T {
  if (!filter.review || filter.stage !== "found") return filter;
  const state = caches.get(sql);
  // Never create triggers, drain dirty rows or publish matches from an
  // uncommitted transaction, including a nested savepoint.
  if (!state || !state.db.isOpen || state.db.isTransaction) return filter;

  if (!filter.text.trim()) {
    // Entering Review saved jobs: warm the compact signature index gently in
    // small non-blocking slices so the first typed search is already fast.
    if (
      !state.buildDone &&
      state.warmTimer === null &&
      state.count < MAX_INDEXED_JOBS &&
      readFoundCount(sql) > SYNC_INDEX_LIMIT
    ) {
      ensureTracking(state);
      scheduleWarmup(state);
    }
    return filter;
  }

  syncState(state);

  // Small workspaces finish indexing synchronously (<4ms) with zero timers.
  if (
    !state.buildDone &&
    state.builtThroughId === 0 &&
    readFoundCount(sql) <= SYNC_INDEX_LIMIT
  ) {
    indexNextSlice(state, SYNC_INDEX_LIMIT + 1);
  }

  const { terms, termsLower, key } = parseTerms(filter.text);
  if (terms.length === 0) return filter;

  if (state.last?.key === key && state.last.version === state.indexVersion) {
    return { ...filter, [matchIds]: state.last.payload };
  }
  const recentExact = state.recent.find(
    (entry) => entry.key === key && entry.version === state.indexVersion,
  );
  if (recentExact) {
    const payload: MatchPayload =
      recentExact.ids.length === 0
        ? MATCH_NONE
        : JSON.stringify(recentExact.ids);
    state.last = { key, version: state.indexVersion, payload };
    return { ...filter, [matchIds]: payload };
  }

  const superset = findSmallestSuperset(state, termsLower);
  if (superset && superset.ids.length === 0) {
    state.last = { key, version: state.indexVersion, payload: MATCH_NONE };
    recordRecent(state, key, termsLower, []);
    return { ...filter, [matchIds]: MATCH_NONE };
  }

  const { indexedCandidates, unindexedCandidates, bloomQuery } =
    selectReviewCandidates(terms, superset, state);

  const { matchedIds } = verifyReviewCandidates({
    indexedCandidates,
    bloomQuery,
    unindexedCandidates,
    superset,
    state,
    terms,
    sql,
  });

  if (
    !state.buildDone &&
    state.warmTimer === null &&
    state.count < MAX_INDEXED_JOBS
  ) {
    scheduleWarmup(state);
  }

  const { payload } = cacheReviewMatches({
    matchedIds,
    state,
    key,
    termsLower,
    sql,
  });
  state.last = { key, version: state.indexVersion, payload };
  return { ...filter, [matchIds]: payload };
}

export function reviewConditions(
  filter: JobFilter & { [matchIds]?: MatchPayload },
) {
  const clauses: string[] = [];
  const params: string[] = [];
  if (filter.stage !== "found") clauses.push("0");
  if (filter.review === "changes")
    clauses.push(
      "EXISTS (SELECT 1 FROM job_fit_history h WHERE h.job_id=j.id AND h.changed=1)",
    );
  if (filter.review === "new_good")
    clauses.push(
      `j.fit_score >= ${JOB_FIT_BANDS.good} AND ${PREVIOUS_FIT_SCORE} < ${JOB_FIT_BANDS.good}`,
    );
  // Only the latest saved model assessment belongs in this view. An older
  // unresolved question can still be found in history after it is settled.
  if (filter.review === "unconfirmed")
    clauses.push(
      `EXISTS (SELECT 1 FROM job_details d WHERE d.job_id=j.id
        AND json_extract(d.fit_json, '$.limit.kind')='eligibility_unconfirmed')`,
    );
  if (filter.text.trim()) {
    const ids = filter[matchIds];
    if (ids === MATCH_NONE) {
      clauses.push("0");
    } else if (ids !== MATCH_ALL_FOUND) {
      // A filter-wide move or preview can also use the predicate directly.
      clauses.push(
        `j.id IN (${ids ? "SELECT value FROM json_each(?)" : matches})`,
      );
      params.push(ids ?? patterns(filter.text));
    }
  }
  return { clauses, params };
}

function cacheReviewMatches(input: {
  matchedIds: number[];
  state: ReviewState;
  key: string;
  termsLower: string[];
  sql: Statements;
}): { payload: MatchPayload } {
  const { matchedIds, state, key, termsLower, sql } = input;
  let payload: MatchPayload;
  if (matchedIds.length === 0) {
    payload = MATCH_NONE;
    recordRecent(state, key, termsLower, []);
  } else if (
    state.buildDone &&
    matchedIds.length === state.count &&
    state.count === readFoundCount(sql)
  ) {
    payload = MATCH_ALL_FOUND;
  } else {
    payload = JSON.stringify(matchedIds);
    recordRecent(state, key, termsLower, matchedIds);
  }

  return { payload };
}
