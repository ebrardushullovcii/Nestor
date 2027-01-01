import type { JobStage, JobStageCounts } from "@nestor/contracts";
import type { Statements } from "../../shared/statements";
import {
  APPLICATION_STATUS_VIEW,
  STATUS_IS_WITH_APPLY,
} from "../../status/status";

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
