import {
  AddTrackerEventInputSchema,
  UpdateTrackerEventInputSchema,
  isSettledTrackerEventStatus,
  type AddTrackerEventInput,
  type TrackerEventStatus,
  type TrackerStatus,
  type UpdateTrackerEventInput,
} from "@nestor/contracts";
import type { createRowUndo } from "../shared/row-undo";
import type { JobStore } from "../shared/store";
import {
  TRACKER_EVENT_COLUMNS,
  toStoredTrackerEvent as toEvent,
  type StoredEventRow as EventRecord,
} from "./replies/stored-events";
import type { createTrackerNotices } from "./notices";
import type { createTrackerRows } from "./rows";
import { parseTime } from "./schedule";
import type { createTrackerStatusWrites } from "./status-writes";

/** Adds, changes and removes the entries on an application. */
export function createTrackerEventWrites(
  store: JobStore,
  {
    getRow,
    undo,
    writeStatus,
    invalidateEmployerFitsForJobs,
    changed,
    settleStatusOfDeletedEvent,
  }: {
    getRow: ReturnType<typeof createTrackerRows>["getRow"];
    undo: ReturnType<typeof createRowUndo>;
    writeStatus: ReturnType<typeof createTrackerStatusWrites>["writeStatus"];
    invalidateEmployerFitsForJobs: ReturnType<
      typeof createTrackerNotices
    >["invalidateEmployerFitsForJobs"];
    changed: ReturnType<typeof createTrackerNotices>["changed"];
    settleStatusOfDeletedEvent: ReturnType<
      typeof createTrackerStatusWrites
    >["settleStatusOfDeletedEvent"];
  },
) {
  const { sql } = store;

  const getEvent = (id: number) => {
    const row = sql(
      `SELECT ${TRACKER_EVENT_COLUMNS} FROM tracker_events e WHERE e.id = ?`,
    ).get(id) as EventRecord | undefined;
    return row ?? null;
  };

  return {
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
  };
}
