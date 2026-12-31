import {
  TRACKER_STATUS_LABEL,
  type ReplyCheckFinding,
  type ReplyCheckOutcome,
  type ReplyCheckUpdateSummary,
  type TrackerEventAtPrecision,
  type TrackerEventStatus,
  type TrackerReplySource,
  type TrackerStatus,
} from "@nestor/contracts";
import { randomUUID } from "node:crypto";

import type { createRowUndo } from "../../shared/row-undo";

import type { JobStore } from "../../shared/store";

import { dayInZone, replyEventTime, parseTimestamp } from "./reply-times";
import {
  replyFindingFingerprint,
  processedReplyRecord,
} from "./reply-fingerprints";
import {
  trackerStatusSource,
  type StoredTrackerRow,
  type StoredEventRow,
} from "./stored-events";

export interface ApplyReplyFindingsResult {
  updatedApplications: number;
  addedEvents: number;
  updatedEvents: number;
  updates: ReplyCheckUpdateSummary[];
  undoId: number | null;
  undoCount: number;
}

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

type AppliedFinding =
  | (ReplyCheckFinding & { assigned?: undefined })
  | AssignedFinding;

export type ReplyStoreDeps = {
  invalidateEmployerFitsForJobs: (jobIds: readonly number[]) => void;
  changed: (ids: number[] | null) => void;
};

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

