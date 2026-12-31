import type {
  ReplyCheckFinding,
  TrackerEventAtPrecision,
  TrackerEventStatus,
  TrackerReplySource,
} from "@nestor/contracts";
import type { createRowUndo } from "../../shared/row-undo";
import type { JobStore } from "../../shared/store";
import type { replyEventTime } from "./reply-times";
import type { StoredEventRow } from "./stored-events";

type ReplyEventTime = ReturnType<typeof replyEventTime>;

/**
 * A finding the person attributed to a role: its fingerprint and arrival
 * were computed when the check found it, and the person's choice applies
 * even when the message was earlier dismissed for that role.
 */
type AssignedFinding = Omit<ReplyCheckFinding, "messageRef"> & {
  messageRef?: undefined;
  assigned: { fingerprint: string; arrival: ReplyEventTime };
};

export type AppliedFinding =
  | (ReplyCheckFinding & { assigned?: undefined })
  | AssignedFinding;

/** One check being recorded: what every finding in it shares. */
export interface ReplyRecording {
  store: JobStore;
  change: ReturnType<ReturnType<typeof createRowUndo>["begin"]>;
  source: TrackerReplySource;
  now: number;
  timeZone: string | undefined;
  counts: { added: number; updated: number };
}

/** A finding with the times and fingerprint every write about it uses. */
export interface ReadFinding {
  finding: AppliedFinding;
  fingerprint: string;
  arrival: ReplyEventTime;
  dueAtMs: number | null;
}

/** Removes unattributed replies a later recording or the person settled. */
export function forgetPossibleMatches(
  store: JobStore,
  ids: readonly number[],
): void {
  if (!ids.length) return;
  const list = JSON.stringify([...new Set(ids)]);
  store
    .sql(
      "DELETE FROM tracker_reply_candidates WHERE message_index IN (SELECT value FROM json_each(?))",
    )
    .run(list);
  store
    .sql(
      "DELETE FROM tracker_reply_ambiguous WHERE id IN (SELECT value FROM json_each(?))",
    )
    .run(list);
}

/** The tracker events a check writes, and the interviews it can still move. */
export function createFindingEvents({
  store,
  change,
  source,
  now,
  counts,
}: ReplyRecording) {
  const { sql } = store;

  const recordDedupe = (
    fingerprint: string,
    jobId: number,
    eventId: number | null,
    kind: string,
  ) => {
    // Undo reverts the tracker, not the fact that this message has been
    // processed. A later automatic check must not reapply a dismissed update.
    // A role the person chose replaces an earlier dismissal for it.
    sql(
      `INSERT INTO tracker_reply_dedupe (fingerprint, job_id, event_id, kind, recorded_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (fingerprint) DO UPDATE SET
         job_id = excluded.job_id, event_id = excluded.event_id,
         kind = excluded.kind, recorded_at = excluded.recorded_at`,
    ).run(fingerprint, jobId, eventId, kind, now);
    // Once a message is recorded for a role, it no longer awaits one.
    forgetPossibleMatches(
      store,
      (
        sql(
          "SELECT message_index FROM tracker_reply_candidates WHERE fingerprint = ?",
        ).all(fingerprint) as { message_index: number }[]
      ).map((row) => row.message_index),
    );
  };

  const insertEvent = (params: {
    jobId: number;
    kind: "reply" | "interview" | "assessment" | "reminder";
    at: number;
    atPrecision: TrackerEventAtPrecision | null;
    title: string;
    body: string | null;
    dueAt: number | null;
    doneAt?: number | null;
    eventStatus?: TrackerEventStatus | null;
    place: string | null;
    fingerprint: string;
  }): number => {
    const id = Number(
      sql(
        `INSERT INTO tracker_events (
           job_id, kind, at, at_precision, title, body, due_at, done_at,
           event_status, place, source, reply_source, message_fingerprint
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'mailbox', ?, ?)`,
      ).run(
        params.jobId,
        params.kind,
        params.at,
        params.atPrecision,
        params.title,
        params.body,
        params.dueAt,
        params.doneAt ?? null,
        params.eventStatus ?? null,
        params.place,
        source,
        params.fingerprint,
      ).lastInsertRowid,
    );
    change.capture({ table: "tracker_events", id }, null);
    counts.added += 1;
    return id;
  };

  // Interviews recorded (or found already processed) earlier in this batch,
  // by the finding key the reader gave them. A later message in the same
  // check can reschedule or cancel them before they were ever persisted.
  const interviewByFindingKey = new Map<
    string,
    { jobId: number; eventId: number }
  >();
  const openInterview = (id: number, jobId: number) =>
    sql(
      `SELECT * FROM tracker_events
       WHERE id = ? AND job_id = ? AND kind = 'interview' AND done_at IS NULL`,
    ).get(id, jobId) as StoredEventRow | undefined;
  const interviewForKey = (key: string | null | undefined, jobId: number) => {
    const entry = key ? interviewByFindingKey.get(key.trim()) : undefined;
    return entry && entry.jobId === jobId ? entry.eventId : null;
  };
  const rememberKey = (finding: AppliedFinding, eventId: number | null) => {
    if (finding.key && eventId !== null) {
      interviewByFindingKey.set(finding.key.trim(), {
        jobId: finding.jobId,
        eventId,
      });
    }
  };

  const insertMailboxEvent = (
    finding: AppliedFinding,
    fingerprint: string,
    params: {
      kind: "reply" | "interview";
      at: number;
      atPrecision: TrackerEventAtPrecision | null;
      dueAt: number | null;
      place: string | null;
    },
  ): number => {
    const insertedId = Number(
      sql(
        `INSERT INTO tracker_events (
           job_id, kind, at, at_precision, title, body, due_at, place, source,
           reply_source, message_fingerprint
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'mailbox', ?, ?)`,
      ).run(
        finding.jobId,
        params.kind,
        params.at,
        params.atPrecision,
        finding.title,
        finding.summary,
        params.dueAt,
        params.place,
        source,
        fingerprint,
      ).lastInsertRowid,
    );
    recordDedupe(fingerprint, finding.jobId, insertedId, finding.outcome);
    change.capture({ table: "tracker_events", id: insertedId }, null);
    counts.added += 1;
    return insertedId;
  };

  return {
    recordDedupe,
    insertEvent,
    openInterview,
    interviewForKey,
    rememberKey,
    insertMailboxEvent,
  };
}

export type FindingEvents = ReturnType<typeof createFindingEvents>;
