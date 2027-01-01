import {
  HOME_ACTIVITY_DAYS,
  HomeSummaryInputSchema,
  TRACKER_QUIET_DAYS,
  type HomeSummary,
  type HomeSummaryInput,
  type HomeUpcoming,
  type TrackerEventDuePrecision,
} from "@nestor/contracts";
import {
  SCHEDULE_NOT_PASSED_SQL,
  readStageCounts,
  scheduleNotPassedParams,
} from "../jobs/list/job-stage-counts";
import { readNeedsYouWorkload } from "../needs-you/cards/workload";
import { createResumeStore } from "../resumes/resumes";
import { APPLY_TAKES_NOW } from "../status/shortlist-status";
import { createTrackerStore } from "../tracker/tracker";
import type { JobStore } from "../shared/store";
import { toIso } from "../shared/to-iso";
import { readNeedsYouSummary } from "./home-needs-you";
import {
  readActivityDays,
  readRecentStatuses,
  readShortlistedWork,
} from "./home-progress";
import { DAY_MS } from "../shared/day";
import { readApplicationStatusCounts } from "../status/application-status-reads";
import { SCHEDULE_NEEDS_A_DATE } from "../tracker/schedule";

/** Interviews and reminders this far ahead show on Home. */
const UPCOMING_MS = 7 * DAY_MS;
const UPCOMING_LIMIT = 6;

type Sql = JobStore["sql"];

const openDue = `FROM tracker_events e JOIN jobs j ON j.id = e.job_id
           JOIN tracker t ON t.job_id = e.job_id AND t.archived_at IS NULL
           WHERE e.kind IN ('interview', 'assessment', 'reminder') AND e.due_at IS NOT NULL
             AND e.done_at IS NULL AND e.due_at <= ?`;

// Every open interview, assessment and reminder, not just each
// application's next one: an overdue reminder must not hide an upcoming
// commitment on the same job. Entries still ahead (or still going on)
// come first in chronological order so Today/Tomorrow never appear after
// later days, and overdue reminders can't push upcoming commitments off.
function readUpcoming(sql: Sql, now: number): HomeUpcoming[] {
  return (
    sql(
      `SELECT e.job_id AS jobId, j.company, j.title, e.due_at AS at, e.title AS what,
             e.kind, e.due_at_precision AS dueAtPrecision, e.place
           ${openDue}
           ORDER BY (${SCHEDULE_NOT_PASSED_SQL}) DESC, e.due_at, e.id
           LIMIT ${UPCOMING_LIMIT}`,
    ).all(now + UPCOMING_MS, ...scheduleNotPassedParams(now)) as {
      jobId: number;
      company: string;
      title: string;
      at: number;
      what: string;
      kind: string | null;
      dueAtPrecision: TrackerEventDuePrecision | null;
      place: string | null;
    }[]
  ).map(
    (row): HomeUpcoming => ({
      jobId: row.jobId,
      company: row.company,
      title: row.title,
      kind:
        row.kind === "interview" || row.kind === "assessment"
          ? row.kind
          : "reminder",
      what: row.what,
      at: toIso(row.at),
      ...(row.dueAtPrecision ? { dueAtPrecision: row.dueAtPrecision } : {}),
      place: row.place,
    }),
  );
}

/**
 * Home's numbers. Each one is a count or a day bucket over an indexed column
 * (stage counts, tracker counts, `applied_at`, event kind and time, `next_at`),
 * so Home stays as fast at thousands of applications as at ten.
 */
export function createHomeStore(store: JobStore) {
  const { sql } = store;
  const tracker = createTrackerStore(store);
  const resumeStore = createResumeStore(store);

  return {
    summary(input: HomeSummaryInput, now = Date.now()): HomeSummary {
      const { utcOffsetMinutes } = HomeSummaryInputSchema.parse(input);
      const offset = utcOffsetMinutes * 60_000;
      const today = Math.floor((now + offset) / DAY_MS);
      const firstDay = today - HOME_ACTIVITY_DAYS + 1;
      const since = firstDay * DAY_MS - offset;

      const days = readActivityDays(sql, { today, firstDay, since, offset });
      const recent = readRecentStatuses(sql, now);

      const jobs = readStageCounts(sql);
      const { resumes, shortlisted } = readShortlistedWork(
        sql,
        resumeStore,
        jobs,
      );

      const count = (query: string, ...params: (number | string)[]) =>
        (sql(query).get(...params) as { n: number }).n;
      // Every application number on Home is one of these named counts: the
      // same lanes Applications lists and Needs you waits on.
      const applications = readApplicationStatusCounts(sql);
      const workload = readNeedsYouWorkload(store, applications.lanes);
      const { needsYou, signedOutBoards } = readNeedsYouSummary(sql, workload);

      const notPassed = scheduleNotPassedParams(now);
      const upcoming = readUpcoming(sql, now);

      const undatedScheduleCount = count(
        `SELECT COUNT(*) AS n FROM tracker t WHERE ${SCHEDULE_NEEDS_A_DATE}`,
      );

      // What a press on "Apply to all" in Shortlisted > Approved takes now.
      // Counted by the filter Home's step opens, so the step lists exactly
      // the jobs it counted: the ones Apply can take, without those at an
      // employer an open Needs you item holds back.
      const readyToApply = count(
        `SELECT COUNT(*) AS n FROM jobs j WHERE j.stage = 'resume' AND ${APPLY_TAKES_NOW}`,
      );

      return {
        jobs,
        tracker: tracker.counts(applications),
        applications,
        resumes,
        shortlisted,
        readyToApply,
        needsYou,
        ...(signedOutBoards.length > 0 ? { signedOutBoards } : {}),
        // Only interviews still ahead, or going on now: one that ended this
        // morning is waiting for an outcome, not "in the next 7 days".
        interviewsThisWeek: count(
          `SELECT COUNT(*) AS n FROM tracker_events e
           JOIN tracker t ON t.job_id = e.job_id AND t.archived_at IS NULL
           WHERE e.kind = 'interview' AND e.due_at IS NOT NULL AND e.done_at IS NULL
             AND ${SCHEDULE_NOT_PASSED_SQL} AND e.due_at <= ?`,
          ...notPassed,
          now + UPCOMING_MS,
        ),
        ...(undatedScheduleCount ? { undatedScheduleCount } : {}),
        recentChanges: tracker.replyChanges(3),
        followUpsDue: count(
          `SELECT COUNT(*) AS n FROM tracker
           WHERE next_at IS NOT NULL AND next_at <= ? AND archived_at IS NULL`,
          now,
        ),
        quietApplied: count(
          `SELECT COUNT(*) AS n FROM tracker
           WHERE status = 'applied' AND status_at <= ? AND next_at IS NULL
             AND archived_at IS NULL`,
          now - TRACKER_QUIET_DAYS * DAY_MS,
        ),
        upcomingTotal: count(
          `SELECT COUNT(*) AS n ${openDue}`,
          now + UPCOMING_MS,
        ),
        foundToday: count(
          `SELECT COUNT(*) AS n FROM jobs WHERE stage = 'found' AND found_at >= ?`,
          today * DAY_MS - offset,
        ),
        days,
        recent,
        upcoming,
      };
    },
  };
}

export type HomeStore = ReturnType<typeof createHomeStore>;
