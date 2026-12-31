import {
  TRACKER_STATUS_LABEL,
  type ReplyCheckOutcome,
  type TrackerReplySource,
  type TrackerStatus,
} from "@nestor/contracts";
import { randomUUID } from "node:crypto";
import type {
  FindingEvents,
  ReadFinding,
  ReplyRecording,
} from "./finding-events";
import { dayInZone } from "./reply-times";
import { trackerStatusSource, type StoredTrackerRow } from "./stored-events";

/** The status each kind of reply stands for. */
export const OUTCOME_TARGET_STATUS: Record<ReplyCheckOutcome, TrackerStatus> = {
  replied: "replied",
  assessment: "assessment",
  assessment_completed: "assessment",
  interview: "interview",
  interview_rescheduled: "interview",
  offer: "offer",
  rejected: "rejected",
};

export type FindingTrackerRow = StoredTrackerRow & {
  status_reply_source: TrackerReplySource | null;
};

/** Cancels the interviews the reader named. */
export function cancelInterviews(
  { store, change, counts }: ReplyRecording,
  { interviewForKey }: FindingEvents,
  { finding, arrival }: ReadFinding,
): void {
  const { sql } = store;
  const eventAtMs = arrival.at;
  // Only the specific events identified by the reader, whether persisted
  // before this check or recorded earlier in it. Other rounds at the same
  // employer and appointments edited by the person stay intact.
  const cancelIds = new Set(finding.cancelEventIds);
  for (const key of finding.cancelFindingKeys ?? []) {
    const id = interviewForKey(key, finding.jobId);
    if (id !== null) cancelIds.add(id);
  }
  for (const id of cancelIds) {
    const open = sql(
      `SELECT id FROM tracker_events
       WHERE id = ? AND job_id = ? AND kind = 'interview' AND done_at IS NULL
         AND source = 'mailbox' AND edited_at IS NULL`,
    ).get(id, finding.jobId);
    if (!open) continue;
    change.capture({ table: "tracker_events", id });
    sql(
      "UPDATE tracker_events SET done_at = ?, event_status = 'cancelled' WHERE id = ?",
    ).run(eventAtMs, id);
    counts.updated += 1;
  }
}

/** Moves the application to the status the reply stands for. Returns its status after. */
export function moveStatus(
  { store, change, source, timeZone }: ReplyRecording,
  row: FindingTrackerRow,
  { finding, fingerprint, arrival }: ReadFinding,
): TrackerStatus {
  const { sql } = store;
  const { at: eventAtMs, precision: atPrecision } = arrival;
  const targetStatus = OUTCOME_TARGET_STATUS[finding.outcome];
  const statusBefore: TrackerStatus = row.status;
  let statusAfter: TrackerStatus = statusBefore;
  // The model determines progression. Preserve personal withdrawals and
  // newer manual changes, including edits made while a check was running.
  // A message known only by its day is newer than a manual change only
  // from a later day; with an unknown time the manual change stays.
  const newerThanManualChange =
    row.manual_status_at === null ||
    (atPrecision === null
      ? eventAtMs > row.manual_status_at
      : arrival.day !== null &&
        arrival.day > dayInZone(row.manual_status_at, timeZone));
  // Concurrent readers can independently establish the same status. Give
  // each source its own version so either one can be undone first.
  const independentSource =
    row.status_source === "mailbox" &&
    trackerStatusSource(row.status_source, row.status_reply_source) !== source;
  if (
    row.status !== "withdrawn" &&
    newerThanManualChange &&
    finding.stageChange !== "keep" &&
    !finding.keepCurrentStatus &&
    (row.status !== targetStatus || independentSource)
  ) {
    change.capture({ table: "tracker", job_id: finding.jobId });
    // An earlier check's recording time is not the time of this outcome.
    // Store the date and precision together, just as on the reply itself.
    const shouldUnarchive =
      row.archived_at !== null && targetStatus !== "rejected";
    sql(
      `UPDATE tracker
       SET status = ?, status_at = ?, status_change_id = ?,
           status_source = 'mailbox', status_reply_source = ?, archived_at = ?
       WHERE job_id = ?`,
    ).run(
      targetStatus,
      eventAtMs,
      randomUUID(),
      source,
      shouldUnarchive ? null : row.archived_at,
      finding.jobId,
    );
    const statusEventId = Number(
      sql(
        `INSERT INTO tracker_events (
           job_id, kind, at, at_precision, title, source, reply_source,
           message_fingerprint
         ) VALUES (?, 'status', ?, ?, ?, 'mailbox', ?, ?)`,
      ).run(
        finding.jobId,
        eventAtMs,
        atPrecision,
        TRACKER_STATUS_LABEL[targetStatus],
        source,
        fingerprint,
      ).lastInsertRowid,
    );
    change.capture({ table: "tracker_events", id: statusEventId }, null);
    statusAfter = targetStatus;
  }
  return statusAfter;
}
