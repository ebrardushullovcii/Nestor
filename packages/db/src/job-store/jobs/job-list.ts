import {
  JOB_TOTAL_CAP,
  normalizeEmployerKey,
  JobListingFactsSchema,
  type JobDetail,
  type JobFilter,
  type JobFit,
  type JobHideOwner,
  type JobListPage,
  type JobListQuery,
  type JobRow,
  type JobSort,
  type JobStage,
  type JobStageCounts,
  type PaletteJobMatch,
  type WorkMode,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";

import { fixedPlan, type Statements } from "../shared/statements";

import { PREVIOUS_FIT_SCORE } from "../fit/fit-history";

import { postingNumberLinks } from "../postings/posting-numbers";
import { prepareReview, reviewConditions } from "./saved-job-review";
import {
  REAPPROVED_AFTER_STOP,
  shortlistCondition,
} from "../status/shortlist-status";
import {
  APPLICATION_STATUS_VIEW,
  STATUS_IS_WITH_APPLY,
} from "../status/status";
import { toIso } from "../shared/to-iso";
import { rolePrefix, roleRangeEnd } from "../postings/employer-names";
import { FIT_ELIGIBLE } from "../fit/fit-rules";
import { readEmployerPacingUsageMap } from "../sends/employer-pacing-rules";

const WORK_MODE_BITS: Record<WorkMode, number> = {
  remote: 1,
  hybrid: 2,
  onsite: 4,
  flexible: 8,
};

export function toWorkModeMask(modes: readonly WorkMode[]): number {
  return modes.reduce((mask, mode) => mask | WORK_MODE_BITS[mode], 0);
}

function fromWorkModeMask(mask: number): WorkMode[] {
  return (Object.keys(WORK_MODE_BITS) as WorkMode[]).filter(
    (mode) => (mask & WORK_MODE_BITS[mode]) !== 0,
  );
}

const PURE_FTS_WORD = /^[\p{L}\p{N}][\p{L}\p{N}\p{M}]*$/u;
// Every ASCII punctuation character is a separator in SQLite FTS5 `unicode61`,
// so any ASCII alphanumeric run of length >= 2 right after one is guaranteed to
// start an FTS5 token in every string that contains the literal term.
const ASCII_SEP_TOKEN =
  /[\x21-\x2F\x3A-\x40\x5B-\x60\x7B-\x7E]([A-Za-z0-9]{2,})/g;

const LITERAL_JOB_TEXT_CLAUSE = `NOT EXISTS (
  SELECT 1 FROM json_each(?) term WHERE NOT (
    j.title LIKE term.value ESCAPE '\\'
    OR j.company LIKE term.value ESCAPE '\\'
    OR j.location LIKE term.value ESCAPE '\\'
  )
)`;

function asciiLower(text: string): string {
  return text.replace(/[A-Z]+/g, (part) => part.toLowerCase());
}

function escapeLikePattern(term: string): string {
  return `%${term.replace(/[\\%_]/gu, "\\$&")}%`;
}

interface ParsedJobTextQuery {
  ftsWords: string[];
  literalTerms: string[];
  ftsMatch: string | null;
}

function parseJobTextQuery(text: string): ParsedJobTextQuery {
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

function literalTermsParam(literalTerms: readonly string[]): string | null {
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

/**
 * A Shortlisted status filter puts the application status rule in the
 * statement, which makes it long: such a statement is written so SQLite
 * compiles it once (`fixedPlan`). Every other list keeps its own text.
 */
const ruleSql = (filter: Pick<JobFilter, "shortlistStatus">, text: string) =>
  filter.shortlistStatus ? fixedPlan(text) : text;

interface FilterSql {
  where: string;
  params: SQLInputValue[];
  /** True when the filter is only a stage, so its count is the stage count. */
  stageOnly: boolean;
}

/** Every stored mask holding any of `modes`, so the filter is index equality. */
function masksWithAny(modes: readonly WorkMode[]): number[] {
  const want = toWorkModeMask(modes);
  return Array.from({ length: 15 }, (_, i) => i + 1).filter(
    (mask) => (mask & want) !== 0,
  );
}

function sharedFilterSql(filter: JobFilter) {
  const clauses = ["j.stage = ?"];
  const params: SQLInputValue[] = [filter.stage];
  if (filter.shortlistStatus) {
    const status = shortlistCondition(filter.shortlistStatus);
    clauses.push(status.clause);
    params.push(...status.params);
  }
  if (filter.searchId) {
    clauses.push("j.found_by = ?");
    params.push(filter.searchId);
  }
  const posted = filter.posted;
  if (posted === "undated") {
    clauses.push("j.posted_at = 0");
  } else if (posted) {
    clauses.push("j.posted_at > 0");
    if ("since" in posted) {
      clauses.push("j.posted_at >= ?");
      params.push(Date.parse(posted.since));
    } else {
      clauses.push("j.posted_at < ?");
      params.push(Date.parse(posted.before));
    }
  }
  if (filter.sourceIds) {
    // Membership keeps the job unique for counts, cursors and bulk actions,
    // even when several selected sites list it. Removed sites keep their history.
    clauses.push(`j.id IN (SELECT job_id FROM job_sightings
      WHERE source_id IN (SELECT value FROM json_each(?)))`);
    params.push(JSON.stringify(filter.sourceIds));
  }
  if (filter.company?.trim()) {
    clauses.push("lower(trim(j.company)) = lower(trim(?))");
    params.push(filter.company);
  }
  if (filter.review) {
    const review = reviewConditions(filter);
    clauses.push(...review.clauses);
    params.push(...review.params);
    return { clauses, params };
  }
  const textFilter = jobTextFilterSql(filter.text);
  clauses.push(...textFilter.clauses);
  params.push(...textFilter.params);
  return { clauses, params };
}

/** The whole filter as one WHERE, for moves and Apply on every match. */
export function toFilterSql(filter: JobFilter): FilterSql {
  const { clauses, params } = sharedFilterSql(filter);
  if (filter.minFit !== null) {
    clauses.push("j.fit_score >= ?");
    params.push(filter.minFit);
  }
  if (filter.workModes.length > 0) {
    const masks = masksWithAny(filter.workModes);
    clauses.push(`j.work_modes IN (${masks.map(() => "?").join(", ")})`);
    params.push(...masks);
  }
  return {
    where: clauses.join(" AND "),
    params,
    stageOnly: clauses.length === 1,
  };
}

/**
 * The filter as disjoint index ranges, one WHERE each: one stored work-mode
 * mask, then assessed at or above the fit floor. A page
 * merges the ranges in sort order and a count adds them up, so neither reads
 * the jobs the filter leaves out, however many there are (schema.ts indexes
 * jobs_by_fit and jobs_by_mode_*).
 */
export function toFilterRanges(
  filter: JobFilter,
  additionalStages: readonly JobStage[] = [],
): FilterSql[] {
  if (additionalStages.length)
    return [filter.stage, ...additionalStages].flatMap((stage) =>
      toFilterRanges({ ...filter, stage }),
    );
  const shared = sharedFilterSql(filter);
  const modes: ([string, SQLInputValue] | null)[] =
    filter.workModes.length > 0
      ? masksWithAny(filter.workModes).map((mask) => ["j.work_modes = ?", mask])
      : [null];
  const fits: ([string, SQLInputValue] | null)[] =
    filter.minFit === null ? [null] : [["j.fit_score >= ?", filter.minFit]];
  return modes.flatMap((mode) =>
    fits.map((fit) => {
      const extra = [mode, fit].filter((part) => part !== null);
      return {
        where: [...shared.clauses, ...extra.map(([clause]) => clause)].join(
          " AND ",
        ),
        params: [...shared.params, ...extra.map(([, value]) => value)],
        stageOnly: shared.clauses.length === 1 && extra.length === 0,
      };
    }),
  );
}

/**
 * Tie-break equal fit scores by publication freshness when known, falling back
 * to `found_at` only for undated postings so a stale dated posting discovered
 * today never outranks a fresh posting with the same fit score.
 */
const FRESH_AT =
  "CASE WHEN j.posted_at > 0 THEN j.posted_at ELSE j.found_at END";

/** Every order ends in `id`, so a page position is exact. All descending. */
const SORT_COLUMNS: Record<JobSort, readonly string[]> = {
  best_fit: ["fit_score", "fresh_at", "found_at", "id"],
  newest: ["found_at", "id"],
  posted: ["posted_at", "found_at", "id"],
  recent: ["stage_at", "id"],
};

// Shortlisted labels scores superseded by a posting result "Earlier score".
// Keep those after current scores, in fit order across page boundaries.
const CURRENT_SCORE = `NOT EXISTS (
  SELECT 1 FROM resumes r WHERE r.job_id = j.id AND r.state = 'failed'
  AND CASE WHEN r.posting_result_json IS NULL THEN _legacy_resume_category(r.error)
    WHEN json_valid(r.posting_result_json) THEN json_extract(r.posting_result_json, '$.category')
  END IS NOT NULL
)`;

function pageColumns(
  query: JobListQuery,
  additionalStages: readonly JobStage[],
) {
  const columns = SORT_COLUMNS[query.sort];
  return query.stage === "shortlisted" &&
    query.sort === "best_fit" &&
    !additionalStages.length &&
    !query.review
    ? ["current_score", ...columns]
    : columns;
}

const ROW_COLUMNS = `j.id, j.stage, j.stage_at, j.stage_note, j.hide_owner, j.title, j.company, j.location,
  j.work_modes, j.salary_text, j.fit_score, j.fit_summary, j.fit_short, j.fit_stale, j.posted_at,
  j.found_at, j.found_by, j.source_label, j.source_count`;

type RowRecord = {
  current_score?: number;
  fresh_at?: number;
  id: number;
  stage: JobStage;
  stage_at: number;
  stage_note: string | null;
  hide_owner: JobHideOwner | null;
  title: string;
  company: string;
  location: string;
  work_modes: number;
  salary_text: string | null;
  fit_score: number;
  fit_summary: string | null;
  fit_short: string | null;
  fit_stale: number;
  previous_fit_score?: number | null;
  posted_at: number;
  found_at: number;
  found_by: string | null;
  source_label: string;
  source_count: number;
};

function toRow(record: RowRecord, hideDeferred = false): JobRow {
  return {
    id: record.id,
    stage: record.stage,
    stageChangedAt: toIso(record.stage_at),
    stageNote: record.stage_note,
    ...(record.hide_owner ? { hideOwner: record.hide_owner } : {}),
    title: record.title,
    company: record.company,
    location: record.location,
    workModes: fromWorkModeMask(record.work_modes),
    salaryText: record.salary_text,
    fitScore: record.fit_score >= 0 ? record.fit_score : null,
    fitSummary: record.fit_summary,
    fitShort: record.fit_short,
    ...(record.previous_fit_score != null
      ? { previousFitScore: record.previous_fit_score }
      : {}),
    // Ordinary lists retain the fit band until a deferred row is opened.
    // Saved review never queues a refresh, so show the same "Earlier score"
    // as the detail pane there. Locked and retired scores stay unchanged.
    fitStale:
      record.stage === "shortlisted" ||
      record.stage === "resume" ||
      record.stage === "applied"
        ? false
        : hideDeferred
          ? record.fit_stale !== 0 &&
            record.fit_stale !== 3 &&
            record.fit_stale !== 4
          : record.fit_stale !== 0 && record.fit_stale !== 3,
    postedAt: record.posted_at > 0 ? toIso(record.posted_at) : null,
    foundAt: toIso(record.found_at),
    searchId: record.found_by,
    sourceLabel: record.source_label,
    sourceCount: record.source_count,
  };
}

function readCursor(
  cursor: string | null,
  length: number,
): (string | number)[] | null {
  if (!cursor) return null;
  try {
    const values: unknown = JSON.parse(cursor);
    if (
      Array.isArray(values) &&
      values.length === length &&
      values.every((v) => typeof v === "string" || typeof v === "number")
    ) {
      return values;
    }
  } catch {
    // A cursor from an older build starts the list over.
  }
  return null;
}

/** An interview is likely still going on for an hour after it starts. */
const SCHEDULE_INTERVIEW_RUNNING_MS = 60 * 60_000;

/**
 * An open dated entry (alias `e`) that has not passed yet, as Schedule's
 * agenda reads it: a deadline or reminder until its time (a date-only one is
 * kept at the end of its local day, so it stays current all day), and a timed
 * interview until an hour after it started. Binds `now`, then
 * `now - SCHEDULE_INTERVIEW_RUNNING_MS`.
 */
export const SCHEDULE_NOT_PASSED_SQL = `(e.due_at >= ? OR (e.kind = 'interview' AND e.due_at_precision IS NULL AND e.due_at > ?))`;

export function scheduleNotPassedParams(now: number): [number, number] {
  return [now, now - SCHEDULE_INTERVIEW_RUNNING_MS];
}

/**
 * Open interviews, assessments and reminders on active applications that are
 * still ahead (or, for an interview, still going on): the Schedule's upcoming
 * day rows, never an entry that already passed. Read as `scheduleThisWeek` /
 * `thisWeekCount`, names kept from before it covered every day ahead.
 */
export function countScheduleUpcoming(
  sql: Statements,
  now = Date.now(),
): number {
  return (
    sql(
      `SELECT COUNT(*) AS n
       FROM tracker_events e
       JOIN tracker t ON t.job_id = e.job_id AND t.archived_at IS NULL
       WHERE e.kind IN ('interview', 'assessment', 'reminder')
         AND e.due_at IS NOT NULL
         AND e.done_at IS NULL
         AND ${SCHEDULE_NOT_PASSED_SQL}`,
    ).get(...scheduleNotPassedParams(now)) as { n: number }
  ).n;
}

export function readStageCounts(sql: Statements): JobStageCounts {
  const counts: JobStageCounts = {
    found: 0,
    hidden: 0,
    shortlisted: 0,
    resume: 0,
    applied: 0,
  };
  for (const row of sql("SELECT stage, n FROM job_stage_counts").all() as {
    stage: JobStage;
    n: number;
  }[]) {
    counts[row.stage] = row.n;
  }
  if (counts.shortlisted > 0) {
    // Joined, not asked per job: a shortlisted job with no application
    // costs one failed lookup, and the rule is read only for the rest.
    const { n: handledByApply } = sql(
      `SELECT COUNT(*) AS n FROM jobs j
       JOIN ${APPLICATION_STATUS_VIEW} s ON s.job_id = j.id
       WHERE j.stage = 'shortlisted' AND ${STATUS_IS_WITH_APPLY}`,
    ).get() as { n: number };
    const toReview = Math.max(0, counts.shortlisted - handledByApply);
    if (toReview !== counts.shortlisted) {
      counts.shortlistedToReview = toReview;
    }
  }
  const scheduleThisWeek = countScheduleUpcoming(sql);
  if (scheduleThisWeek > 0) {
    counts.scheduleThisWeek = scheduleThisWeek;
  }
  return counts;
}

interface Sql {
  sql: string;
  params: SQLInputValue[];
}

/**
 * One page past the cursor: each filter range in index order, merged. A fit
 * floor's ranges come in fit order only, so in another order up to the
 * cap's worth of `matches` are read by their ranges and sorted; past the
 * cap, reading that order's index and skipping jobs below the floor ends
 * sooner.
 */
export function jobPageSql(
  query: JobListQuery,
  matches: number,
  additionalStages: readonly JobStage[] = [],
): Sql {
  const columns = pageColumns(query, additionalStages);
  const fresh = columns.includes("fresh_at") ? `, ${FRESH_AT} AS fresh_at` : "";
  const score = columns.includes("current_score")
    ? `, ${CURRENT_SCORE} AS current_score`
    : "";
  const cursorColumns = columns.map((c) =>
    c === "current_score"
      ? `(${CURRENT_SCORE})`
      : c === "fresh_at"
        ? `(${FRESH_AT})`
        : `j.${c}`,
  );
  const after = readCursor(query.cursor, columns.length);
  const floorApart = query.minFit !== null && query.sort !== "best_fit";
  const sortMatches = floorApart && matches <= JOB_TOTAL_CAP;
  const history = query.review
    ? `, ${PREVIOUS_FIT_SCORE} AS previous_fit_score`
    : "";
  const excludeFirst = query.firstJobId ? " AND j.id <> ?" : "";
  const arms = toFilterRanges(query, additionalStages).map((range) => ({
    sql: `SELECT ${ROW_COLUMNS}${history}${fresh}${score} FROM jobs j WHERE ${range.where}${excludeFirst}${
      after
        ? ` AND (${cursorColumns.join(", ")}) < (${columns.map(() => "?").join(", ")})`
        : ""
    }`,
    params: [
      ...range.params,
      ...(query.firstJobId ? [query.firstJobId] : []),
      ...(after ?? []),
    ],
  }));
  const union = arms.map((arm) => arm.sql).join(" UNION ALL ");
  const order = `ORDER BY ${columns.map((c) => `${c} DESC`).join(", ")} LIMIT ?`;
  return {
    sql: ruleSql(
      query,
      sortMatches
        ? `WITH matches AS MATERIALIZED (${union}) SELECT * FROM matches ${order}`
        : `${union} ${order}`,
    ),
    params: [...arms.flatMap((arm) => arm.params), query.limit + 1],
  };
}

/**
 * How many jobs match, up to one past the cap (`exact` counts them all):
 * each range counted apart.
 */
export function jobCountSql(
  filter: JobFilter,
  exact = false,
  additionalStages: readonly JobStage[] = [],
): Sql {
  const ranges = toFilterRanges(filter, additionalStages);
  return {
    sql: ruleSql(
      filter,
      `SELECT count(*) AS n FROM (${ranges
        .map((range) => `SELECT 1 FROM jobs j WHERE ${range.where}`)
        .join(" UNION ALL ")}${exact ? "" : ` LIMIT ${JOB_TOTAL_CAP + 1}`})`,
    ),
    params: ranges.flatMap((range) => range.params),
  };
}

/**
 * Scored jobs under the fit floor that the rest of the filter keeps, up to
 * one past the cap, from the same index ranges; null without a floor.
 */
export function belowFloorSql(
  filter: JobFilter,
  additionalStages: readonly JobStage[] = [],
): Sql | null {
  if (filter.minFit === null) return null;
  const ranges = toFilterRanges({ ...filter, minFit: null }, additionalStages);
  return {
    sql: ruleSql(
      filter,
      `SELECT count(*) AS n FROM (${ranges
        .map(
          (range) =>
            `SELECT 1 FROM jobs j WHERE ${range.where} AND j.fit_score >= 0 AND j.fit_score < ?`,
        )
        .join(" UNION ALL ")} LIMIT ${JOB_TOTAL_CAP + 1})`,
    ),
    params: ranges.flatMap((range) => [...range.params, filter.minFit]),
  };
}

/** Every job the filter matches, counted exactly however many there are. */
export function countJobs(
  sql: Statements,
  filter: JobFilter,
  additionalStages: readonly JobStage[] = [],
): number {
  if (toFilterSql(filter).stageOnly) {
    const counts = readStageCounts(sql);
    return [filter.stage, ...additionalStages].reduce(
      (sum, stage) => sum + counts[stage],
      0,
    );
  }
  const count = jobCountSql(prepareReview(sql, filter), true, additionalStages);
  return (sql(count.sql).get(...count.params) as { n: number }).n;
}

export function listJobs(
  sql: Statements,
  input: JobListQuery,
  additionalStages: readonly JobStage[] = [],
): JobListPage {
  const query = prepareReview(sql, input);
  const columns = pageColumns(query, additionalStages);
  const counts = readStageCounts(sql);
  const { stageOnly } = toFilterSql(query);
  const countSql = jobCountSql(query, Boolean(query.review), additionalStages);
  const total = stageOnly
    ? [query.stage, ...additionalStages].reduce(
        (sum, stage) => sum + counts[stage],
        0,
      )
    : (sql(countSql.sql).get(...countSql.params) as { n: number }).n;
  const pageSql = jobPageSql(query, total, additionalStages);
  const records = sql(pageSql.sql).all(...pageSql.params) as RowRecord[];
  // A point lookup keeps the ordinary cursor and indexes for every other
  // row. Apply the same filter so linking cannot widen a selection.
  if (query.firstJobId && !query.cursor) {
    const filters = [query.stage, ...additionalStages].map((stage) =>
      toFilterSql(stage === query.stage ? query : { ...query, stage }),
    );
    const history = query.review
      ? `, ${PREVIOUS_FIT_SCORE} AS previous_fit_score`
      : "";
    const fresh = columns.includes("fresh_at")
      ? `, ${FRESH_AT} AS fresh_at`
      : "";
    const score = columns.includes("current_score")
      ? `, ${CURRENT_SCORE} AS current_score`
      : "";
    const linked = sql(
      ruleSql(
        query,
        `SELECT ${ROW_COLUMNS}${history}${fresh}${score} FROM jobs j WHERE j.id = ? AND (${filters
          .map(({ where }) => `(${where})`)
          .join(" OR ")})`,
      ),
    ).get(query.firstJobId, ...filters.flatMap(({ params }) => params)) as
      | RowRecord
      | undefined;
    if (linked) records.unshift(linked);
  }
  const below = belowFloorSql(query, additionalStages);
  const belowFloor = below
    ? (sql(below.sql).get(...below.params) as { n: number }).n
    : null;
  const hasMore = records.length > query.limit;
  const page = hasMore ? records.slice(0, query.limit) : records;
  const last = page.at(-1);
  const rows = page.map((record) => toRow(record, !query.review));
  if (rows.length && ["found", "shortlisted", "resume"].includes(query.stage)) {
    const settings = sql(
      "SELECT ai_behavior_applying_max_applications_per_employer_per_week AS slots FROM profile_settings WHERE id = 1",
    ).get() as { slots: number | null } | undefined;
    const limit = settings?.slots;
    if (limit) {
      const usage = readEmployerPacingUsageMap(sql);
      for (const row of rows) {
        const employer = normalizeEmployerKey(row.company);
        if (employer)
          row.employerPacing = { used: usage.get(employer) ?? 0, limit };
      }
    }
  }
  if (query.stage === "found" && rows.length) {
    // Read just this page's model flags. Keep descriptions and full fit
    // evidence out of the list payload and out of the sort.
    const unclear = sql(
      `SELECT job_id FROM job_details WHERE job_id IN (SELECT value FROM json_each(?))
       AND json_extract(fit_json, '$.limit.kind') = 'eligibility_unconfirmed'`,
    ).all(JSON.stringify(rows.map((row) => row.id))) as { job_id: number }[];
    const ids = new Set(unclear.map((item) => item.job_id));
    for (const row of rows)
      if (ids.has(row.id)) row.eligibilityUnconfirmed = true;
  }
  if (query.sourceIds && rows.length) {
    // Load attribution for the returned page only, never the whole result set.
    const labels = sql(
      `SELECT DISTINCT job_id, source_label FROM job_sightings
       WHERE job_id IN (SELECT value FROM json_each(?))
         AND source_id IN (SELECT value FROM json_each(?))
       ORDER BY job_id, source_label`,
    ).all(
      JSON.stringify(rows.map((row) => row.id)),
      JSON.stringify(query.sourceIds),
    ) as {
      job_id: number;
      source_label: string;
    }[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const { job_id, source_label } of labels)
      (byId.get(job_id)!.matchingSourceLabels ??= []).push(source_label);
  }
  return {
    rows,
    nextCursor:
      hasMore && last
        ? // A one-row page containing just the link has consumed none of
          // the ordinary order. An empty position starts at its beginning.
          JSON.stringify(
            last.id === query.firstJobId
              ? []
              : columns.map((c) => last[c as keyof RowRecord]),
          )
        : null,
    total: stageOnly || query.review ? total : Math.min(total, JOB_TOTAL_CAP),
    totalCapped: !stageOnly && !query.review && total > JOB_TOTAL_CAP,
    belowFloor:
      belowFloor === null ? null : Math.min(belowFloor, JOB_TOTAL_CAP),
    belowFloorCapped: belowFloor !== null && belowFloor > JOB_TOTAL_CAP,
    counts,
  };
}

type DetailRecord = RowRecord & {
  url: string;
  apply_url: string | null;
  seen_at: number;
  description: string;
  summary: string | null;
  seniority: string | null;
  employment_type: string | null;
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  facts_json: string;
  fit_json: string | null;
};

export function getJob(
  sql: Statements,
  id: number,
  forFit = false,
): JobDetail | null {
  const record = sql(
    `SELECT ${ROW_COLUMNS}, j.url, j.apply_url, j.seen_at, d.description, d.summary,
       d.seniority, d.employment_type, d.salary_min, d.salary_max,
       d.salary_currency, d.facts_json, d.fit_json
     FROM jobs j JOIN job_details d ON d.job_id = j.id WHERE j.id = ?
     ${forFit ? `AND ${FIT_ELIGIBLE}` : ""}`,
  ).get(id) as DetailRecord | undefined;
  if (!record) return null;
  const sightings = sql(
    `SELECT source_id, source_label, url, apply_url, seen_at FROM job_sightings
     WHERE job_id = ? ORDER BY seen_at`,
  ).all(id) as {
    source_id: string;
    source_label: string;
    url: string;
    apply_url: string | null;
    seen_at: number;
  }[];
  const hasSalary =
    record.salary_min !== null ||
    record.salary_max !== null ||
    record.salary_currency !== null;
  const facts = JobListingFactsSchema.parse(JSON.parse(record.facts_json));
  // A shared role or form makes a posting related, not necessarily the same
  // requisition. recordApplyTarget indexes *both* owners on collision with
  // apply:<length>:<url>|<id>. Range-scan that exact prefix for each of the
  // current job's shared keys. Don't load full execution histories to open a row.
  const prefix = forFit ? null : rolePrefix(record.company, record.title);
  const relatedByKey = !forFit
    ? (sql(
        `WITH bounds(lo, hi, self) AS (VALUES (?, ?, ?))
         SELECT id, title, company, location, url, stage,
                CASE WHEN fit_score >= 0 THEN fit_score END AS fitScore
         FROM jobs WHERE id IN (
           SELECT job_id FROM bounds CROSS JOIN job_keys
           WHERE key >= lo AND key < hi AND job_id <> self
           UNION ALL
           SELECT peer.job_id FROM bounds
           CROSS JOIN job_keys own CROSS JOIN job_keys peer
           WHERE own.job_id = self AND own.key >= 'apply:' AND own.key < 'apply;'
             AND peer.key >= substr(own.key, 1, length(own.key) - length(self))
             AND peer.key < substr(own.key, 1, length(own.key) - length(self) - 1) || '}'
             AND peer.job_id <> self
         ) ORDER BY id`,
      ).all(prefix, prefix ? roleRangeEnd(prefix) : null, id) as NonNullable<
        JobDetail["relatedPostings"]
      >)
    : [];
  // Listings of this board posting under other addresses, whatever their
  // titles say now.
  const postingNumbers = new Map<number, string>();
  if (!forFit)
    for (const sighting of sightings)
      for (const link of postingNumberLinks(
        sql,
        {
          url: sighting.url,
          company: record.company,
          sourceId: sighting.source_id,
        },
        id,
      ))
        if (!postingNumbers.has(link.jobId))
          postingNumbers.set(link.jobId, link.postingNumber);
  const listed = new Set(relatedByKey.map((posting) => posting.id));
  const samePosting = [...postingNumbers.keys()].filter(
    (other) => !listed.has(other),
  );
  const related = samePosting.length
    ? [
        ...relatedByKey,
        ...(sql(
          `SELECT id, title, company, location, url, stage,
                CASE WHEN fit_score >= 0 THEN fit_score END AS fitScore
           FROM jobs WHERE id IN (SELECT value FROM json_each(?))`,
        ).all(JSON.stringify(samePosting)) as NonNullable<
          JobDetail["relatedPostings"]
        >),
      ].sort((left, right) => left.id - right.id)
    : relatedByKey;
  const relatedPostings =
    prefix || related.length
      ? related.map((posting) => {
          const number = postingNumbers.get(posting.id);
          return number ? { ...posting, sharedPostingNumber: number } : posting;
        })
      : undefined;
  return {
    ...toRow(record, forFit),
    ...(relatedPostings?.length ? { relatedPostings } : {}),
    url: record.url,
    applyUrl: record.apply_url,
    seenAt: toIso(record.seen_at),
    description: record.description,
    summary: record.summary,
    seniority: record.seniority,
    employmentType: record.employment_type,
    salary: hasSalary
      ? {
          min: record.salary_min,
          max: record.salary_max,
          currency: record.salary_currency,
        }
      : null,
    facts,
    fit: record.fit_json ? (JSON.parse(record.fit_json) as JobFit) : null,
    ...(record.fit_stale === 5 ? { fitForceRescore: true } : {}),
    sightings: sightings.map((s) => ({
      sourceId: s.source_id,
      sourceLabel: s.source_label,
      url: s.url,
      applyUrl: s.apply_url,
      seenAt: toIso(s.seen_at),
    })),
  };
}

const PALETTE_STAGES: readonly JobStage[] = [
  "found",
  "shortlisted",
  "resume",
  "applied",
  "hidden",
];
const PALETTE_FTS_PROBE_LIMIT = 256;
const ASCII_ALNUM_WORD = /^[A-Za-z0-9]+$/u;

type PaletteCandidateRow = {
  id: number;
  stage: JobStage;
  title: string;
  company: string;
  location: string;
  app_state?: PaletteJobMatch["applicationReason"];
};

function isAsciiString(value: string): boolean {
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

function matchesAsciiPaletteRow(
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

function searchPaletteStagesViaFts(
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

function searchPaletteStagesByLiteral(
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
      if (
        !needsFallback &&
        (matched.length >= limit || batch.length < batchSize)
      ) {
        byStage.set(stage, matched);
      } else {
        fallbackStages.push(stage);
      }
    }
  } else {
    fallbackStages.push(...PALETTE_STAGES);
  }

  if (fallbackStages.length > 0) {
    const fallback = searchPaletteStagesViaFts(
      sql,
      parsed.ftsMatch,
      literalParam,
      fallbackStages,
      limit,
    );
    for (const [stage, rows] of fallback) {
      byStage.set(stage, rows);
    }
  }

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
