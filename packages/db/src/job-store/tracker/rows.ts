import {
  TrackerListQuerySchema,
  TrackerSelectionSchema,
  trackerFilterStatusValues,
  type ApplicationReason,
  type ApplicationStatusCounts,
  type TrackerEventAtPrecision,
  type TrackerEventStatus,
  type TrackerReplySource,
  type TrackerFilter,
  type TrackerFilterInput,
  type TrackerFilterStatus,
  type TrackerListQueryInput,
  type TrackerPage,
  type TrackerRow,
  type TrackerSort,
  type TrackerStatus,
  type TrackerStatusCounts,
  type TrackerSelectionInput,
} from "@nestor/contracts";
import { applicationSendReviews } from "../sends/records/application-send-review";
import { modelWaitFor } from "../status/application-model-waits";
import { fixedPlan } from "../shared/statements";
import {
  APPLICATION_REASON_SQL,
  applicationStatusFrom,
} from "../status/status";
import type { JobStore } from "../shared/store";
import { toIso } from "../shared/to-iso";
import { RECEIPT_CHECK_AT } from "../status/application-row-sql";
import { readApplicationLaneCounts } from "../status/application-status-reads";
import {
  TRACKER_STATUS_PRECISION,
  trackerStatusSource,
} from "./replies/stored-events";
import {
  UNSENT,
  LANE_OF_FILTER_ENTRIES,
  FILTER_OF_ROW,
  toFilterSql,
} from "./filter-sql";

export type RowRecord = {
  application_id: number | null;
  application_attempt: number | null;
  job_id: number;
  title: string;
  company: string;
  location: string;
  tracker_status: TrackerStatus;
  reason: ApplicationReason;
  stage_event_status: TrackerEventStatus | null;
  status_at: number;
  status_at_precision: TrackerEventAtPrecision | null;
  status_source: "apply" | "manual" | "mailbox";
  status_reply_source: TrackerReplySource | null;
  applied_at: number | null;
  next_at: number | null;
  next_title: string | null;
  archived_at: number | null;
  work: TrackerRow["work"];
  work_error: string | null;
  receipt_check_at: number | null;
};

/**
 * One row's columns for a tracker row `t`, its job `j` and its application
 * `a`. The status comes from the one rule; `work` is Apply's stored step,
 * kept for what an action may do next.
 */
const ROW_COLUMNS = `a.id AS application_id, a.attempt AS application_attempt, t.job_id, j.title, j.company, j.location,
  t.status AS tracker_status,
  ${APPLICATION_REASON_SQL} AS reason,
  CASE WHEN t.status IN ('assessment', 'interview') THEN (
    SELECT COALESCE(
      e.event_status,
      CASE WHEN e.done_at IS NOT NULL THEN CASE WHEN e.kind = 'assessment' THEN 'submitted' ELSE 'completed' END END
    )
    FROM tracker_events e
    WHERE e.job_id = t.job_id AND e.kind = t.status
    ORDER BY e.at DESC, e.id DESC LIMIT 1
  ) END AS stage_event_status,
  t.status_at, t.status_source, t.status_reply_source, ${TRACKER_STATUS_PRECISION},
  t.applied_at, t.next_at, t.next_title, t.archived_at,
  CASE WHEN t.status IN ${UNSENT} THEN CASE WHEN a.posting_closed=1 THEN 'closed' ELSE COALESCE(a.disposition,a.state) END END AS work,
  CASE WHEN t.status IN ${UNSENT} THEN a.error END AS work_error,
  ${RECEIPT_CHECK_AT} AS receipt_check_at`;

/**
 * Each order is an indexed column or expression, then `job_id`, so a page
 * position is exact. The expressions match tracker-schema.ts's indexes
 * character for character, or SQLite sorts every row instead.
 */
const SORT: Record<TrackerSort, { key: string; dir: "ASC" | "DESC" }> = {
  recent: { key: "t.status_at", dir: "DESC" },
  applied: { key: "COALESCE(t.applied_at, 0)", dir: "DESC" },
  next: { key: "COALESCE(t.next_at, 9007199254740991)", dir: "ASC" },
};

/** One page of the tracker list, in `sort` order; exported for its plan test. */
function trackerPageSql(sort: TrackerSort, where: string): string {
  const order = SORT[sort];
  return fixedPlan(`SELECT ${ROW_COLUMNS}, ${order.key} AS sort_key
    FROM tracker t JOIN jobs j ON j.id = t.job_id
    LEFT JOIN applications a ON a.job_id = t.job_id
    WHERE ${where} ORDER BY ${order.key} ${order.dir}, t.job_id ${order.dir} LIMIT ?`);
}

