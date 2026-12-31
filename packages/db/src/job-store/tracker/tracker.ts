import {
  AddTrackerEventInputSchema,
  ScheduleQuerySchema,
  TRACKER_FILTER_OF_LANE,
  TRACKER_STATUS_LABEL,
  TrackerFilterSchema,
  TrackerListQuerySchema,
  TrackerSelectionSchema,
  UpdateTrackerEventInputSchema,
  isSettledTrackerEventStatus,
  normalizeEmployerKey,
  trackerFilterStatusValues,
  type AddTrackerEventInput,
  type ApplicationLane,
  type ApplicationReason,
  type ApplicationStatusCounts,
  type ReplyCheckAmbiguous,
  type ReplyCheckFinding,
  type ReplyCheckState,
  type ScheduleEventItem,
  type ScheduleQueryInput,
  type ScheduleResponse,
  type ScheduleUndatedItem,
  type TrackerEvent,
  type TrackerEventAtPrecision,
  type TrackerEventStatus,
  type TrackerReplyChange,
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
  type TrackerView,
  type UpdateTrackerEventInput,
} from "@nestor/contracts";
import { randomUUID } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";

import { applicationSendReviews } from "../sends/application-send-review";

import { modelWaitFor } from "../status/application-model-waits";
import { invalidateEmployerFits } from "../fit/employer-fits";

import { countScheduleUpcoming } from "../jobs/job-stage-counts";
import { jobTextFilterSql } from "../jobs/job-text-query";
import { fixedPlan } from "../shared/statements";
import { createRowUndo } from "../shared/row-undo";
import {
  APPLICATION_REASON_SQL,
  applicationStatusFrom,
  laneOfReasonSql,
} from "../status/status";
import {
  applyReplyFindings,
  eligibleApplicationsForReplyCheck,
  isReplyMessageProcessed,
  readAssignedPossibleMatchUndo,
  readReplyCheckMemory,
  readReplyCheckState,
  recordAmbiguousReplies,
  recordMailboxReceipts,
  resolvePossibleMatch,
  restoreAssignedPossibleMatch,
  reviewReplyChanges,
  saveReplyCheckMemory,
  saveReplyCheckState,
  TRACKER_EVENT_COLUMNS,
  TRACKER_STATUS_PRECISION,
  toStoredTrackerEvent as toEvent,
  type StoredEventRow as EventRecord,
  trackerStatusSource,
  type ReplyFingerprintInput,
} from "./tracker-replies";
import type { JobStore } from "../shared/store";
import { toIso } from "../shared/to-iso";
import { RECEIPT_CHECK_AT } from "../status/application-row-sql";
import { readApplicationLaneCounts } from "../status/application-status-reads";

const DAY_MS = 86_400_000;

