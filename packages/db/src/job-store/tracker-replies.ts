import {
  TRACKER_STATUS_LABEL,
  type ReplyCheckFinding,
  type ReplyCheckOutcome,
  type ReplyCheckState,
  type ReplyCheckUpdateSummary,
  type TrackerEvent,
  type TrackerStatus,
  type TrackerStatusSource,
} from "@nestor/contracts";
import { createHash, randomUUID } from "node:crypto";

import type { JobStore } from "./job-store";
import { toIso } from "./job-list";
import type { createRowUndo } from "./row-undo";

export interface ReplyCheckEligibleApplication {
  jobId: number;
  company: string;
  title: string;
  location: string;
  url: string;
  applyUrl: string | null;
  status: TrackerStatus;
  statusSource: TrackerStatusSource;
  appliedAt: string | null;
  statusAt: string;
  manualStatusAt: string | null;
  archivedAt: string | null;
  events: TrackerEvent[];
}

export interface ApplyReplyFindingsResult {
  updatedApplications: number;
  addedEvents: number;
  updatedEvents: number;
  updates: ReplyCheckUpdateSummary[];
  undoId: number | null;
  undoCount: number;
}

const DEFAULT_REPLY_CHECK_STATE: ReplyCheckState = {
  status: "idle",
  startedAt: null,
  finishedAt: null,
  checkedApplications: 0,
  updatedApplications: 0,
  addedEvents: 0,
  updatedEvents: 0,
  ambiguousCount: 0,
  undoId: null,
  availability: null,
  summary: null,
  error: null,
};

const OPEN_STAGE_RANK: Partial<Record<TrackerStatus, number>> = {
  applied: 1,
  no_reply: 1,
  replied: 2,
  assessment: 3,
  interview: 4,
  offer: 5,
};

const OUTCOME_TARGET_STATUS: Record<ReplyCheckOutcome, TrackerStatus> = {
  replied: "replied",
  assessment: "assessment",
  interview: "interview",
  interview_rescheduled: "interview",
  offer: "offer",
  rejected: "rejected",
};

function normalizeKeyPart(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

function normalizeSubjectForFingerprint(subject: string): string {
  let cleaned = normalizeKeyPart(subject);
  // Strip repeated reply/forward prefixes so inbox vs thread view hashes identically.
  while (/^(?:re|fwd?|aw|wg|sv)\s*:\s*/iu.test(cleaned)) {
    cleaned = cleaned.replace(/^(?:re|fwd?|aw|wg|sv)\s*:\s*/iu, "").trim();
  }
  return cleaned;
}

function normalizeMessageDateForFingerprint(raw: string): string {
  const trimmed = raw.trim();
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed)) {
    // Calendar day in UTC keeps dedupe stable when webmail shifts relative times ("10:15 AM" -> "Dec 14").
    return new Date(parsed).toISOString().slice(0, 10);
  }
  return normalizeKeyPart(trimmed);
}

/**
 * One-way SHA-256 fingerprint for deduplicating processed employer replies across
 * repeat checks and app restarts. Raw email subjects, senders and dates are never stored.
 */
export function computeReplyFingerprint(finding: ReplyCheckFinding): string {
  const dueMinute =
    finding.dueAt && Number.isFinite(Date.parse(finding.dueAt))
      ? Math.floor(Date.parse(finding.dueAt) / 60_000)
      : null;
  const payload = JSON.stringify([
    finding.jobId,
    finding.outcome,
    normalizeKeyPart(finding.messageRef.senderHint),
    normalizeSubjectForFingerprint(finding.messageRef.subjectKey),
    normalizeMessageDateForFingerprint(finding.messageRef.messageDate),
    dueMinute,
  ]);
  return createHash("sha256").update(payload).digest("hex");
}