export function applyReplyFindings(
  store: JobStore,
  undo: ReturnType<typeof createRowUndo>,
  deps: ReplyStoreDeps,
  input: {
    findings: readonly AppliedFinding[];
    automatic?: boolean;
    now?: number;
    /** The person's time zone, for the day a message arrived. */
    timeZone?: string;
    /**
     * Which check reported the findings: the signed-in mailbox (default), or
     * the application statuses a signed-in job board showed. Board findings
     * are recorded as such and deduplicated on the role and outcome.
     */
    source?: TrackerReplySource;
  },
): ApplyReplyFindingsResult {
  const { sql } = store;
  const now = input.now ?? Date.now();
  const source: TrackerReplySource = input.source ?? "mailbox";
  return store.transaction(() => {
    const change = undo.begin();
    const updatesByJob = new Map<number, ReplyCheckUpdateSummary>();
    const assignedJobIds = new Set<number>();
    let addedEvents = 0;
    let updatedEvents = 0;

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
      addedEvents += 1;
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
      addedEvents += 1;
      return insertedId;
    };

    for (const finding of input.findings) {
      const row = sql(
        `SELECT t.job_id, j.title, j.company, t.status, t.status_at,
                t.status_source, t.status_reply_source, t.manual_status_at, t.archived_at
         FROM tracker t
         JOIN jobs j ON j.id = t.job_id
         WHERE t.job_id = ?`,
      ).get(finding.jobId) as
        | (StoredTrackerRow & {
            status_reply_source: TrackerReplySource | null;
          })
        | undefined;
      if (!row || row.status === "applying" || row.status === "not_sent") {
        continue;
      }

      const fingerprint = finding.assigned
        ? finding.assigned.fingerprint
        : replyFindingFingerprint(finding, input.timeZone, source);
      const processed = finding.assigned
        ? undefined
        : processedReplyRecord(store, finding, input.timeZone, source);
      if (processed) {
        // This transaction can already see earlier inserts in this batch.
        // Keep each reference to the same invite available to later moves
        // and cancellations, even when it came from a repeated message.
        if (
          processed.event_id !== null &&
          openInterview(processed.event_id, finding.jobId)
        ) {
          rememberKey(finding, processed.event_id);
        }
        continue;
      }

      const dueAtMs = parseTimestamp(finding.dueAt);
      // A message whose time the mailbox did not show keeps only what is
      // known about it, never the moment this check ran as its arrival.
      const arrival = finding.assigned
        ? finding.assigned.arrival
        : replyEventTime(finding, input.timeZone, now);
      const eventAtMs = arrival.at;
      const atPrecision = arrival.precision;

      const createdTitles: string[] = [];

      if (finding.outcome === "interview_rescheduled") {
        const targetId =
          finding.rescheduleEventId ??
          interviewForKey(finding.rescheduleFindingKey, finding.jobId);
        const target =
          targetId !== null
            ? openInterview(targetId, finding.jobId)
            : undefined;

        if (
          target &&
          target.source === "mailbox" &&
          target.edited_at === null &&
          dueAtMs !== null
        ) {
          // Update the unedited mailbox interview in place so Coming up shows only the new time.
          const timeMoved = target.due_at !== null && target.due_at !== dueAtMs;
          const nextPreviousDueAt = timeMoved
            ? target.due_at
            : target.previous_due_at;
          const nextRescheduledAt = timeMoved
            ? eventAtMs
            : target.rescheduled_at;
          change.capture({ table: "tracker_events", id: target.id });
          sql(
            `UPDATE tracker_events
             SET title = ?, body = ?, due_at = ?, place = ?, reply_source = ?,
                 previous_due_at = ?, rescheduled_at = ?
             WHERE id = ?`,
          ).run(
            finding.title,
            finding.summary ?? target.body,
            dueAtMs,
            finding.place ?? target.place,
            source,
            nextPreviousDueAt,
            nextRescheduledAt,
            target.id,
          );
          updatedEvents += 1;
          createdTitles.push(finding.title);

          // Record a concise reply entry so the reschedule history is visible and counted.
          recordDedupe(fingerprint, finding.jobId, target.id, finding.outcome);
          insertEvent({
            jobId: finding.jobId,
            kind: "reply",
            at: eventAtMs,
            atPrecision,
            title: finding.title,
            body: finding.summary,
            dueAt: null,
            place: null,
            fingerprint,
          });
          rememberKey(finding, target.id);
        } else if (target) {
          // Preserve manual or manually edited interview; log the reschedule notice as a reply.
          insertMailboxEvent(finding, fingerprint, {
            kind: "reply",
            at: eventAtMs,
            atPrecision,
            dueAt: null,
            place: null,
          });
          createdTitles.push(finding.title);
          rememberKey(finding, target.id);
        } else if (dueAtMs !== null) {
          const insertedId = insertMailboxEvent(finding, fingerprint, {
            kind: "interview",
            at: eventAtMs,
            atPrecision,
            dueAt: dueAtMs,
            place: finding.place,
          });
          createdTitles.push(finding.title);
          rememberKey(finding, insertedId);
        } else {
          insertMailboxEvent(finding, fingerprint, {
            kind: "reply",
            at: eventAtMs,
            atPrecision,
            dueAt: null,
            place: null,
          });
          createdTitles.push(finding.title);
        }
      } else if (finding.outcome === "interview") {
        const insertedId = insertMailboxEvent(finding, fingerprint, {
          kind: dueAtMs !== null ? "interview" : "reply",
          at: eventAtMs,
          atPrecision,
          dueAt: dueAtMs,
          place: dueAtMs !== null ? finding.place : null,
        });
        createdTitles.push(finding.title);
        if (dueAtMs !== null) rememberKey(finding, insertedId);
      } else if (finding.outcome === "assessment_completed") {
        // An explicit round never falls through to a different open round.
        const round = finding.completeEventId ?? null;
        const openAssessments = sql(
          `SELECT id, body FROM tracker_events
           WHERE job_id = ? AND kind = 'assessment' AND done_at IS NULL
             AND (event_status IS NULL OR event_status IN ('open','in_progress'))
             AND (? IS NULL OR id = ?)
           LIMIT 2`,
        ).all(finding.jobId, round, round) as Pick<
          StoredEventRow,
          "id" | "body"
        >[];
        const openAssessment =
          openAssessments.length === 1 ? openAssessments[0] : undefined;
        if (openAssessment) {
          change.capture({ table: "tracker_events", id: openAssessment.id });
          const nextBody =
            openAssessment.body?.trim() || finding.summary?.trim() || null;
          sql(
            `UPDATE tracker_events
             SET done_at = ?, event_status = 'submitted', body = ?
             WHERE id = ?`,
          ).run(eventAtMs, nextBody, openAssessment.id);
          updatedEvents += 1;
          recordDedupe(
            fingerprint,
            finding.jobId,
            openAssessment.id,
            finding.outcome,
          );
          createdTitles.push(finding.title);
        } else if (round !== null || openAssessments.length > 1) {
          // A stale or ambiguous round still has a message worth recording.
          insertMailboxEvent(finding, fingerprint, {
            kind: "reply",
            at: eventAtMs,
            atPrecision,
            dueAt: null,
            place: null,
          });
          createdTitles.push(finding.title);
        } else {
          const insertedId = insertEvent({
            jobId: finding.jobId,
            kind: "assessment",
            at: eventAtMs,
            atPrecision,
            title: finding.title,
            body: finding.summary,
            dueAt: null,
            doneAt: eventAtMs,
            eventStatus: "submitted",
            place: finding.place,
            fingerprint,
          });
          recordDedupe(fingerprint, finding.jobId, insertedId, finding.outcome);
          createdTitles.push(finding.title);
        }
      } else {
        // replied | assessment | offer | rejected
        insertMailboxEvent(finding, fingerprint, {
          kind: "reply",
          at: eventAtMs,
          atPrecision,
          dueAt: null,
          place: null,
        });
        createdTitles.push(finding.title);

        if (
          dueAtMs !== null &&
          (finding.outcome === "assessment" ||
            finding.outcome === "offer" ||
            finding.outcome === "replied")
        ) {
          insertEvent({
            jobId: finding.jobId,
            kind: finding.outcome === "assessment" ? "assessment" : "reminder",
            at: eventAtMs,
            atPrecision,
            title: finding.title,
            body: null,
            dueAt: dueAtMs,
            place: finding.outcome === "assessment" ? finding.place : null,
            fingerprint,
          });
        }
      }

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
        updatedEvents += 1;
      }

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
            arrival.day > dayInZone(row.manual_status_at, input.timeZone));
      // Concurrent readers can independently establish the same status. Give
      // each source its own version so either one can be undone first.
      const independentSource =
        row.status_source === "mailbox" &&
        trackerStatusSource(row.status_source, row.status_reply_source) !==
          source;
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

      if (finding.assigned) {
        assignedJobIds.add(finding.jobId);
      }
      const existingSummary = updatesByJob.get(finding.jobId);
      if (existingSummary) {
        existingSummary.statusAfter = statusAfter;
        existingSummary.statusChanged =
          existingSummary.statusBefore !== statusAfter;
        existingSummary.outcome = finding.outcome;
        existingSummary.eventTitles.push(...createdTitles);
      } else {
        updatesByJob.set(finding.jobId, {
          jobId: finding.jobId,
          company: row.company,
          title: row.title,
          outcome: finding.outcome,
          statusBefore,
          statusAfter,
          statusChanged: statusBefore !== statusAfter,
          eventTitles: createdTitles,
        });
      }
    }

    const receipt = change.finish();
    if (receipt.undoId !== null) {
      const record = sql(
        `INSERT INTO tracker_reply_changes
         (undo_id, job_id, status_before, status_after, outcome, automatic, source, assigned)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const update of updatesByJob.values()) {
        record.run(
          receipt.undoId,
          update.jobId,
          update.statusBefore,
          update.statusAfter,
          update.outcome,
          input.automatic ? 1 : 0,
          source,
          assignedJobIds.has(update.jobId) ? 1 : 0,
        );
      }
    }
    const changedIds = [...updatesByJob.keys()];
    if (changedIds.length > 0) {
      deps.invalidateEmployerFitsForJobs(changedIds);
      deps.changed(changedIds);
    }
    return {
      updatedApplications: updatesByJob.size,
      addedEvents,
      updatedEvents,
      updates: [...updatesByJob.values()],
      ...receipt,
    };
  });
}