/** Sends whose time of the original press a correction or check never changes. */
const TRIED_REASONS: ReadonlySet<ApplicationReason> = new Set([
  "check_send",
  "checking_send",
  "email_code",
  "checked_not_sent",
  "reported_not_sent",
]);

/** The tracker's rows and counts, as its list shows them. */
export function createTrackerRows(store: JobStore) {
  const { sql } = store;

  const counts = (
    applications: Pick<
      ApplicationStatusCounts,
      "lanes"
    > = readApplicationLaneCounts(sql),
  ): TrackerStatusCounts => {
    const result = Object.fromEntries(
      trackerFilterStatusValues.map((status) => [status, 0]),
    ) as TrackerStatusCounts;
    // Sent stages are kept counters. Unsent ones are counted by lane.
    let atSentStage = 0;
    for (const row of sql("SELECT status, n FROM tracker_counts").all() as {
      status: TrackerStatus;
      n: number;
    }[])
      if (row.status !== "applying" && row.status !== "not_sent") {
        result[row.status] = row.n;
        atSentStage += row.n;
      }
    for (const [lane, filter] of LANE_OF_FILTER_ENTRIES)
      result[filter] = applications.lanes[lane];
    // A confirmed send whose tracker row never moved on is Applied like the rest.
    result.applied += applications.lanes.sent - atSentStage;
    return result;
  };

  /**
   * The counts among the unarchived applications matching a company, tag and
   * text: what each stage chip opens while those stay set. Each row is asked
   * for its status once.
   */
  const countsMatching = (
    query: TrackerFilter,
    now: number,
  ): TrackerStatusCounts => {
    const result = Object.fromEntries(
      trackerFilterStatusValues.map((status) => [status, 0]),
    ) as TrackerStatusCounts;
    const within = toFilterSql(
      {
        ...query,
        archived: false,
        statuses: [],
        activity: null,
        due: false,
        quietForDays: null,
      },
      now,
    );
    for (const row of sql(
      fixedPlan(`SELECT ${FILTER_OF_ROW} AS filter, COUNT(*) AS n
        FROM tracker t JOIN jobs j ON j.id = t.job_id
        LEFT JOIN applications a ON a.job_id = t.job_id
        WHERE ${within.where} GROUP BY 1`),
    ).all(...within.params) as { filter: TrackerFilterStatus; n: number }[])
      result[row.filter] = row.n;
    return result;
  };

  const archivedCount = (): number =>
    (
      sql(
        "SELECT count(*) AS n FROM tracker WHERE archived_at IS NOT NULL",
      ).get() as { n: number }
    ).n;

  const tagsFor = (ids: readonly number[]) => {
    const tags = new Map<number, string[]>();
    for (const row of sql(
      `SELECT job_id, tag FROM tracker_tags
       WHERE job_id IN (SELECT value FROM json_each(?)) ORDER BY tag`,
    ).all(JSON.stringify(ids)) as { job_id: number; tag: string }[]) {
      tags.set(row.job_id, [...(tags.get(row.job_id) ?? []), row.tag]);
    }
    return tags;
  };

  const toRows = (records: RowRecord[]): TrackerRow[] => {
    const tags = tagsFor(records.map((row) => row.job_id));
    const reviews = records.some((row) => TRIED_REASONS.has(row.reason))
      ? applicationSendReviews(sql)
      : null;
    return records.map((row) => {
      const status = applicationStatusFrom(
        row.reason,
        row.archived_at !== null,
      );
      const sent = status.lane === "sent";
      // Keep sorting by the latest status change. A correction never changes
      // the date of the earlier send that the person is checking.
      const attemptedAt =
        reviews &&
        row.application_id !== null &&
        TRIED_REASONS.has(status.reason)
          ? reviews.get(row.application_id)?.receipt?.attemptedAt
          : undefined;
      return {
        id: row.job_id,
        title: row.title,
        company: row.company,
        location: row.location,
        status: sent
          ? row.tracker_status === "applying" ||
            row.tracker_status === "not_sent"
            ? "applied"
            : row.tracker_status
          : status.lane === "not_sent"
            ? "not_sent"
            : "applying",
        lane: status.lane,
        reason: status.reason,
        live: status.live,
        ...(row.stage_event_status
          ? { stageEventStatus: row.stage_event_status }
          : {}),
        statusAt: toIso(row.status_at),
        ...(row.status_at_precision
          ? { statusAtPrecision: row.status_at_precision }
          : {}),
        ...(row.status_source === "mailbox"
          ? {
              statusSource: trackerStatusSource(
                row.status_source,
                row.status_reply_source,
              ),
            }
          : {}),
        ...(attemptedAt ? { attemptedAt } : {}),
        ...(status.reason === "checking_send" && row.receipt_check_at !== null
          ? { receiptCheckAt: toIso(row.receipt_check_at) }
          : {}),
        // Only while Apply fills in the form: sending and checks keep their own words.
        ...(status.reason === "filling"
          ? modelWaitFor(store, {
              id: row.application_id,
              state: "running",
              attempt: row.application_attempt,
            })
          : {}),
        work: sent ? null : row.work,
        workError: sent ? null : row.work_error,
        appliedAt: row.applied_at === null ? null : toIso(row.applied_at),
        nextAt: row.next_at === null ? null : toIso(row.next_at),
        nextTitle: row.next_title,
        archivedAt: row.archived_at === null ? null : toIso(row.archived_at),
        tags: tags.get(row.job_id) ?? [],
      };
    });
  };

  const getRow = (jobId: number): TrackerRow | null => {
    const record = sql(
      fixedPlan(`SELECT ${ROW_COLUMNS} FROM tracker t JOIN jobs j ON j.id = t.job_id
       LEFT JOIN applications a ON a.job_id = t.job_id WHERE t.job_id = ?`),
    ).get(jobId) as RowRecord | undefined;
    return record ? (toRows([record])[0] ?? null) : null;
  };

  function list(input: TrackerListQueryInput = {}): TrackerPage {
    const query = TrackerListQuerySchema.parse(input);
    const now = Date.now();
    const filter = toFilterSql(query, now);
    const order = SORT[query.sort];
    const cmp = order.dir === "DESC" ? "<" : ">";
    let where = filter.where;
    const params = [...filter.params];
    if (query.cursor) {
      const [key, id] = JSON.parse(
        Buffer.from(query.cursor, "base64url").toString(),
      ) as [number, number];
      where += ` AND (${order.key} ${cmp} ? OR (${order.key} = ? AND t.job_id ${cmp} ?))`;
      params.push(key, key, id);
    }
    const records = sql(trackerPageSql(query.sort, where)).all(
      ...params,
      query.limit + 1,
    ) as (RowRecord & { sort_key: number })[];
    const more = records.length > query.limit;
    const page = records.slice(0, query.limit);
    const last = page.at(-1);
    // All matching rows are actionable, even when only the first page
    // is loaded. Reuse the stage counters for the list and board, and
    // count the full selection for narrower searches.
    const statusCounts = counts();
    const stages = new Set(
      query.statuses.length ? query.statuses : trackerFilterStatusValues,
    );
    const stageOnly =
      !query.archived &&
      !query.company &&
      !query.tag &&
      !query.text.trim() &&
      !query.activity &&
      !query.due &&
      query.quietForDays === null;
    const total = stageOnly
      ? [...stages].reduce((sum, stage) => sum + statusCounts[stage], 0)
      : (
          sql(
            fixedPlan(`SELECT count(*) AS n FROM tracker t JOIN jobs j ON j.id = t.job_id
               LEFT JOIN applications a ON a.job_id = t.job_id
               WHERE ${filter.where}`),
          ).get(...filter.params) as { n: number }
        ).n;
    return {
      rows: toRows(page),
      nextCursor:
        more && last
          ? Buffer.from(JSON.stringify([last.sort_key, last.job_id])).toString(
              "base64url",
            )
          : null,
      total,
      totalCapped: false,
      counts: statusCounts,
      // A stage chip keeps the search, company and tag, so its number is
      // counted within them: it opens exactly the rows it counted.
      matchingCounts:
        query.company?.trim() || query.tag || query.text.trim()
          ? countsMatching(query, now)
          : statusCounts,
      archivedCount: archivedCount(),
    };
  }

  return {
    counts,
    getRow,
    list,

    /** Every application matching a filter, for export; streamed in pages. */
    *each(input: TrackerFilterInput & { sort?: TrackerSort }) {
      let cursor: string | null = null;
      do {
        const page = list({ ...input, cursor, limit: 200 });
        yield* page.rows;
        cursor = page.nextCursor;
      } while (cursor);
    },

    selectedIds(input: TrackerSelectionInput): number[] {
      const selection = TrackerSelectionSchema.parse(input);
      if ("ids" in selection) return selection.ids;
      const filter = toFilterSql(selection.filter, Date.now());
      return (
        sql(
          fixedPlan(`SELECT t.job_id FROM tracker t JOIN jobs j ON j.id = t.job_id
        LEFT JOIN applications a ON a.job_id = t.job_id
        WHERE ${filter.where} AND t.job_id NOT IN (SELECT value FROM json_each(?))`),
        ).all(...filter.params, JSON.stringify(selection.except)) as {
          job_id: number;
        }[]
      ).map((row) => row.job_id);
    },
  };
}
