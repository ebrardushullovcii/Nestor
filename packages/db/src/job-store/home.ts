import {
  HOME_ACTIVITY_DAYS,
  HOME_RECENT_DAYS,
  HomeSummaryInputSchema,
  JobFilterSchema,
  TRACKER_QUIET_DAYS,
  trackerStatusValues,
  type HomeActivityDay,
  type HomeShortlistedSummary,
  type HomeSummary,
  type HomeSummaryInput,
  type HomeUpcoming,
  type ResumePostingExclusionKind,
  type TrackerEventDuePrecision,
  type TrackerStatus,
} from "@nestor/contracts";

import type { JobStore } from "./job-store";
import {
  buildEmployerNeedsYouSummaryForJob,
  readOpenEmployerNeedsYouRows,
} from "./employer-needs-you";
import {
  SCHEDULE_NOT_PASSED_SQL,
  readStageCounts,
  scheduleNotPassedParams,
  toIso,
} from "./job-list";
import { readNeedsYouWorkload } from "./needs-you-bulk";
import { createResumeStore } from "./resumes";
import {
  CAN_QUEUE_BULK_APPLICATION,
  SHORTLIST_STATUS,
  shortlistStatusJoins,
} from "./shortlist-status";
import {
  NEEDS_YOU_ITEM_IS_OPEN_WORK,
  readApplicationStatusCounts,
} from "./status";
import { createTrackerStore, SCHEDULE_NEEDS_A_DATE } from "./tracker";