function shouldTransitionStatus(input: {
  currentStatus: TrackerStatus;
  currentStatusAt: number;
  manualStatusAt: number | null;
  targetStatus: TrackerStatus;
  receivedAtMs: number | null;
}): boolean {
  const {
    currentStatus,
    currentStatusAt,
    manualStatusAt,
    targetStatus,
    receivedAtMs,
  } = input;
  if (currentStatus === targetStatus) return false;
  // Never touch Apply-owned rows or explicitly person-withdrawn rows.
  if (
    currentStatus === "applying" ||
    currentStatus === "not_sent" ||
    currentStatus === "withdrawn"
  ) {
    return false;
  }
  // Preserve newer manual status edits: only supersede a manual status when the
  // incoming email carries a confirmed timestamp strictly newer than the manual edit.
  if (
    manualStatusAt !== null &&
    (receivedAtMs === null || receivedAtMs <= manualStatusAt)
  ) {
    return false;
  }
  if (targetStatus === "rejected") {
    // Rejections close active/no_reply roles (unless a newer manual edit protected them above).
    return true;
  }
  if (currentStatus === "rejected") {
    // Only reopen a mailbox-rejected role when a genuinely newer email arrives after rejection.
    return receivedAtMs !== null && receivedAtMs > currentStatusAt;
  }
  const currentRank = OPEN_STAGE_RANK[currentStatus] ?? 0;
  const targetRank = OPEN_STAGE_RANK[targetStatus] ?? 0;
  return targetRank > currentRank;
}

