import {
  emptyApplicationStatusCounts,
  type ApplicationLane,
  type ApplicationLaneStatus,
  type ApplicationReason,
  type ApplicationStatusCounts,
} from "@nestor/contracts";
import {
  applicationSendReviews,
  ledgerConfirmsSend,
  type SendReview,
} from "../sends/records/application-send-review";
import type { Statements } from "../shared/statements";
import {
  LEDGER_REVIEWS_APPLICATION,
  APPLICATION_STATUS_VIEW,
  UNSENT_UNARCHIVED_STATUS,
  applicationIsLiveInLane,
  type StatusRecord,
  toStatus,
} from "./status";

/** The status of each of these jobs' applications; jobs without one are left out. */
export function readApplicationStatuses(
  sql: Statements,
  jobIds: readonly number[],
): Map<number, ApplicationLaneStatus> {
  const statuses = new Map<number, ApplicationLaneStatus>();
  if (!jobIds.length) return statuses;
  for (const record of sql(
    `SELECT s.job_id, s.application_id, s.reason, s.archived
     FROM ${APPLICATION_STATUS_VIEW} s
     WHERE s.job_id IN (SELECT value FROM json_each(?))`,
  ).all(JSON.stringify(jobIds)) as unknown as StatusRecord[])
    statuses.set(record.job_id, toStatus(record));
  return statuses;
}

/** A tracker status (alias column) that is not yet a sent stage. */
const UNSENT_TRACKER_STATUS = "('applying', 'not_sent')";

const confirmedByLedger = new WeakMap<
  ReadonlyMap<number, SendReview>,
  readonly number[]
>();

/**
 * The applications whose confirmed send only the ledger holds, by the
 * ledger's own review: the same answer `_send_review` gives the rule.
 */
function applicationsTheLedgerConfirms(sql: Statements): readonly number[] {
  const reviews = applicationSendReviews(sql);
  let ids = confirmedByLedger.get(reviews);
  if (!ids) {
    ids = [...reviews.values()]
      .filter(ledgerConfirmsSend)
      .map((review) => review.id);
    confirmedByLedger.set(reviews, ids);
  }
  return ids;
}

/**
 * Every sent application, archived ones included: the "sent in all" Home
 * and the sidebar both show. Counted from the tracker's status index, plus
 * the sends the rule calls sent while the tracker row has not moved on: a
 * confirmed send on the row (an import from an earlier workspace can leave
 * one), and one that only the ledger holds yet.
 */
export function countSentInAll(sql: Statements): number {
  const { n } = sql(
    `SELECT
       (SELECT COUNT(*) FROM tracker WHERE status NOT IN ${UNSENT_TRACKER_STATUS})
       + (SELECT COUNT(*) FROM applications a JOIN tracker t ON t.job_id = a.job_id
          WHERE a.state = 'submitted' AND t.status IN ${UNSENT_TRACKER_STATUS}) AS n`,
  ).get() as { n: number };
  const confirmed = applicationsTheLedgerConfirms(sql);
  if (!confirmed.length) return n;
  return (
    n +
    (
      sql(
        `SELECT COUNT(*) AS n FROM applications a JOIN tracker t ON t.job_id = a.job_id
         WHERE a.id IN (SELECT value FROM json_each(?))
           AND ${LEDGER_REVIEWS_APPLICATION} AND t.status IN ${UNSENT_TRACKER_STATUS}`,
      ).get(JSON.stringify(confirmed)) as { n: number }
    ).n
  );
}

/**
 * How many applications stand in each lane, and for each reason, read once.
 * Each number is named by what it counts and is the size of a list a screen
 * can open: `lanes.unconfirmed` is the Unconfirmed filter's rows,
 * `lanes.ready` the Ready ones, and so on.
 *
 * Sent applications are counted from the tracker's own stage counters, so
 * only unsent, unarchived rows are worked out: the read stays as fast with
 * thousands of sent or archived applications as with ten.
 */
export function readApplicationLaneCounts(
  sql: Statements,
): Omit<ApplicationStatusCounts, "sentInAll"> {
  const empty = emptyApplicationStatusCounts();
  const counts = {
    lanes: empty.lanes,
    reasons: empty.reasons,
    archived: empty.archived,
  };
  const { sent, archived } = sql(
    `SELECT
       (SELECT COALESCE(SUM(n), 0) FROM tracker_counts
        WHERE status NOT IN ${UNSENT_TRACKER_STATUS}) AS sent,
       (SELECT COUNT(*) FROM tracker WHERE archived_at IS NOT NULL) AS archived`,
  ).get() as { sent: number; archived: number };
  counts.lanes.sent = sent;
  counts.archived = archived;
  if (sent) counts.reasons.sent = sent;
  for (const row of sql(
    `SELECT s.reason, COUNT(*) AS n FROM ${APPLICATION_STATUS_VIEW} s
     WHERE ${UNSENT_UNARCHIVED_STATUS}
     GROUP BY s.reason`,
  ).all() as unknown as { reason: ApplicationReason; n: number }[]) {
    const { lane } = toStatus({ reason: row.reason, archived: 0 });
    counts.lanes[lane] += row.n;
    counts.reasons[row.reason] = (counts.reasons[row.reason] ?? 0) + row.n;
  }
  return counts;
}

/** Every count of applications by status: the lanes, and "sent in all". */
export function readApplicationStatusCounts(
  sql: Statements,
): ApplicationStatusCounts {
  return { ...readApplicationLaneCounts(sql), sentInAll: countSentInAll(sql) };
}

/**
 * The filled forms to send and the sends only the person can settle: the two
 * lanes Needs you lists beside its cards, counted by the same test its two
 * lists read (`applicationIsLiveInLane`).
 */
export function countApplicationActions(sql: Statements): {
  ready: number;
  unconfirmed: number;
} {
  return sql(
    `SELECT
       (SELECT COUNT(*) FROM applications a WHERE ${applicationIsLiveInLane("ready")}) AS ready,
       (SELECT COUNT(*) FROM applications a WHERE ${applicationIsLiveInLane("unconfirmed")}) AS unconfirmed`,
  ).get() as { ready: number; unconfirmed: number };
}

/** The jobs whose application is in one of these lanes, archived ones left out. */
export function jobIdsInLanes(
  sql: Statements,
  lanes: readonly ApplicationLane[],
): number[] {
  if (!lanes.length) return [];
  return (
    sql(
      `SELECT s.job_id FROM ${APPLICATION_STATUS_VIEW} s
       WHERE s.archived = 0 AND s.lane IN (SELECT value FROM json_each(?))
       ORDER BY s.job_id`,
    ).all(JSON.stringify(lanes)) as { job_id: number }[]
  ).map((row) => row.job_id);
}