const DAY_MS = 86_400_000;
/** Interviews and reminders this far ahead show on Home. */
const UPCOMING_MS = 7 * DAY_MS;
const UPCOMING_LIMIT = 6;
/** A site as Needs you names it: its host, without "www.". */
function siteHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./u, "");
  } catch {
    return url;
  }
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
  const shortlistedFilter = JobFilterSchema.parse({ stage: "shortlisted" });
  const approvedFilter = JobFilterSchema.parse({ stage: "resume" });

  // Times can come back as REAL, so each day is cast to a whole number.
  const perDay = (query: string, since: number, offset: number) => {
    const counts = new Map<number, number>();
    for (const row of sql(query).all(offset, since) as {
      d: number;
      n: number;
    }[])
      counts.set(row.d, row.n);
    return counts;
  };

  return {
    summary(input: HomeSummaryInput, now = Date.now()): HomeSummary {
      const { utcOffsetMinutes } = HomeSummaryInputSchema.parse(input);
      const offset = utcOffsetMinutes * 60_000;
      const today = Math.floor((now + offset) / DAY_MS);
      const firstDay = today - HOME_ACTIVITY_DAYS + 1;
      const since = firstDay * DAY_MS - offset;

      const sent = perDay(
        `SELECT CAST((applied_at + ?) / ${DAY_MS} AS INTEGER) AS d, COUNT(*) AS n
         FROM tracker WHERE applied_at >= ? GROUP BY d`,
        since,
        offset,
      );
      const replies = perDay(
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

      const jobs = readStageCounts(sql);
      const statusCounts =
        jobs.shortlisted > 0 ? resumeStore.statusCounts(shortlistedFilter) : {};
      const approvedStatusCounts =
        jobs.resume > 0 ? resumeStore.statusCounts(approvedFilter) : {};
      const retryCounts =
        jobs.shortlisted > 0
          ? resumeStore.retryCounts(shortlistedFilter)
          : { failures: 0, postings: 0 };
      const exclusionKinds: Partial<
        Record<ResumePostingExclusionKind, number>
      > = {};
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
          (statusCounts.resume_ready ?? 0) +
          (statusCounts.needs_approval ?? 0),
        failed:
          (statusCounts.write_failed ?? 0) + (statusCounts.ai_access ?? 0),
      };
      const shortlisted: HomeShortlistedSummary = {
        statusCounts,
        ...(jobs.resume > 0 ? { approvedStatusCounts } : {}),
        retryCounts,
        ...(Object.keys(exclusionKinds).length > 0 ? { exclusionKinds } : {}),
      };

      const count = (query: string, ...params: (number | string)[]) =>
        (sql(query).get(...params) as { n: number }).n;
      // Every application number on Home is one of these named counts: the
      // same lanes Applications lists and Needs you waits on.
      const applications = readApplicationStatusCounts(sql);
      const workload = readNeedsYouWorkload(store, applications.lanes);
      // Own-browser application handoffs retain the kind of the original
      // blocker, but the action is now to finish the posting in a browser.
      const open = sql(
        `SELECT kind, COUNT(*) - COUNT(blocked_url) AS tasks,
                COUNT(blocked_url) AS handoffs FROM needs_you t
         WHERE resolved_at IS NULL AND parked_at IS NULL AND ${NEEDS_YOU_ITEM_IS_OPEN_WORK} GROUP BY kind`,
      ).all() as { kind: string; tasks: number; handoffs: number }[];
      const withoutHandoffs = (kind: string) =>
        open.find((row) => row.kind === kind)?.tasks ?? 0;
      const siteProfiles = workload.siteSetupSteps;
      // Open sign-ins by job site, as Needs you lists them: a search
      // sign-in is named by its job site's address, an application's by the
      // page's origin, and one host (without "www.") is one site however
      // many saved sites or pages wait on it.
      const signInHostSet = (() => {
        const hosts = new Set<string>();
        for (const { url } of sql(
          `SELECT DISTINCT COALESCE(s.url, t.site_origin) AS url
           FROM needs_you t LEFT JOIN source_needs_you n ON n.task_id = t.id
           LEFT JOIN job_sites s ON s.id = n.source_id
           WHERE t.kind = 'sign_in' AND t.resolved_at IS NULL AND t.parked_at IS NULL
             AND t.blocked_url IS NULL AND ${NEEDS_YOU_ITEM_IS_OPEN_WORK}`,
        ).all() as { url: string }[])
          hosts.add(siteHost(url));
        return hosts;
      })();
      const signedOutBoards = (() => {
        const row = sql(
          `SELECT summary FROM board_check_schedule WHERE id = 1 AND enabled = 1`,
        ).get() as { summary: string | null } | undefined;
        if (!row?.summary) return [];
        const hosts = new Set<string>();
        for (const line of row.summary.split(/\r?\n/u)) {
          const match = /^([^\s·]+)\s*·\s*signed out\s*$/iu.exec(line.trim());
          if (!match) continue;
          const host = match[1]!.replace(/^www\./iu, "").toLowerCase();
          if (host && !signInHostSet.has(host)) hosts.add(host);
        }
        return [...hosts];
      })();

      // Every open interview, assessment and reminder, not just each
      // application's next one: an overdue reminder must not hide an upcoming
      // commitment on the same job. Entries still ahead (or still going on)
      // come first in chronological order so Today/Tomorrow never appear after
      // later days, and overdue reminders can't push upcoming commitments off.
      const notPassed = scheduleNotPassedParams(now);
      const openDue = `FROM tracker_events e JOIN jobs j ON j.id = e.job_id
           JOIN tracker t ON t.job_id = e.job_id AND t.archived_at IS NULL
           WHERE e.kind IN ('interview', 'assessment', 'reminder') AND e.due_at IS NOT NULL
             AND e.done_at IS NULL AND e.due_at <= ?`;
      const upcoming = (
        sql(
          `SELECT e.job_id AS jobId, j.company, j.title, e.due_at AS at, e.title AS what,
             e.kind, e.due_at_precision AS dueAtPrecision, e.place
           ${openDue}
           ORDER BY (${SCHEDULE_NOT_PASSED_SQL}) DESC, e.due_at, e.id
           LIMIT ${UPCOMING_LIMIT}`,
        ).all(now + UPCOMING_MS, ...notPassed) as {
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

      const undatedScheduleCount = count(
        `SELECT COUNT(*) AS n FROM tracker t WHERE ${SCHEDULE_NEEDS_A_DATE}`,
      );

      // Match Shortlisted > Approved's default bulk-apply count by excluding
      // approved jobs at employers with open non-archived Needs you tasks.
      const openEmployerRows = readOpenEmployerNeedsYouRows(store);
      const bulkReadyCandidates = sql(
        `SELECT j.id, j.company FROM jobs j JOIN resumes r ON r.job_id = j.id
         WHERE j.stage = 'resume' AND r.state = 'ready' AND r.approved_at IS NOT NULL
           AND ${CAN_QUEUE_BULK_APPLICATION}`,
      ).all() as Array<{ id: number; company: string }>;
      const readyToApply =
        openEmployerRows.length === 0
          ? bulkReadyCandidates.length
          : bulkReadyCandidates.filter(
              (candidate) =>
                !buildEmployerNeedsYouSummaryForJob(
                  openEmployerRows,
                  candidate.id,
                  candidate.company,
                ),
            ).length;

      return {
        jobs,
        tracker: tracker.counts(applications),
        applications,
        resumes,
        shortlisted,
        readyToApply,
        needsYou: {
          // The header badge's own number, read here so Home's first frame
          // shows it before the badge has loaded.
          total: workload.total,
          // As the Workbench shows them: one per answer card, so a
          // question that several forms ask is one to answer.
          questions: workload.questionCards,
          ...(siteProfiles ? { siteProfiles } : {}),
          signIns: withoutHandoffs("sign_in"),
          signInSites: signInHostSet.size,
          checks: withoutHandoffs("captcha") + withoutHandoffs("mfa"),
          applicationHandoffs: open.reduce(
            (total, row) => total + row.handoffs,
            0,
          ),
        },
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