function parseTimestamp(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

type StoredReplyCheckRow = {
  status: ReplyCheckState["status"];
  started_at: number | null;
  finished_at: number | null;
  checked_applications: number;
  updated_applications: number;
  added_events: number;
  updated_events: number;
  ambiguous_count: number;
  undo_id: number | null;
  availability: ReplyCheckState["availability"];
  summary: string | null;
  error: string | null;
};

type StoredTrackerRow = {
  job_id: number;
  title: string;
  company: string;
  status: TrackerStatus;
  status_at: number;
  status_source: TrackerStatusSource;
  manual_status_at: number | null;
  archived_at: number | null;
};

type StoredEventRow = {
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
};

function toStoredTrackerEvent(row: StoredEventRow): TrackerEvent {
  return {
    id: row.id,
    kind: row.kind,
    at: toIso(row.at),
    title: row.title,
    body: row.body,
    dueAt: row.due_at === null ? null : toIso(row.due_at),
    doneAt: row.done_at === null ? null : toIso(row.done_at),
    place: row.place,
    source: row.source,
    ...(row.edited_at !== null ? { editedAt: toIso(row.edited_at) } : {}),
  };
}

export function readReplyCheckState(store: JobStore): ReplyCheckState {
  const row = store
    .sql("SELECT * FROM tracker_reply_checks WHERE id = 1")
    .get() as StoredReplyCheckRow | undefined;
  if (!row) return { ...DEFAULT_REPLY_CHECK_STATE };
  return {
    status: row.status,
    startedAt: row.started_at === null ? null : toIso(row.started_at),
    finishedAt: row.finished_at === null ? null : toIso(row.finished_at),
    checkedApplications: row.checked_applications,
    updatedApplications: row.updated_applications,
    addedEvents: row.added_events,
    updatedEvents: row.updated_events,
    ambiguousCount: row.ambiguous_count,
    undoId: row.undo_id,
    availability: row.availability,
    summary: row.summary,
    error: row.error,
  };
}

export function saveReplyCheckState(
  store: JobStore,
  state: ReplyCheckState,
): ReplyCheckState {
  store.transaction(() => {
    store
      .sql(
        `INSERT INTO tracker_reply_checks (
           id, status, started_at, finished_at, checked_applications,
           updated_applications, added_events, updated_events, ambiguous_count,
           undo_id, availability, summary, error
         ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           status = excluded.status,
           started_at = excluded.started_at,
           finished_at = excluded.finished_at,
           checked_applications = excluded.checked_applications,
           updated_applications = excluded.updated_applications,
           added_events = excluded.added_events,
           updated_events = excluded.updated_events,
           ambiguous_count = excluded.ambiguous_count,
           undo_id = excluded.undo_id,
           availability = excluded.availability,
           summary = excluded.summary,
           error = excluded.error`,
      )
      .run(
        state.status,
        parseTimestamp(state.startedAt),
        parseTimestamp(state.finishedAt),
        state.checkedApplications,
        state.updatedApplications,
        state.addedEvents,
        state.updatedEvents,
        state.ambiguousCount,
        state.undoId,
        state.availability,
        state.summary,
        state.error,
      );
    store.notify({
      cause: "tracker",
      stages: ["applied"],
      ids: null,
      searchId: null,
    });
  });
  return readReplyCheckState(store);
}

/**
 * Sent tracked applications eligible for mailbox reply checking.
 * Strictly excludes `applying` and `not_sent` so Apply work and receipt checks stay untouched.
 */
export function eligibleApplicationsForReplyCheck(
  store: JobStore,
  jobIds?: readonly number[],
  limit = 200,
): ReplyCheckEligibleApplication[] {
  const { sql } = store;
  const rows = (
    jobIds?.length
      ? sql(
          `SELECT t.job_id, j.company, j.title, j.location, j.url, j.apply_url,
                  t.status, t.status_source, t.applied_at, t.status_at,
                  t.manual_status_at, t.archived_at
           FROM tracker t
           JOIN jobs j ON j.id = t.job_id
           WHERE t.status NOT IN ('applying', 'not_sent')
             AND t.job_id IN (SELECT value FROM json_each(?))
           ORDER BY (t.archived_at IS NOT NULL) ASC, COALESCE(t.applied_at, t.status_at) DESC, t.job_id DESC
           LIMIT ?`,
        ).all(JSON.stringify([...new Set(jobIds)]), limit)
      : sql(
          `SELECT t.job_id, j.company, j.title, j.location, j.url, j.apply_url,
                  t.status, t.status_source, t.applied_at, t.status_at,
                  t.manual_status_at, t.archived_at
           FROM tracker t
           JOIN jobs j ON j.id = t.job_id
           WHERE t.status NOT IN ('applying', 'not_sent')
           ORDER BY (t.archived_at IS NOT NULL) ASC, COALESCE(t.applied_at, t.status_at) DESC, t.job_id DESC
           LIMIT ?`,
        ).all(limit)
  ) as {
    job_id: number;
    company: string;
    title: string;
    location: string;
    url: string;
    apply_url: string | null;
    status: TrackerStatus;
    status_source: TrackerStatusSource;
    applied_at: number | null;
    status_at: number;
    manual_status_at: number | null;
    archived_at: number | null;
  }[];

  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.job_id);
  const eventsByJob = new Map<number, TrackerEvent[]>();
  const eventRows = sql(
    `SELECT id, job_id, kind, at, title, body, due_at, done_at, place, source, edited_at
     FROM tracker_events
     WHERE job_id IN (SELECT value FROM json_each(?)) AND kind <> 'status'
     ORDER BY at DESC, id DESC`,
  ).all(JSON.stringify(ids)) as StoredEventRow[];
  for (const eventRow of eventRows) {
    const existing = eventsByJob.get(eventRow.job_id) ?? [];
    if (existing.length < 20) {
      existing.push(toStoredTrackerEvent(eventRow));
      eventsByJob.set(eventRow.job_id, existing);
    }
  }

  return rows.map((row) => ({
    jobId: row.job_id,
    company: row.company,
    title: row.title,
    location: row.location,
    url: row.url,
    applyUrl: row.apply_url,
    status: row.status,
    statusSource: row.status_source,
    appliedAt: row.applied_at === null ? null : toIso(row.applied_at),
    statusAt: toIso(row.status_at),
    manualStatusAt:
      row.manual_status_at === null ? null : toIso(row.manual_status_at),
    archivedAt: row.archived_at === null ? null : toIso(row.archived_at),
    events: eventsByJob.get(row.job_id) ?? [],
  }));
}

