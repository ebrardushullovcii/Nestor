import {
  ScheduleQuerySchema,
  type ScheduleEventItem,
  type ScheduleQueryInput,
  type ScheduleResponse,
  type ScheduleUndatedItem,
  type TrackerEvent,
  type TrackerStatus,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import { countScheduleUpcoming } from "../jobs/list/job-stage-counts";
import type { JobStore } from "../shared/store";
import { toIso } from "../shared/to-iso";
import {
  TRACKER_EVENT_COLUMNS,
  toStoredTrackerEvent as toEvent,
  type StoredEventRow as EventRecord,
} from "./replies/stored-events";
import { DAY_MS } from "../shared/day";

/**
 * An active application (alias `t`) at the interview, assessment or offer
 * stage with no open dated interview, assessment or reminder: Schedule's
 * "Needs a date" rows, which Home counts too.
 */
export const SCHEDULE_NEEDS_A_DATE = `t.archived_at IS NULL
  AND t.status IN ('interview', 'assessment', 'offer')
  AND NOT EXISTS (
    SELECT 1 FROM tracker_events e
    WHERE e.job_id = t.job_id
      AND e.kind IN ('interview', 'assessment', 'reminder')
      AND e.due_at IS NOT NULL
      AND e.done_at IS NULL
  )
  AND NOT EXISTS (
    SELECT 1 FROM tracker_events e
    WHERE e.job_id = t.job_id
      AND e.kind = t.status
      AND (e.done_at IS NOT NULL OR e.event_status IN ('submitted', 'completed', 'passed', 'failed', 'cancelled'))
      AND COALESCE(e.done_at, e.at) >= t.status_at
      AND NOT EXISTS (
        SELECT 1 FROM tracker_events newer
        WHERE newer.job_id = t.job_id
          AND newer.kind = t.status
          AND newer.done_at IS NULL
          AND (newer.event_status IS NULL OR newer.event_status IN ('open', 'in_progress'))
          AND newer.id > e.id
      )
  )`;

export const parseTime = (value: string | null | undefined) =>
  value ? Date.parse(value) : null;

/** What is due and what happened, by date. */
export function createTrackerSchedule(store: JobStore) {
  const { sql } = store;

  return {
    agenda(days: number, limit: number, now = Date.now()) {
      return (
        sql(`SELECT ${TRACKER_EVENT_COLUMNS}, j.title AS job_title, j.company FROM tracker_events e
        JOIN jobs j ON j.id = e.job_id
        JOIN tracker t ON t.job_id = e.job_id AND t.archived_at IS NULL
        WHERE e.due_at IS NOT NULL AND e.done_at IS NULL AND e.kind IN ('interview', 'assessment', 'reminder')
          AND e.due_at <= ? ORDER BY e.due_at, e.id LIMIT ?`).all(
          now + days * DAY_MS,
          limit,
        ) as (EventRecord & {
          job_title: string;
          company: string;
        })[]
      ).map((row) => ({
        jobId: row.job_id,
        job: `${row.job_title} at ${row.company}`,
        event: toEvent(row),
      }));
    },

    schedule(
      input: ScheduleQueryInput = {},
      now = Date.now(),
    ): ScheduleResponse {
      const query = ScheduleQuerySchema.parse(input);
      const clauses: string[] = [
        "t.archived_at IS NULL",
        "e.due_at IS NOT NULL",
      ];
      const params: SQLInputValue[] = [];
      if (query.kind) {
        clauses.push("e.kind = ?");
        params.push(query.kind);
      } else {
        clauses.push("e.kind IN ('interview', 'assessment', 'reminder')");
      }
      if (query.scope === "upcoming") {
        clauses.push("e.done_at IS NULL");
      } else if (query.scope === "past") {
        clauses.push("e.done_at IS NOT NULL");
      }
      if (query.from) {
        const fromMs = parseTime(query.from);
        if (fromMs !== null) {
          clauses.push("e.due_at >= ?");
          params.push(fromMs);
        }
      }
      if (query.to) {
        const toMs = parseTime(query.to);
        if (toMs !== null) {
          clauses.push("e.due_at <= ?");
          params.push(toMs);
        }
      }
      const orderBy =
        query.scope === "past"
          ? "e.due_at DESC, e.id DESC"
          : "e.due_at ASC, e.id ASC";
      const eventRows = sql(
        `SELECT ${TRACKER_EVENT_COLUMNS}, j.company, j.title AS job_title, t.status AS tracker_status
         FROM tracker_events e
         JOIN jobs j ON j.id = e.job_id
         JOIN tracker t ON t.job_id = e.job_id
         WHERE ${clauses.join(" AND ")}
         ORDER BY ${orderBy}
         LIMIT ?`,
      ).all(...params, query.limit) as (EventRecord & {
        company: string;
        job_title: string;
        tracker_status: TrackerStatus;
      })[];
      const events: ScheduleEventItem[] = eventRows.map((row) => ({
        jobId: row.job_id,
        company: row.company,
        title: row.job_title,
        status: row.tracker_status,
        event: toEvent(row),
      }));
      const undatedRows = sql(
        `SELECT t.job_id, j.company, j.title, t.status, t.status_at
         FROM tracker t
         JOIN jobs j ON j.id = t.job_id
         WHERE ${SCHEDULE_NEEDS_A_DATE}
         ORDER BY t.status_at DESC, t.job_id DESC`,
      ).all() as {
        job_id: number;
        company: string;
        title: string;
        status: ScheduleUndatedItem["status"];
        status_at: number;
      }[];
      const undated: ScheduleUndatedItem[] = undatedRows.map((row) => ({
        jobId: row.job_id,
        company: row.company,
        title: row.title,
        status: row.status,
        statusAt: toIso(row.status_at),
      }));
      return {
        events,
        undated,
        thisWeekCount: countScheduleUpcoming(sql, now),
      };
    },

    events(jobId: number): TrackerEvent[] {
      return (
        sql(
          `SELECT ${TRACKER_EVENT_COLUMNS} FROM tracker_events e
           WHERE e.job_id = ? ORDER BY e.at DESC, e.id DESC LIMIT 500`,
        ).all(jobId) as EventRecord[]
      ).map(toEvent);
    },
  };
}