type RowRecord = {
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

/** A tracker status (alias `t`) that is not yet a sent stage. */
const UNSENT = "('applying', 'not_sent')";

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

const parseTime = (value: string | null | undefined) =>
  value ? Date.parse(value) : null;

/** The lane of a tracker row `t`, its job `j` and its application `a`. */
const LANE_SQL = laneOfReasonSql(APPLICATION_REASON_SQL);

const LANE_OF_FILTER = new Map(
  (
    Object.entries(TRACKER_FILTER_OF_LANE) as [
      ApplicationLane,
      TrackerFilterStatus,
    ][]
  ).map(([lane, filter]) => [filter, lane]),
);

const LANE_OF_FILTER_ENTRIES = Object.entries(TRACKER_FILTER_OF_LANE) as [
  Exclude<ApplicationLane, "sent">,
  TrackerFilterStatus,
][];

/**
 * The status filter a tracker row `t` is listed under: its stored hiring
 * stage once sent, its lane's filter until then. A confirmed send whose
 * tracker row never moved on is Applied like the rest.
 */
const FILTER_OF_ROW = `CASE WHEN t.status IN ('applying', 'not_sent') THEN CASE ${LANE_SQL}
    WHEN 'sent' THEN 'applied' ${LANE_OF_FILTER_ENTRIES.map(
      ([lane, filter]) => `WHEN '${lane}' THEN '${filter}'`,
    ).join(" ")} END
  ELSE t.status END`;

/** Sends whose time of the original press a correction or check never changes. */
const TRIED_REASONS: ReadonlySet<ApplicationReason> = new Set([
  "check_send",
  "checking_send",
  "email_code",
  "checked_not_sent",
  "reported_not_sent",
]);

function toFilterSql(filter: TrackerFilter, now: number) {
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

/** The Applications tracker. Every list, filter and count reads an index. */
export function createTrackerStore(store: JobStore) {
  const { sql } = store;
  const undo = createRowUndo(store, {
    journal: "tracker_undo",
    cause: "tracker",
  });
  const changed = (ids: number[] | null) =>
    store.notify({
      cause: "tracker",
      stages: ["resume", "applied"],
      ids: ids && ids.length <= 200 ? ids : null,
      searchId: null,
    });
  const invalidateEmployerFitsForJobs = (jobIds: readonly number[]) => {
    if (!jobIds.length) return;
    const rows = sql(
      "SELECT DISTINCT company FROM jobs WHERE id IN (SELECT value FROM json_each(?))",
    ).all(JSON.stringify([...new Set(jobIds)])) as { company: string }[];
    const seen = new Set<string>();
    for (const { company } of rows) {
      const key = normalizeEmployerKey(company);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      invalidateEmployerFits(store, company, null);
    }
  };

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

  const getEvent = (id: number) => {
    const row = sql(
      `SELECT ${TRACKER_EVENT_COLUMNS} FROM tracker_events e WHERE e.id = ?`,
    ).get(id) as EventRecord | undefined;
    return row ?? null;
  };

  const statusOfLabel = new Map(
    (Object.entries(TRACKER_STATUS_LABEL) as [TrackerStatus, string][]).map(
      ([status, label]) => [label, status],
    ),
  );

  const writeStatus = (jobId: number, status: TrackerStatus, at: number) => {
    sql(
      `UPDATE tracker
       SET status = ?, status_at = ?, status_change_id = ?,
           status_source = 'manual', status_reply_source = NULL, manual_status_at = ?
       WHERE job_id = ?`,
    ).run(status, at, randomUUID(), at, jobId);
    return Number(
      sql(
        "INSERT INTO tracker_events (job_id, kind, at, title, source) VALUES (?, 'status', ?, ?, 'manual')",
      ).run(jobId, at, TRACKER_STATUS_LABEL[status]).lastInsertRowid,
    );
  };

  /**
   * A reply or interview entry moves the status at the moment it is logged
   * (addEvent, a mailbox check): the status entry written at that same
   * moment belongs to it. Deleting the entry hands that status to the next
   * remaining entry that still supports it, or else withdraws it: its status
   * entry goes and the application returns to the status before it (Applied
   * when nothing earlier was logged). A status the person set themselves, or
   * any later change, is never touched. Undo restores all of it.
   */
  const settleStatusOfDeletedEvent = (
    change: ReturnType<typeof undo.begin>,
    event: { job_id: number; at: number },
  ) => {
    const row = sql(
      "SELECT status, status_at, applied_at FROM tracker WHERE job_id = ?",
    ).get(event.job_id) as
      | { status: TrackerStatus; status_at: number; applied_at: number | null }
      | undefined;
    const caused = sql(
      `SELECT id, at, title FROM tracker_events
       WHERE job_id = ? AND kind = 'status'
       ORDER BY at DESC, id DESC LIMIT 1`,
    ).get(event.job_id) as
      | { id: number; at: number; title: string }
      | undefined;
    if (
      !row ||
      !caused ||
      caused.at !== event.at ||
      row.status_at !== caused.at ||
      statusOfLabel.get(caused.title) !== row.status
    )
      return;
    // An interview status rests on an interview; any other on a reply, assessment or one.
    const supporting = sql(
      `SELECT at FROM tracker_events
       WHERE job_id = ? AND at >= ? AND (
         kind = 'interview'
         OR (kind IN ('assessment', 'reply') AND ? = 0)
       )
       ORDER BY at, id LIMIT 1`,
    ).get(event.job_id, caused.at, row.status === "interview" ? 1 : 0) as
      | { at: number }
      | undefined;
    if (supporting?.at === caused.at) return;
    change.capture({ table: "tracker", job_id: event.job_id });
    change.capture({ table: "tracker_events", id: caused.id });
    if (supporting) {
      sql("UPDATE tracker_events SET at = ? WHERE id = ?").run(
        supporting.at,
        caused.id,
      );
      sql(
        `UPDATE tracker
         SET status_at = ?,
             manual_status_at = CASE WHEN manual_status_at = ? THEN ? ELSE manual_status_at END
         WHERE job_id = ?`,
      ).run(supporting.at, caused.at, supporting.at, event.job_id);
      return;
    }
    sql("DELETE FROM tracker_events WHERE id = ?").run(caused.id);
    const before = sql(
      `SELECT at, title, source, reply_source FROM tracker_events
       WHERE job_id = ? AND kind = 'status' AND (at < ? OR (at = ? AND id < ?))
       ORDER BY at DESC, id DESC LIMIT 1`,
    ).get(event.job_id, caused.at, caused.at, caused.id) as
      | {
          at: number;
          title: string;
          source: "manual" | "mailbox";
          reply_source: string | null;
        }
      | undefined;
    const earlier = before && statusOfLabel.get(before.title);
    if (before && earlier) {
      sql(
        `UPDATE tracker
         SET status = ?, status_at = ?, status_change_id = ?, status_source = ?,
             status_reply_source = ?, manual_status_at = ?
         WHERE job_id = ?`,
      ).run(
        earlier,
        before.at,
        randomUUID(),
        before.source,
        before.source === "mailbox" ? before.reply_source : null,
        before.source === "manual" ? before.at : null,
        event.job_id,
      );
      return;
    }
    sql(
      `UPDATE tracker
       SET status = 'applied', status_at = ?, status_change_id = ?,
           status_source = ?, status_reply_source = NULL, manual_status_at = ?
       WHERE job_id = ?`,
    ).run(
      row.applied_at ?? caused.at,
      randomUUID(),
      row.applied_at === null ? "manual" : "apply",
      row.applied_at === null ? caused.at : null,
      event.job_id,
    );
  };

  return {
    counts,
    getRow,
    replyChanges(recentAutomatic?: number): TrackerReplyChange[] {
      return sql(
        `SELECT c.undo_id AS undoId, c.job_id AS jobId, u.at, j.title, j.company,
                c.status_before AS statusBefore, c.status_after AS statusAfter,
                c.outcome, c.automatic = 1 AS automatic, c.assigned = 1 AS assigned,
                c.source, t.status, t.status_source, t.status_reply_source
         FROM tracker_reply_changes c
         JOIN tracker_undo u ON c.undo_id = u.id
         JOIN jobs j ON c.job_id = j.id
         LEFT JOIN tracker t ON t.job_id = c.job_id
         ${recentAutomatic === undefined ? "" : "WHERE c.automatic = 1 AND c.assigned = 0"}
         ORDER BY c.undo_id DESC, c.job_id DESC LIMIT ?`,
      )
        .all(recentAutomatic ?? -1)
        .map(
          ({
            status,
            status_source,
            status_reply_source,
            assigned,
            ...row
          }) => ({
            ...row,
            at: toIso(row.at as number),
            automatic: row.automatic === 1,
            ...(assigned === 1 ? { assigned: true } : {}),
            ...(status === null
              ? {}
              : {
                  currentStatus: status,
                  currentStatusSource: trackerStatusSource(
                    status_source as RowRecord["status_source"],
                    status_reply_source as RowRecord["status_reply_source"],
                  ),
                }),
          }),
        ) as TrackerReplyChange[];
    },
    undoChange(id: number, onlyJobId?: number) {
      return store.transaction(() => {
        const items = undo.changes(id);
        const affectedJobIds = [
          ...new Set(
            items
              .filter(
                (item) =>
                  item.target.table === "tracker" ||
                  item.target.table === "tracker_events",
              )
              .map((item) => item.before?.job_id ?? item.after?.job_id)
              .filter((jobId): jobId is number => typeof jobId === "number"),
          ),
        ];
        // Read before undo.undo deletes the tracker_undo row (ON DELETE CASCADE).
        const assignedUndo = readAssignedPossibleMatchUndo(store, id);
        const result = undo.undo(id, onlyJobId);
        if (onlyJobId !== undefined) {
          sql(
            "DELETE FROM tracker_reply_changes WHERE undo_id = ? AND job_id = ?",
          ).run(id, onlyJobId);
        }
        if (
          result.changed > 0 &&
          assignedUndo &&
          (onlyJobId === undefined || affectedJobIds.includes(onlyJobId))
        ) {
          restoreAssignedPossibleMatch(store, assignedUndo);
        }
        if (result.changed > 0 && affectedJobIds.length > 0) {
          invalidateEmployerFitsForJobs(
            onlyJobId === undefined ? affectedJobIds : [onlyJobId],
          );
        }
        return result;
      });
    },

    list(input: TrackerListQueryInput = {}): TrackerPage {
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
            ? Buffer.from(
                JSON.stringify([last.sort_key, last.job_id]),
              ).toString("base64url")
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
    },

    /** Every application matching a filter, for export; streamed in pages. */
    *each(input: TrackerFilterInput & { sort?: TrackerSort }) {
      let cursor: string | null = null;
      do {
        const page = this.list({ ...input, cursor, limit: 200 });
        yield* page.rows;
        cursor = page.nextCursor;
      } while (cursor);
    },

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

    setStatus(ids: readonly number[], status: TrackerStatus) {
      return store.transaction(() => {
        const current = sql(
          `SELECT job_id, status, status_at FROM tracker
           WHERE job_id IN (SELECT value FROM json_each(?))
             AND status NOT IN ('applying', 'not_sent')
             AND archived_at IS NULL AND status <> ?`,
        ).all(JSON.stringify(ids), status) as {
          job_id: number;
          status: TrackerStatus;
          status_at: number;
        }[];
        const change = undo.begin();
        for (const row of current) {
          change.capture({ table: "tracker", job_id: row.job_id });
          const id = writeStatus(row.job_id, status, Date.now());
          change.capture({ table: "tracker_events", id }, null);
        }
        const receipt = change.finish();
        if (current.length) {
          const changedIds = current.map((row) => row.job_id);
          invalidateEmployerFitsForJobs(changedIds);
          changed(changedIds);
        }
        return { changed: current.length, ...receipt };
      });
    },

    /**
     * Moves silent `applied` applications to `no_reply` once they exceed the
     * configured `applicationCrm.noResponseAutomation.afterDays` window.
     * Keeps `manual_status_at = NULL` so any later employer reply automatically
     * reopens the application, skips rows with open next steps or unresolved
     * ambiguous replies, and records a reversible undo batch.
     */
    applyNoResponseAutomation(now = Date.now()) {
      return store.transaction(() => {
        const setting = sql(
          `SELECT application_crm_no_response_automation_enabled AS enabled,
                  application_crm_no_response_automation_after_days AS after_days
           FROM profile_settings WHERE id = 1`,
        ).get() as
          | { enabled: number | null; after_days: number | null }
          | undefined;
        if (
          !setting ||
          setting.enabled !== 1 ||
          !Number.isInteger(setting.after_days) ||
          (setting.after_days ?? 0) < 1
        ) {
          return { changed: 0, undoId: null, undoCount: 0 };
        }
        const cutoff = now - setting.after_days! * DAY_MS;
        const quiet = sql(
          `SELECT t.job_id FROM tracker t
           WHERE t.status = 'applied'
             AND t.archived_at IS NULL
             AND t.next_at IS NULL
             AND t.status_at <= ?
             AND COALESCE(t.applied_at, t.status_at) <= ?
             AND NOT EXISTS (
               SELECT 1 FROM tracker_reply_candidates c
               WHERE c.job_id = t.job_id
             )
             AND NOT EXISTS (
               SELECT 1 FROM applications a
               WHERE a.job_id = t.job_id
                 AND a.state IN ('queued', 'running', 'needs_you', 'ready', 'submitting', 'uncertain')
             )
           ORDER BY t.status_at ASC, t.job_id ASC`,
        ).all(cutoff, cutoff) as { job_id: number }[];
        if (!quiet.length) {
          return { changed: 0, undoId: null, undoCount: 0 };
        }
        const change = undo.begin();
        for (const row of quiet) {
          change.capture({ table: "tracker", job_id: row.job_id });
          sql(
            `UPDATE tracker
             SET status = 'no_reply', status_at = ?, status_change_id = ?,
                 status_source = 'apply', status_reply_source = NULL, manual_status_at = NULL
             WHERE job_id = ?`,
          ).run(now, randomUUID(), row.job_id);
          const eventId = Number(
            sql(
              `INSERT INTO tracker_events (job_id, kind, at, title, source)
               VALUES (?, 'status', ?, ?, 'manual')`,
            ).run(row.job_id, now, TRACKER_STATUS_LABEL.no_reply)
              .lastInsertRowid,
          );
          change.capture({ table: "tracker_events", id: eventId }, null);
        }
        const receipt = change.finish();
        const changedIds = quiet.map((row) => row.job_id);
        invalidateEmployerFitsForJobs(changedIds);
        changed(changedIds);
        return { changed: quiet.length, ...receipt };
      });
    },

    /**
     * Archives inactive rows (ended without sending, or closed as
     * `rejected`/`withdrawn`/`no_reply`) out of the active queue while
     * strictly preserving receipts, history, and artifacts, or restores
     * archived rows. Where a row stands is read from the one rule either
     * way. A row Apply still holds (queued, running or sending) is never
     * archived under the worker: Stop ends it first.
     */
    setArchived(ids: readonly number[], archived: boolean) {
      return store.transaction(() => {
        const current = archived
          ? (sql(
              `SELECT t.job_id FROM tracker t JOIN jobs j ON j.id = t.job_id
               LEFT JOIN applications a ON a.job_id = t.job_id
               WHERE t.job_id IN (SELECT value FROM json_each(?))
                 AND t.archived_at IS NULL
                 AND (t.status IN ('rejected', 'withdrawn', 'no_reply')
                   OR (t.status IN ${UNSENT} AND ${LANE_SQL} = 'not_sent'
                     AND (a.id IS NULL OR a.state NOT IN ('queued', 'running', 'submitting'))))`,
            ).all(JSON.stringify(ids)) as { job_id: number }[])
          : (sql(
              `SELECT job_id FROM tracker
               WHERE job_id IN (SELECT value FROM json_each(?))
                 AND archived_at IS NOT NULL`,
            ).all(JSON.stringify(ids)) as { job_id: number }[]);
        const change = undo.begin();
        const at = archived ? Date.now() : null;
        for (const row of current) {
          change.capture({ table: "tracker", job_id: row.job_id });
          // An application that ended is stored as not sent with its
          // archive: Apply taking it up again looks for that status to
          // bring the row back, so no archived row is ever worked on unseen.
          sql(
            archived
              ? `UPDATE tracker SET archived_at = ?,
                   status = CASE WHEN status = 'applying' THEN 'not_sent' ELSE status END
                 WHERE job_id = ?`
              : "UPDATE tracker SET archived_at = ? WHERE job_id = ?",
          ).run(at, row.job_id);
          if (archived) {
            for (const run of sql(
              `SELECT r.id FROM application_answer_runs r JOIN applications a ON a.id = r.application_id
               WHERE a.job_id = ? AND r.dismissed = 0`,
            ).all(row.job_id)) {
              change.capture({
                table: "application_answer_runs",
                id: Number(run.id),
              });
            }
            sql(
              `UPDATE application_answer_runs SET dismissed = 1
               WHERE dismissed = 0 AND application_id IN (
                 SELECT id FROM applications WHERE job_id = ?
               )`,
            ).run(row.job_id);
          }
        }
        const receipt = change.finish();
        if (current.length) {
          changed(current.map((row) => row.job_id));
        }
        return { changed: current.length, ...receipt };
      });
    },

    addEvent(input: AddTrackerEventInput) {
      const event = AddTrackerEventInputSchema.parse(input);
      return store.transaction(() => {
        if (!getRow(event.jobId))
          throw new Error("That job is not in Applications.");
        const change = undo.begin();
        change.capture({ table: "tracker", job_id: event.jobId });
        const now = Date.now();
        const dueAtMs = parseTime(event.dueAt);
        const isDatedKind =
          event.kind === "interview" ||
          event.kind === "assessment" ||
          event.kind === "reminder";
        const dueAtPrecision =
          isDatedKind && dueAtMs !== null
            ? (event.dueAtPrecision ?? null)
            : null;
        const eventStatus: TrackerEventStatus | null = isDatedKind
          ? (event.eventStatus ?? null)
          : null;
        const doneAtMs = isSettledTrackerEventStatus(eventStatus) ? now : null;
        const id = Number(
          sql(
            `INSERT INTO tracker_events (job_id, kind, at, title, body, due_at, due_at_precision, done_at, place, event_status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            event.jobId,
            event.kind,
            now,
            event.title,
            event.body,
            dueAtMs,
            dueAtPrecision,
            doneAtMs,
            event.place,
            eventStatus,
          ).lastInsertRowid,
        );
        change.capture({ table: "tracker_events", id }, null);
        // A reply, assessment or interview is news: the application moves on with it.
        const row = getRow(event.jobId);
        const next: TrackerStatus | null =
          event.kind === "reply" &&
          (row?.status === "applied" || row?.status === "no_reply")
            ? "replied"
            : event.kind === "assessment" &&
                row &&
                ["applied", "replied", "no_reply"].includes(row.status)
              ? "assessment"
              : event.kind === "interview" &&
                  row &&
                  ["applied", "replied", "assessment", "no_reply"].includes(
                    row.status,
                  )
                ? "interview"
                : null;
        if (next) {
          sql("UPDATE tracker SET archived_at = NULL WHERE job_id = ?").run(
            event.jobId,
          );
          change.capture(
            {
              table: "tracker_events",
              id: writeStatus(event.jobId, next, now),
            },
            null,
          );
        }
        invalidateEmployerFitsForJobs([event.jobId]);
        changed([event.jobId]);
        return { ...toEvent(getEvent(id)!), ...change.finish() };
      });
    },

    updateEvent(input: UpdateTrackerEventInput) {
      const patch = UpdateTrackerEventInputSchema.parse(input);
      return store.transaction(() => {
        const event = getEvent(patch.id);
        if (!event || event.kind === "status")
          throw new Error("That entry cannot be edited.");
        const change = undo.begin();
        change.capture({ table: "tracker_events", id: patch.id });
        if (patch.nextStatus !== undefined) {
          const row = getRow(event.job_id);
          if (
            !row ||
            row.archivedAt ||
            row.lane !== "sent" ||
            patch.nextStatus === "applying" ||
            patch.nextStatus === "not_sent"
          )
            throw new Error("That application cannot change hiring stage.");
          if (row.status !== patch.nextStatus) {
            change.capture({ table: "tracker", job_id: event.job_id });
            const id = writeStatus(event.job_id, patch.nextStatus, Date.now());
            change.capture({ table: "tracker_events", id }, null);
          }
        }
        const nextDueAt =
          patch.dueAt === undefined ? event.due_at : parseTime(patch.dueAt);
        const isDatedKind =
          event.kind === "interview" ||
          event.kind === "assessment" ||
          event.kind === "reminder";
        const nextDueAtPrecision =
          !isDatedKind || nextDueAt === null
            ? null
            : patch.dueAtPrecision !== undefined
              ? patch.dueAtPrecision
              : event.due_at_precision;
        const dueAtChanged =
          patch.dueAt !== undefined && nextDueAt !== event.due_at;
        const nextPreviousDueAt = dueAtChanged ? null : event.previous_due_at;
        const nextRescheduledAt = dueAtChanged ? null : event.rescheduled_at;
        const contentEdited =
          patch.title !== undefined ||
          patch.body !== undefined ||
          patch.dueAt !== undefined ||
          patch.dueAtPrecision !== undefined ||
          patch.place !== undefined ||
          patch.eventStatus !== undefined;
        const nextEditedAt = contentEdited ? Date.now() : event.edited_at;
        let nextEventStatus: TrackerEventStatus | null = event.event_status;
        let nextDoneAt: number | null = event.done_at;
        if (isDatedKind && patch.eventStatus !== undefined) {
          nextEventStatus = patch.eventStatus;
          nextDoneAt = isSettledTrackerEventStatus(patch.eventStatus)
            ? (event.done_at ?? Date.now())
            : null;
        } else if (patch.done !== undefined) {
          if (patch.done) {
            nextDoneAt = event.done_at ?? Date.now();
            if (isDatedKind && !isSettledTrackerEventStatus(nextEventStatus)) {
              nextEventStatus =
                event.kind === "assessment" ? "submitted" : "completed";
            }
          } else {
            nextDoneAt = null;
            if (isDatedKind) nextEventStatus = "open";
          }
        }
        sql(
          `UPDATE tracker_events
           SET title = ?, body = ?, due_at = ?, due_at_precision = ?, place = ?,
               done_at = ?, event_status = ?, edited_at = ?, previous_due_at = ?, rescheduled_at = ?
           WHERE id = ?`,
        ).run(
          patch.title ?? event.title,
          patch.body === undefined ? event.body : patch.body,
          nextDueAt,
          nextDueAtPrecision,
          patch.place === undefined ? event.place : patch.place,
          nextDoneAt,
          nextEventStatus,
          nextEditedAt,
          nextPreviousDueAt,
          nextRescheduledAt,
          patch.id,
        );
        invalidateEmployerFitsForJobs([event.job_id]);
        changed([event.job_id]);
        return { ...toEvent(getEvent(patch.id)!), ...change.finish() };
      });
    },

    deleteEvent(id: number) {
      return store.transaction(() => {
        const event = getEvent(id);
        if (!event || event.kind === "status")
          return { deleted: false, undoId: null, undoCount: 0 };
        const change = undo.begin();
        change.capture({ table: "tracker_events", id });
        sql("DELETE FROM tracker_events WHERE id = ?").run(id);
        if (
          event.kind === "reply" ||
          event.kind === "interview" ||
          event.kind === "assessment"
        )
          settleStatusOfDeletedEvent(change, event);
        invalidateEmployerFitsForJobs([event.job_id]);
        changed([event.job_id]);
        return { deleted: true, ...change.finish() };
      });
    },

    setTags(
      ids: readonly number[],
      add: readonly string[],
      remove: readonly string[],
    ) {
      return store.transaction(() => {
        const json = JSON.stringify(ids);
        const change = undo.begin();
        for (const job_id of new Set(ids))
          for (const tag of new Set([...add, ...remove]))
            change.capture({ table: "tracker_tags", job_id, tag });
        let changes = 0;
        for (const tag of add)
          changes += Number(
            sql(
              `INSERT OR IGNORE INTO tracker_tags (tag, job_id)
               SELECT ?, job_id FROM tracker WHERE job_id IN (SELECT value FROM json_each(?))`,
            ).run(tag, json).changes,
          );
        for (const tag of remove)
          changes += Number(
            sql(
              "DELETE FROM tracker_tags WHERE tag = ? AND job_id IN (SELECT value FROM json_each(?))",
            ).run(tag, json).changes,
          );
        if (changes > 0) changed([...ids]);
        return { changed: changes, ...change.finish() };
      });
    },

    tags() {
      return {
        tags: sql(
          "SELECT tag, count(*) AS count FROM tracker_tags GROUP BY tag ORDER BY tag",
        ).all() as { tag: string; count: number }[],
      };
    },

    views(): { views: TrackerView[] } {
      return {
        views: (
          sql("SELECT * FROM tracker_views ORDER BY name").all() as {
            id: number;
            name: string;
            filter_json: string;
            sort: TrackerSort;
          }[]
        ).map((row) => ({
          id: row.id,
          name: row.name,
          filter: TrackerFilterSchema.parse(JSON.parse(row.filter_json)),
          sort: row.sort,
        })),
      };
    },

    saveView(name: string, filter: TrackerFilterInput, sort: TrackerSort) {
      const normalized = TrackerFilterSchema.parse(filter);
      return store.transaction(() => {
        const change = undo.begin();
        const existing = this.views().views.find((view) => view.name === name);
        if (existing)
          change.capture({ table: "tracker_views", id: existing.id });
        sql(`INSERT INTO tracker_views (name, filter_json, sort) VALUES (?, ?, ?)
          ON CONFLICT (name) DO UPDATE SET filter_json = excluded.filter_json, sort = excluded.sort`).run(
          name,
          JSON.stringify(normalized),
          sort,
        );
        const view = this.views().views.find((view) => view.name === name)!;
        if (!existing)
          change.capture({ table: "tracker_views", id: view.id }, null);
        const result = { ...view, ...change.finish() };
        changed([]);
        return result;
      });
    },

    deleteView(id: number) {
      return store.transaction(() => {
        const change = undo.begin();
        change.capture({ table: "tracker_views", id });
        const deleted =
          Number(
            sql("DELETE FROM tracker_views WHERE id = ?").run(id).changes,
          ) > 0;
        const result = { deleted, ...change.finish() };
        if (deleted) changed([]);
        return result;
      });
    },

    replyCheckStatus(): ReplyCheckState {
      return readReplyCheckState(store);
    },

    saveReplyCheckStatus(state: ReplyCheckState): ReplyCheckState {
      return saveReplyCheckState(store, state);
    },

    eligibleApplicationsForReplyCheck(jobIds?: readonly number[]) {
      return eligibleApplicationsForReplyCheck(store, jobIds);
    },

    replyCheckMemory() {
      return readReplyCheckMemory(store);
    },

    saveReplyCheckMemory(input: {
      mailboxUrl: string | null;
      fullCheckStartedAt: string | null;
    }): void {
      saveReplyCheckMemory(store, input);
    },

    isReplyMessageProcessed(
      finding: ReplyFingerprintInput,
      timeZone?: string,
      source: TrackerReplySource = "mailbox",
    ) {
      return isReplyMessageProcessed(store, finding, timeZone, source);
    },

    /** What a mailbox check found for sent applications' receipt emails. */
    recordMailboxReceipts(
      input: Parameters<typeof recordMailboxReceipts>[1],
    ): number {
      return recordMailboxReceipts(store, input);
    },

    recordAmbiguousReplies(input: {
      items: readonly ReplyCheckAmbiguous[];
      timeZone?: string;
      now?: number;
    }) {
      return recordAmbiguousReplies(store, input);
    },

    /** Assigns an unattributed reply to one of its roles (with Undo), or dismisses it (jobId null). */
    resolvePossibleMatch(
      id: number,
      jobId: number | null,
      options?: number | { now?: number; keepCurrentStatus?: boolean },
    ) {
      const normalized =
        typeof options === "number" ? { now: options } : (options ?? {});
      return resolvePossibleMatch(
        store,
        undo,
        { invalidateEmployerFitsForJobs, changed },
        {
          id,
          jobId,
          ...(normalized.now === undefined ? {} : { now: normalized.now }),
          ...(normalized.keepCurrentStatus === undefined
            ? {}
            : { keepCurrentStatus: normalized.keepCurrentStatus }),
        },
      );
    },

    reviewReplyChanges(through: number): ReplyCheckState {
      return reviewReplyChanges(store, through);
    },

    applyReplyFindings(input: {
      findings: readonly ReplyCheckFinding[];
      automatic?: boolean;
      now?: number;
      timeZone?: string;
      /** "board" for a signed-in job board's application statuses; default "mailbox". */
      source?: TrackerReplySource;
    }) {
      return applyReplyFindings(
        store,
        undo,
        { invalidateEmployerFitsForJobs, changed },
        input,
      );
    },
  };
}