export function applyReplyFindings(
  store: JobStore,
  undo: ReturnType<typeof createRowUndo>,
  deps: {
    invalidateEmployerFitsForJobs: (jobIds: readonly number[]) => void;
    changed: (ids: number[] | null) => void;
  },
  input: {
    findings: readonly ReplyCheckFinding[];
    now?: number;
  },
): ApplyReplyFindingsResult {
  const { sql } = store;
  const now = input.now ?? Date.now();
  return store.transaction(() => {
    const change = undo.begin();
    const seenFingerprints = new Set<string>();
    const updatesByJob = new Map<number, ReplyCheckUpdateSummary>();
    let addedEvents = 0;
    let updatedEvents = 0;

    const recordDedupe = (
      fingerprint: string,
      jobId: number,
      eventId: number | null,
      kind: string,
    ) => {
      // Capture dedupe row BEFORE the event row so reverse-order Undo removes the
      // event first and skips removing dedupe if a manual edit protected that event.
      change.capture({ table: "tracker_reply_dedupe", fingerprint }, null);
      sql(
        `INSERT INTO tracker_reply_dedupe (fingerprint, job_id, event_id, kind, recorded_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(fingerprint, jobId, eventId, kind, now);
    };

    const insertEvent = (params: {
      jobId: number;
      kind: "reply" | "interview" | "reminder";
      at: number;
      title: string;
      body: string | null;
      dueAt: number | null;
      place: string | null;
      fingerprint: string;
    }): number => {
      const id = Number(
        sql(
          `INSERT INTO tracker_events (
             job_id, kind, at, title, body, due_at, place, source, message_fingerprint
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'mailbox', ?)`,
        ).run(
          params.jobId,
          params.kind,
          params.at,
          params.title,
          params.body,
          params.dueAt,
          params.place,
          params.fingerprint,
        ).lastInsertRowid,
      );
      change.capture({ table: "tracker_events", id }, null);
      addedEvents += 1;
      return id;
    };

    for (const finding of input.findings) {
      const row = sql(
        `SELECT t.job_id, j.title, j.company, t.status, t.status_at,
                t.status_source, t.manual_status_at, t.archived_at
         FROM tracker t
         JOIN jobs j ON j.id = t.job_id
         WHERE t.job_id = ?`,
      ).get(finding.jobId) as StoredTrackerRow | undefined;
      if (!row || row.status === "applying" || row.status === "not_sent") {
        continue;
      }

      const fingerprint = computeReplyFingerprint(finding);
      if (seenFingerprints.has(fingerprint)) continue;
      const alreadyProcessed = sql(
        "SELECT 1 FROM tracker_reply_dedupe WHERE fingerprint = ?",
      ).get(fingerprint);
      if (alreadyProcessed) continue;

      const receivedAtMs = parseTimestamp(finding.receivedAt);
      const dueAtMs = parseTimestamp(finding.dueAt);
      const eventAtMs = receivedAtMs ?? now;

      // Belt-and-suspenders dedupe for dated interviews when relative dates shift across days.
      if (finding.outcome === "interview" && dueAtMs !== null) {
        const sameDatedInterview = sql(
          `SELECT id FROM tracker_events
           WHERE job_id = ? AND kind = 'interview' AND source = 'mailbox'
             AND due_at IS NOT NULL AND ABS(due_at - ?) <= 60000
           LIMIT 1`,
        ).get(finding.jobId, dueAtMs);
        if (sameDatedInterview) {
          seenFingerprints.add(fingerprint);
          continue;
        }
      }

      seenFingerprints.add(fingerprint);
      let primaryEventId: number | null = null;
      const createdTitles: string[] = [];

      // Reserve dedupe capture before event insertions so Undo order is event -> dedupe.
      if (finding.outcome === "interview_rescheduled") {
        const candidateById = finding.rescheduleEventId
          ? (sql(
              `SELECT * FROM tracker_events
               WHERE id = ? AND job_id = ? AND kind = 'interview' AND done_at IS NULL`,
            ).get(finding.rescheduleEventId, finding.jobId) as
              | StoredEventRow
              | undefined)
          : undefined;
        const openMailboxInterviews = candidateById
          ? [candidateById]
          : (sql(
              `SELECT * FROM tracker_events
               WHERE job_id = ? AND kind = 'interview' AND done_at IS NULL
                 AND source = 'mailbox' AND edited_at IS NULL
               ORDER BY due_at ASC, id ASC`,
            ).all(finding.jobId) as StoredEventRow[]);
        const target =
          candidateById ??
          (openMailboxInterviews.length === 1
            ? openMailboxInterviews[0]
            : undefined);

        if (
          target &&
          target.source === "mailbox" &&
          target.edited_at === null &&
          dueAtMs !== null
        ) {
          // Update the unedited mailbox interview in place so Coming up shows only the new time.
          change.capture({ table: "tracker_events", id: target.id });
          sql(
            `UPDATE tracker_events
             SET title = ?, body = ?, due_at = ?, place = ?
             WHERE id = ?`,
          ).run(
            finding.title,
            finding.summary ?? target.body,
            dueAtMs,
            finding.place ?? target.place,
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
            title: finding.title,
            body: finding.summary,
            dueAt: null,
            place: null,
            fingerprint,
          });
          primaryEventId = target.id;
        } else if (target) {
          // Preserve manual or manually edited interview; log the reschedule notice as a reply.
          const insertedId = Number(
            sql(
              `INSERT INTO tracker_events (
                 job_id, kind, at, title, body, due_at, place, source, message_fingerprint
               ) VALUES (?, 'reply', ?, ?, ?, NULL, NULL, 'mailbox', ?)`,
            ).run(
              finding.jobId,
              eventAtMs,
              finding.title,
              finding.summary,
              fingerprint,
            ).lastInsertRowid,
          );
          recordDedupe(fingerprint, finding.jobId, insertedId, finding.outcome);
          change.capture({ table: "tracker_events", id: insertedId }, null);
          addedEvents += 1;
          createdTitles.push(finding.title);
          primaryEventId = insertedId;
        } else if (dueAtMs !== null) {
          const insertedId = Number(
            sql(
              `INSERT INTO tracker_events (
                 job_id, kind, at, title, body, due_at, place, source, message_fingerprint
               ) VALUES (?, 'interview', ?, ?, ?, ?, ?, 'mailbox', ?)`,
            ).run(
              finding.jobId,
              eventAtMs,
              finding.title,
              finding.summary,
              dueAtMs,
              finding.place,
              fingerprint,
            ).lastInsertRowid,
          );
          recordDedupe(fingerprint, finding.jobId, insertedId, finding.outcome);
          change.capture({ table: "tracker_events", id: insertedId }, null);
          addedEvents += 1;
          createdTitles.push(finding.title);
          primaryEventId = insertedId;
        } else {
          const insertedId = Number(
            sql(
              `INSERT INTO tracker_events (
                 job_id, kind, at, title, body, due_at, place, source, message_fingerprint
               ) VALUES (?, 'reply', ?, ?, ?, NULL, NULL, 'mailbox', ?)`,
            ).run(
              finding.jobId,
              eventAtMs,
              finding.title,
              finding.summary,
              fingerprint,
            ).lastInsertRowid,
          );
          recordDedupe(fingerprint, finding.jobId, insertedId, finding.outcome);
          change.capture({ table: "tracker_events", id: insertedId }, null);
          addedEvents += 1;
          createdTitles.push(finding.title);
          primaryEventId = insertedId;
        }
      } else if (finding.outcome === "interview") {
        const eventKind = dueAtMs !== null ? "interview" : "reply";
        const insertedId = Number(
          sql(
            `INSERT INTO tracker_events (
               job_id, kind, at, title, body, due_at, place, source, message_fingerprint
             ) VALUES (?, ?, ?, ?, ?, ?, ?, 'mailbox', ?)`,
          ).run(
            finding.jobId,
            eventKind,
            eventAtMs,
            finding.title,
            finding.summary,
            dueAtMs,
            dueAtMs !== null ? finding.place : null,
            fingerprint,
          ).lastInsertRowid,
        );
        recordDedupe(fingerprint, finding.jobId, insertedId, finding.outcome);
        change.capture({ table: "tracker_events", id: insertedId }, null);
        addedEvents += 1;
        createdTitles.push(finding.title);
        primaryEventId = insertedId;
      } else {
        // replied | assessment | offer | rejected
        const insertedId = Number(
          sql(
            `INSERT INTO tracker_events (
               job_id, kind, at, title, body, due_at, place, source, message_fingerprint
             ) VALUES (?, 'reply', ?, ?, ?, NULL, NULL, 'mailbox', ?)`,
          ).run(
            finding.jobId,
            eventAtMs,
            finding.title,
            finding.summary,
            fingerprint,
          ).lastInsertRowid,
        );
        recordDedupe(fingerprint, finding.jobId, insertedId, finding.outcome);
        change.capture({ table: "tracker_events", id: insertedId }, null);
        addedEvents += 1;
        createdTitles.push(finding.title);
        primaryEventId = insertedId;

        if (
          dueAtMs !== null &&
          (finding.outcome === "assessment" ||
            finding.outcome === "offer" ||
            finding.outcome === "replied")
        ) {
          insertEvent({
            jobId: finding.jobId,
            kind: "reminder",
            at: eventAtMs,
            title: finding.title,
            body: null,
            dueAt: dueAtMs,
            place: finding.outcome === "assessment" ? finding.place : null,
            fingerprint,
          });
        }

        if (finding.outcome === "rejected") {
          // Close unedited future mailbox interviews on rejected applications so stale
          // interviews drop off Coming up, while never touching manual or edited entries.
          const explicitIds = new Set(finding.cancelEventIds);
          const openMailboxInterviews = sql(
            `SELECT * FROM tracker_events
             WHERE job_id = ? AND kind = 'interview' AND done_at IS NULL
               AND source = 'mailbox' AND edited_at IS NULL`,
          ).all(finding.jobId) as StoredEventRow[];
          for (const interview of openMailboxInterviews) {
            if (
              explicitIds.has(interview.id) ||
              (interview.due_at !== null && interview.due_at >= now)
            ) {
              change.capture({ table: "tracker_events", id: interview.id });
              sql("UPDATE tracker_events SET done_at = ? WHERE id = ?").run(
                eventAtMs,
                interview.id,
              );
              updatedEvents += 1;
            }
          }
        }
      }

      void primaryEventId;

      const targetStatus = OUTCOME_TARGET_STATUS[finding.outcome];
      const statusBefore: TrackerStatus = row.status;
      let statusAfter: TrackerStatus = statusBefore;
      if (
        shouldTransitionStatus({
          currentStatus: row.status,
          currentStatusAt: row.status_at,
          manualStatusAt: row.manual_status_at,
          targetStatus,
          receivedAtMs,
        })
      ) {
        change.capture({ table: "tracker", job_id: finding.jobId });
        const nextStatusAt = Math.max(row.status_at, eventAtMs);
        const shouldUnarchive =
          row.archived_at !== null && targetStatus !== "rejected";
        sql(
          `UPDATE tracker
           SET status = ?, status_at = ?, status_change_id = ?,
               status_source = 'mailbox', archived_at = ?
           WHERE job_id = ?`,
        ).run(
          targetStatus,
          nextStatusAt,
          randomUUID(),
          shouldUnarchive ? null : row.archived_at,
          finding.jobId,
        );
        const statusEventId = Number(
          sql(
            `INSERT INTO tracker_events (job_id, kind, at, title, source, message_fingerprint)
             VALUES (?, 'status', ?, ?, 'mailbox', ?)`,
          ).run(
            finding.jobId,
            nextStatusAt,
            TRACKER_STATUS_LABEL[targetStatus],
            fingerprint,
          ).lastInsertRowid,
        );
        change.capture({ table: "tracker_events", id: statusEventId }, null);
        statusAfter = targetStatus;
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
