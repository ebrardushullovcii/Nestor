import {
  LIVE_HISTORY_LIMITS,
  LIVE_INTERVIEWS,
  type LiveJobLink,
  type LiveHistoryQuery,
  type LiveReviewPage,
  type LiveInterview,
} from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";
import { toSession } from "./rows";

/** Keep the indexed browse path free of JS callbacks. Search uses JS casing
 * because SQLite's built-in lower() folds ASCII only. */
export function historyQuery(db: DatabaseSync, select: string) {
  db.function("live_search_text", { deterministic: true }, (title, interview) =>
    [title, interview && LIVE_INTERVIEWS[String(interview) as LiveInterview]]
      .join(" ")
      .toLowerCase(),
  );
  const statement = db.prepare(
    select +
      `
 WHERE ($job IS NULL OR (json_extract(s.job,'$.id')=$job
 AND json_extract(s.job,'$.company')=$company AND json_extract(s.job,'$.title')=$role))
 AND ($filter='' OR instr(live_search_text(s.title || ' ' || coalesce(json_extract(s.job,'$.company'),'') || ' ' || coalesce(json_extract(s.job,'$.title'),''),s.interview),$filter)>0)
 ORDER BY s.started_at DESC, s.id DESC LIMIT $limit OFFSET $offset`,
  );
  return (query?: LiveHistoryQuery) => {
    const { job, filter, offset } = query ?? {
      job: null,
      filter: "",
      offset: 0,
    };
    return statement
      .all({
        $job: job?.id ?? null,
        $company: job?.company ?? null,
        $role: job?.title ?? null,
        $filter: filter.trim().toLowerCase(),
        $limit: query ? LIVE_HISTORY_LIMITS.sessions + 1 : -1,
        $offset: offset,
      })
      .map(toSession);
  };
}

export function pageBounds(
  page: LiveReviewPage | undefined,
  kind: "lines" | "turns",
): [number, number] {
  if (!page) return [-1, 0];
  return [
    page.only && page.only !== kind ? 0 : LIVE_HISTORY_LIMITS[kind],
    page[kind],
  ];
}

/** Only the latest completed summaries for this exact job, never another call's body. */
export function previousSummaries(db: DatabaseSync) {
  const query = db.prepare(`SELECT s.started_at, s.interview, m.body
    FROM sessions s JOIN summaries m ON m.session_id = s.id
    WHERE s.ended_at IS NOT NULL AND json_extract(s.job,'$.id')=?
    AND json_extract(s.job,'$.company')=? AND json_extract(s.job,'$.title')=?
    AND m.error IS NULL AND length(trim(m.body))>0
    ORDER BY s.started_at DESC, s.id DESC LIMIT 3`);
  return (job: LiveJobLink) =>
    query
      .all(job.id, job.company, job.title)
      .reverse()
      .map((row) => ({
        date: String(row.started_at),
        interview: String(row.interview ?? "general"),
        summary: String(row.body),
      }));
}
