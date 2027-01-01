import type { ReplyCheckOutcome } from "@nestor/contracts";
import type {
  FindingEvents,
  ReadFinding,
  ReplyRecording,
} from "./finding-events";
import type { StoredEventRow } from "./stored-events";

/** Moves the interview the message is about, or records the notice. */
function recordReschedule(
  recording: ReplyRecording,
  events: FindingEvents,
  read: ReadFinding,
): void {
  const { sql } = recording.store;
  const { change, source, counts } = recording;
  const {
    recordDedupe,
    insertEvent,
    openInterview,
    interviewForKey,
    rememberKey,
    insertMailboxEvent,
  } = events;
  const { finding, fingerprint, arrival, dueAtMs } = read;
  const { at: eventAtMs, precision: atPrecision } = arrival;
  const targetId =
    finding.rescheduleEventId ??
    interviewForKey(finding.rescheduleFindingKey, finding.jobId);
  const target =
    targetId !== null ? openInterview(targetId, finding.jobId) : undefined;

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
    const nextRescheduledAt = timeMoved ? eventAtMs : target.rescheduled_at;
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
    counts.updated += 1;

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
    rememberKey(finding, target.id);
  } else if (dueAtMs !== null) {
    const insertedId = insertMailboxEvent(finding, fingerprint, {
      kind: "interview",
      at: eventAtMs,
      atPrecision,
      dueAt: dueAtMs,
      place: finding.place,
    });
    rememberKey(finding, insertedId);
  } else {
    insertMailboxEvent(finding, fingerprint, {
      kind: "reply",
      at: eventAtMs,
      atPrecision,
      dueAt: null,
      place: null,
    });
  }
}

/** An invitation with a time is an interview; without one it is a reply. */
function recordInterview(
  recording: ReplyRecording,
  events: FindingEvents,
  read: ReadFinding,
): void {
  const { rememberKey, insertMailboxEvent } = events;
  const { finding, fingerprint, arrival, dueAtMs } = read;
  const { at: eventAtMs, precision: atPrecision } = arrival;
  const insertedId = insertMailboxEvent(finding, fingerprint, {
    kind: dueAtMs !== null ? "interview" : "reply",
    at: eventAtMs,
    atPrecision,
    dueAt: dueAtMs,
    place: dueAtMs !== null ? finding.place : null,
  });
  if (dueAtMs !== null) rememberKey(finding, insertedId);
}

/** Closes the assessment round the message says is finished. */
function recordAssessmentCompleted(
  recording: ReplyRecording,
  events: FindingEvents,
  read: ReadFinding,
): void {
  const { sql } = recording.store;
  const { change, counts } = recording;
  const { recordDedupe, insertEvent, insertMailboxEvent } = events;
  const { finding, fingerprint, arrival } = read;
  const { at: eventAtMs, precision: atPrecision } = arrival;
  // An explicit round never falls through to a different open round.
  const round = finding.completeEventId ?? null;
  const openAssessments = sql(
    `SELECT id, body FROM tracker_events
     WHERE job_id = ? AND kind = 'assessment' AND done_at IS NULL
       AND (event_status IS NULL OR event_status IN ('open','in_progress'))
       AND (? IS NULL OR id = ?)
     LIMIT 2`,
  ).all(finding.jobId, round, round) as Pick<StoredEventRow, "id" | "body">[];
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
    counts.updated += 1;
    recordDedupe(
      fingerprint,
      finding.jobId,
      openAssessment.id,
      finding.outcome,
    );
  } else if (round !== null || openAssessments.length > 1) {
    // A stale or ambiguous round still has a message worth recording.
    insertMailboxEvent(finding, fingerprint, {
      kind: "reply",
      at: eventAtMs,
      atPrecision,
      dueAt: null,
      place: null,
    });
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
  }
}

/** Records a reply, and what it asks the person to do by a date. */
function recordReply(
  recording: ReplyRecording,
  events: FindingEvents,
  read: ReadFinding,
): void {
  const { insertEvent, insertMailboxEvent } = events;
  const { finding, fingerprint, arrival, dueAtMs } = read;
  const { at: eventAtMs, precision: atPrecision } = arrival;
  // replied | assessment | offer | rejected
  insertMailboxEvent(finding, fingerprint, {
    kind: "reply",
    at: eventAtMs,
    atPrecision,
    dueAt: null,
    place: null,
  });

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

/** Writes the events one finding stands for. */
export function recordFindingEvents(
  recording: ReplyRecording,
  events: FindingEvents,
  read: ReadFinding,
): void {
  const outcome: ReplyCheckOutcome = read.finding.outcome;
  if (outcome === "interview_rescheduled")
    recordReschedule(recording, events, read);
  else if (outcome === "interview") recordInterview(recording, events, read);
  else if (outcome === "assessment_completed")
    recordAssessmentCompleted(recording, events, read);
  else recordReply(recording, events, read);
}
