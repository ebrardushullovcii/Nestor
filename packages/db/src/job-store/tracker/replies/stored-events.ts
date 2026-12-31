import type {
  TrackerEvent,
  TrackerEventAtPrecision,
  TrackerEventDuePrecision,
  TrackerEventSource,
  TrackerEventStatus,
  TrackerReplySource,
  TrackerStatus,
  TrackerStatusSource,
} from "@nestor/contracts";
import { toIso } from "../../shared/to-iso";

/** Automatic rows keep 'mailbox' in the original column; this names the check. */
function trackerEventSource(
  source: "manual" | "mailbox",
  replySource: TrackerReplySource | null | undefined,
): TrackerEventSource {
  return source === "mailbox" && replySource === "board" ? "board" : source;
}

export function trackerStatusSource(
  source: "apply" | "manual" | "mailbox",
  replySource: TrackerReplySource | null | undefined,
): TrackerStatusSource {
  return source === "mailbox" && replySource === "board" ? "board" : source;
}

export type StoredTrackerRow = {
  job_id: number;
  title: string;
  company: string;
  status: TrackerStatus;
  status_at: number;
  status_source: "apply" | "manual" | "mailbox";
  manual_status_at: number | null;
  archived_at: number | null;
};

// Before precision was stored, a missing arrival defaulted to the check
// time. Match the original receipt by fingerprint, since the reply and its
// status event share it but only one of them is named by dedupe.event_id.
// Derive this only on reads so the stored rows still match old Undo snapshots.
export const EVENT_PRECISION = `CASE
  WHEN e.at_precision IS NULL AND e.reply_source IS NULL AND e.source = 'mailbox'
    AND EXISTS (
      SELECT 1 FROM tracker_reply_dedupe d
      WHERE d.fingerprint = e.message_fingerprint AND d.job_id = e.job_id
        AND d.recorded_at = e.at
    ) THEN 'unknown'
  ELSE e.at_precision END`;

export const TRACKER_EVENT_COLUMNS = `e.id, e.job_id, e.kind, e.at, e.title, e.body,
  e.due_at, e.done_at, e.place, e.source, e.edited_at, e.reply_source,
  e.due_at_precision, e.previous_due_at, e.rescheduled_at, e.event_status,
  ${EVENT_PRECISION} AS at_precision`;

// A single check may have changed a job's stage more than once at the same
// instant. The last matching status event is the one that set this row.
export const TRACKER_STATUS_PRECISION = `CASE WHEN t.status_source = 'mailbox' THEN (
  SELECT ${EVENT_PRECISION} FROM tracker_events e
  WHERE e.job_id = t.job_id AND e.at = t.status_at AND e.kind = 'status'
    AND e.source = t.status_source AND e.reply_source IS t.status_reply_source
  ORDER BY e.id DESC LIMIT 1
) END AS status_at_precision`;

export type StoredEventRow = {
  id: number;
  job_id: number;
  kind: TrackerEvent["kind"];
  at: number;
  title: string;
  body: string | null;
  due_at: number | null;
  done_at: number | null;
  place: string | null;
  source: "manual" | "mailbox";
  edited_at: number | null;
  at_precision: TrackerEventAtPrecision | null;
  reply_source: TrackerReplySource | null;
  due_at_precision: TrackerEventDuePrecision | null;
  previous_due_at: number | null;
  rescheduled_at: number | null;
  event_status: TrackerEventStatus | null;
};

export function toStoredTrackerEvent(row: StoredEventRow): TrackerEvent {
  return {
    id: row.id,
    kind: row.kind,
    at: toIso(row.at),
    title: row.title,
    body: row.body,
    dueAt: row.due_at === null ? null : toIso(row.due_at),
    doneAt: row.done_at === null ? null : toIso(row.done_at),
    place: row.place,
    source: trackerEventSource(row.source, row.reply_source),
    ...(row.edited_at !== null ? { editedAt: toIso(row.edited_at) } : {}),
    ...(row.at_precision ? { atPrecision: row.at_precision } : {}),
    ...(row.due_at_precision ? { dueAtPrecision: row.due_at_precision } : {}),
    ...(row.previous_due_at !== null
      ? { previousDueAt: toIso(row.previous_due_at) }
      : {}),
    ...(row.rescheduled_at !== null
      ? { rescheduledAt: toIso(row.rescheduled_at) }
      : {}),
    ...(row.event_status ? { eventStatus: row.event_status } : {}),
  };
}
