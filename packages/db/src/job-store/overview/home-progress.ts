import {
  HOME_RECENT_DAYS,
  JobFilterSchema,
  trackerStatusValues,
  type HomeActivityDay,
  type HomeShortlistedSummary,
  type JobStageCounts,
  type ResumePostingExclusionKind,
  type TrackerStatus,
} from "@nestor/contracts";
import type { createResumeStore } from "../resumes/resumes";
import {
  SHORTLIST_STATUS,
  shortlistStatusJoins,
} from "../status/shortlist-status";
import type { JobStore } from "../shared/store";
import { DAY_MS } from "../shared/dates";

type Sql = JobStore["sql"];
// Times can come back as REAL, so each day is cast to a whole number.
function perDay(sql: Sql, query: string, since: number, offset: number) {
  const counts = new Map<number, number>();
  for (const row of sql(query).all(offset, since) as {
    d: number;
    n: number;
  }[])
    counts.set(row.d, row.n);
  return counts;
}

/** Sent applications and replies for each day Home's chart shows. */
export function readActivityDays(
  sql: Sql,
  {
    today,
    firstDay,
    since,
    offset,
  }: { today: number; firstDay: number; since: number; offset: number },
): HomeActivityDay[] {
  const sent = perDay(
    sql,
    `SELECT CAST((applied_at + ?) / ${DAY_MS} AS INTEGER) AS d, COUNT(*) AS n
         FROM tracker WHERE applied_at >= ? GROUP BY d`,
    since,
    offset,
  );
  const replies = perDay(
    sql,
    `SELECT CAST((at + ?) / ${DAY_MS} AS INTEGER) AS d, COUNT(*) AS n
         FROM tracker_events
         WHERE (kind = 'reply' OR (kind = 'interview' AND source = 'mailbox'))
           AND at >= ?
         GROUP BY d`,
    since,
    offset,
  );
  const days: HomeActivityDay[] = [];
  for (let day = firstDay; day <= today; day += 1)
    days.push({
      day: new Date(day * DAY_MS).toISOString().slice(0, 10),
      sent: sent.get(day) ?? 0,
      replies: replies.get(day) ?? 0,
    });
  return days;
}

export function readRecentStatuses(
  sql: Sql,
  now: number,
): Record<TrackerStatus, number> {
  const recent = Object.fromEntries(
    trackerStatusValues.map((status) => [status, 0]),
  ) as Record<TrackerStatus, number>;
  for (const row of sql(
    `SELECT status, COUNT(*) AS n FROM tracker
         WHERE applied_at >= ? GROUP BY status`,
  ).all(now - HOME_RECENT_DAYS * DAY_MS) as {
    status: TrackerStatus;
    n: number;
  }[])
    recent[row.status] = row.n;
  return recent;
}

const shortlistedFilter = JobFilterSchema.parse({ stage: "shortlisted" });

const approvedFilter = JobFilterSchema.parse({ stage: "resume" });

/** Shortlisted by status, and the resumes among them. */
export function readShortlistedWork(
  sql: Sql,
  resumeStore: ReturnType<typeof createResumeStore>,
  jobs: JobStageCounts,
) {
  const statusCounts =
    jobs.shortlisted > 0 ? resumeStore.statusCounts(shortlistedFilter) : {};
  const approvedStatusCounts =
    jobs.resume > 0 ? resumeStore.statusCounts(approvedFilter) : {};
  const retryCounts =
    jobs.shortlisted > 0
      ? resumeStore.retryCounts(shortlistedFilter)
      : { failures: 0, postings: 0 };
  const exclusionKinds: Partial<Record<ResumePostingExclusionKind, number>> =
    {};
  if ((statusCounts.person_exclusion ?? 0) > 0) {
    for (const row of sql(
      `SELECT json_extract(r.posting_result_json, '$.exclusionKind') AS kind, COUNT(*) AS n
           FROM jobs j
           ${shortlistStatusJoins("j")}
           WHERE j.stage = 'shortlisted'
             AND (${SHORTLIST_STATUS}) = 'person_exclusion'
             AND json_extract(r.posting_result_json, '$.exclusionKind') IN ('duplicate', 'cooldown', 'language')
           GROUP BY kind`,
    ).all() as { kind: ResumePostingExclusionKind; n: number }[]) {
      exclusionKinds[row.kind] = row.n;
    }
  }
  const resumes = {
    writing: (statusCounts.writing ?? 0) + (statusCounts.waiting ?? 0),
    toReview:
      (statusCounts.resume_ready ?? 0) + (statusCounts.needs_approval ?? 0),
    failed: (statusCounts.write_failed ?? 0) + (statusCounts.ai_access ?? 0),
  };
  const shortlisted: HomeShortlistedSummary = {
    statusCounts,
    ...(jobs.resume > 0 ? { approvedStatusCounts } : {}),
    retryCounts,
    ...(Object.keys(exclusionKinds).length > 0 ? { exclusionKinds } : {}),
  };
  return { resumes, shortlisted };
}
