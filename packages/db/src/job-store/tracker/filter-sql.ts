import {
  TRACKER_FILTER_OF_LANE,
  type ApplicationLane,
  type TrackerFilter,
  type TrackerFilterStatus,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import { jobTextFilterSql } from "../jobs/list/job-text-query";
import { APPLICATION_REASON_SQL, laneOfReasonSql } from "../status/status";
import { DAY_MS } from "../shared/dates";

/** A tracker status (alias `t`) that is not yet a sent stage. */
export const UNSENT = "('applying', 'not_sent')";

/** The lane of a tracker row `t`, its job `j` and its application `a`. */
export const LANE_SQL = laneOfReasonSql(APPLICATION_REASON_SQL);

const LANE_OF_FILTER = new Map(
  (
    Object.entries(TRACKER_FILTER_OF_LANE) as [
      ApplicationLane,
      TrackerFilterStatus,
    ][]
  ).map(([lane, filter]) => [filter, lane]),
);

export const LANE_OF_FILTER_ENTRIES = Object.entries(
  TRACKER_FILTER_OF_LANE,
) as [Exclude<ApplicationLane, "sent">, TrackerFilterStatus][];

/**
 * The status filter a tracker row `t` is listed under: its stored hiring
 * stage once sent, its lane's filter until then. A confirmed send whose
 * tracker row never moved on is Applied like the rest.
 */
export const FILTER_OF_ROW = `CASE WHEN t.status IN ('applying', 'not_sent') THEN CASE ${LANE_SQL}
    WHEN 'sent' THEN 'applied' ${LANE_OF_FILTER_ENTRIES.map(
      ([lane, filter]) => `WHEN '${lane}' THEN '${filter}'`,
    ).join(" ")} END
  ELSE t.status END`;

export function toFilterSql(filter: TrackerFilter, now: number) {
  const clauses: string[] = [
    filter.archived ? "t.archived_at IS NOT NULL" : "t.archived_at IS NULL",
  ];
  const params: SQLInputValue[] = [];
  if (filter.statuses.length > 0) {
    // A sent application is listed by its stored stage, an unsent one by its lane.
    const lanes = filter.statuses.flatMap(
      (status) => LANE_OF_FILTER.get(status) ?? [],
    );
    const stages = filter.statuses.filter(
      (status) => !LANE_OF_FILTER.has(status),
    );
    const any: string[] = [];
    if (stages.length) {
      any.push(`t.status IN (${stages.map(() => "?").join(", ")})`);
      params.push(...stages);
    }
    // A confirmed send whose tracker row never moved on is Applied like the rest.
    if (stages.includes("applied"))
      any.push(`(t.status IN ${UNSENT} AND ${LANE_SQL} = 'sent')`);
    if (lanes.length) {
      any.push(
        `(t.status IN ${UNSENT} AND ${LANE_SQL} IN (${lanes.map(() => "?").join(", ")}))`,
      );
      params.push(...lanes);
    }
    clauses.push(`(${any.join(" OR ")})`);
  }
  if (filter.tag) {
    clauses.push("t.job_id IN (SELECT job_id FROM tracker_tags WHERE tag = ?)");
    params.push(filter.tag);
  }
  if (filter.company?.trim()) {
    clauses.push("lower(trim(j.company)) = lower(trim(?))");
    params.push(filter.company);
  }
  const textFilter = jobTextFilterSql(filter.text);
  clauses.push(...textFilter.clauses);
  params.push(...textFilter.params);
  if (filter.activity === "unconfirmed")
    clauses.push(`(t.status IN ${UNSENT} AND ${LANE_SQL} = 'unconfirmed')`);
  if (filter.activity === "recent_replies") {
    // Keep replies visible after a later stage change. Use the same event
    // kinds as Home's reply chart, including mailbox interview invitations.
    clauses.push(`t.job_id IN (
      SELECT job_id FROM tracker_events
      WHERE (kind = 'reply' OR (kind = 'interview' AND source = 'mailbox'))
        AND at >= ? AND at <= ?
    )`);
    params.push(now - 7 * DAY_MS, now);
  }
  if (filter.due) {
    clauses.push("t.next_at IS NOT NULL AND t.next_at <= ?");
    params.push(now);
  }
  if (filter.quietForDays !== null) {
    // An open interview or reminder means the person already planned the
    // next step; it shows under Follow-ups due once it comes due instead.
    clauses.push(
      "t.status = 'applied' AND t.status_at <= ? AND t.next_at IS NULL",
    );
    params.push(now - filter.quietForDays * DAY_MS);
  }
  return {
    where: clauses.length > 0 ? clauses.join(" AND ") : "1",
    params,
  };
}
