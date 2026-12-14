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

// Reply and forward markers mail clients prepend (English, German, Nordic,
// Dutch, Romance, Polish, Turkish and others), optionally numbered ("Re[2]:").
const SUBJECT_PREFIX_RE =
  /^(?:\s*(?:re|fw|fwd|aw|wg|sv|vs|vb|antw|rif|r|tr|enc|res|rv|odp|pd|ynt|yn|atb)\s*(?:\[\d+\]|\(\d+\))?\s*:\s*)+/iu;

/** The subject without reply/forward prefixes, case and spacing. */
export function normalizeReplySubject(subject: string): string {
  const normalized = normalizeKeyPart(subject);
  return normalizeKeyPart(normalized.replace(SUBJECT_PREFIX_RE, "")) || normalized;
}

const pad2 = (value: number) => String(value).padStart(2, "0");

function dayInZone(ms: number, timeZone: string | undefined): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timeZone?.trim() || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(ms);
    const part = (type: string) => parts.find((entry) => entry.type === type)?.value;
    const [year, month, day] = [part("year"), part("month"), part("day")];
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {
    // An unknown zone falls back to UTC below.
  }
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * The calendar day a message arrived, in the person's time zone. The list
 * view can show only a date while the open thread shows the full time; both
 * name the same day, so both map to the same key.
 */
export function replyMessageDay(
  finding: Pick<ReplyCheckFinding, "receivedAt" | "messageRef">,
  timeZone?: string,
): string {
  const received = parseTimestamp(finding.receivedAt);
  if (received !== null) return dayInZone(received, timeZone);
  const raw = finding.messageRef.messageDate.normalize("NFKC").trim();
  if (/^\d{4}-\d{2}-\d{2}$/u.test(raw)) return raw;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return normalizeKeyPart(raw);
  if (/\d:\d{2}/u.test(raw)) return dayInZone(parsed, timeZone);
  // A date without a time parses as local midnight of that calendar day.
  const local = new Date(parsed);
  return `${local.getFullYear()}-${pad2(local.getMonth() + 1)}-${pad2(local.getDate())}`;
}

export type ReplyFingerprintInput = Pick<
  ReplyCheckFinding,
  "jobId" | "outcome" | "receivedAt" | "dueAt" | "messageRef"
>;

/**
 * One-way SHA-256 fingerprint for deduplicating processed employer replies across
 * repeat checks and app restarts. Raw email subjects, senders and dates are never stored.
 *
 * Identity is the role, what the message reported, its subject without
 * reply/forward prefixes and the day it arrived in the person's time zone, so
 * an undone update stays undone however the mailbox formats the same message.
 * A reschedule also keys on the new time, so two moves of one interview on the
 * same day stay distinct.
 */
export function computeReplyFingerprint(
  finding: ReplyFingerprintInput,
  timeZone?: string,
): string {
  const dueAt = parseTimestamp(finding.dueAt);
  const payload = JSON.stringify([
    "reply-v2",
    finding.jobId,
    finding.outcome,
    normalizeReplySubject(finding.messageRef.subjectKey),
    replyMessageDay(finding, timeZone),
    finding.outcome === "interview_rescheduled" && dueAt !== null
      ? Math.floor(dueAt / 60_000)
      : null,
  ]);
  return createHash("sha256").update(payload).digest("hex");
}

/** The fingerprint earlier versions stored, so their records still count. */
function computeLegacyReplyFingerprint(finding: ReplyFingerprintInput): string {
  const { subjectKey, messageDate } = finding.messageRef;
  const received = parseTimestamp(finding.receivedAt) ?? parseTimestamp(messageDate);
  const payload = JSON.stringify([
    finding.jobId,
    normalizeKeyPart(subjectKey),
    received === null ? normalizeKeyPart(messageDate) : Math.floor(received / 1000),
  ]);
  return createHash("sha256").update(payload).digest("hex");
}

function processedReplyRecord(
  store: JobStore,
  finding: ReplyFingerprintInput,
  timeZone: string | undefined,
): { event_id: number | null } | undefined {
  return store
    .sql(
      `SELECT event_id FROM tracker_reply_dedupe WHERE fingerprint IN (?, ?)
       ORDER BY recorded_at DESC LIMIT 1`,
    )
    .get(
      computeReplyFingerprint(finding, timeZone),
      computeLegacyReplyFingerprint(finding),
    ) as { event_id: number | null } | undefined;
}

/** Whether a check already recorded (or the person undid) this message. */
export function isReplyMessageProcessed(
  store: JobStore,
  finding: ReplyFingerprintInput,
  timeZone?: string,
): boolean {
  return processedReplyRecord(store, finding, timeZone) !== undefined;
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

function possibleMatches(store: JobStore) {
  const rows = store.sql(
    `SELECT c.message_index, j.id AS jobId, j.title, j.company
     FROM tracker_reply_candidates c JOIN jobs j ON j.id = c.job_id
     ORDER BY c.message_index, j.id`,
  ).all() as Array<{ message_index: number; jobId: number; title: string; company: string }>;
  const groups = new Map<number, NonNullable<ReplyCheckState["possibleMatches"]>[number]>();
  for (const { message_index, ...role } of rows) {
    const roles = groups.get(message_index) ?? [];
    roles.push(role);
    groups.set(message_index, roles);
  }
  return [...groups.values()];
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
    ...(row.ambiguous_count ? { possibleMatches: possibleMatches(store) } : {}),
    undoId: row.undo_id !== null && store.sql(
      "SELECT 1 FROM tracker_reply_changes WHERE undo_id = ? LIMIT 1",
    ).get(row.undo_id) ? row.undo_id : null,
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
    store.sql("DELETE FROM tracker_reply_candidates").run();
    if (state.ambiguousCount && state.possibleMatches) {
      const insert = store.sql(
        `INSERT OR IGNORE INTO tracker_reply_candidates (message_index, job_id)
         SELECT ?, id FROM jobs WHERE id = ?`,
      );
      state.possibleMatches.forEach((roles, index) => {
        for (const { jobId } of roles) insert.run(index, jobId);
      });
    }
    store.notify({
      cause: "tracker",
      stages: ["applied"],
      ids: null,
      searchId: null,
    });
  });
  return readReplyCheckState(store);
}

/** What the last reply checks learned that helps the next one start. */
export interface ReplyCheckMemory {
  /** Webmail root that last opened signed in (never a message or search URL). */
  mailboxUrl: string | null;
  /** When the last completed check of every sent application started. */
  lastCompletedCheckAt: string | null;
}

/**
 * Only the webmail root: origin plus an account path such as Gmail's
 * `/mail/u/1/`. Message, folder, search and query parts are dropped.
 */
export function mailboxRootUrl(url: string | null | undefined): string | null {
  const parsed = url ? URL.parse(url.trim()) : null;
  if (!parsed || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
    return null;
  }
  const gmailAccount = /^\/mail\/u\/\d+\//u.exec(parsed.pathname)?.[0];
  if (gmailAccount) return `${parsed.origin}${gmailAccount}`;
  const firstSegment = /^\/(?:mail|webmail)\b\/?/iu.exec(parsed.pathname)?.[0];
  return `${parsed.origin}${firstSegment ? firstSegment.replace(/\/?$/u, "/") : "/"}`;
}

export function readReplyCheckMemory(store: JobStore): ReplyCheckMemory {
  const row = store
    .sql(
      "SELECT mailbox_url, full_check_started_at FROM tracker_reply_checks WHERE id = 1",
    )
    .get() as
    | { mailbox_url: string | null; full_check_started_at: number | null }
    | undefined;
  return {
    mailboxUrl: row?.mailbox_url ?? null,
    lastCompletedCheckAt:
      row?.full_check_started_at == null ? null : toIso(row.full_check_started_at),
  };
}

/** Records a check that read the mailbox successfully. */
export function saveReplyCheckMemory(
  store: JobStore,
  input: { mailboxUrl: string | null; fullCheckStartedAt: string | null },
): void {
  const mailboxUrl = mailboxRootUrl(input.mailboxUrl);
  const fullCheckStartedAt = parseTimestamp(input.fullCheckStartedAt);
  store.transaction(() => {
    store
      .sql(
        `INSERT INTO tracker_reply_checks (id, status) VALUES (1, 'idle')
         ON CONFLICT (id) DO NOTHING`,
      )
      .run();
    store
      .sql(
        `UPDATE tracker_reply_checks
         SET mailbox_url = COALESCE(?, mailbox_url),
             full_check_started_at = COALESCE(?, full_check_started_at)
         WHERE id = 1`,
      )
      .run(mailboxUrl, fullCheckStartedAt);
  });
}

/**
 * Sent tracked applications eligible for mailbox reply checking.
 * Strictly excludes `applying` and `not_sent` so Apply work and receipt checks stay untouched.
 */
export function eligibleApplicationsForReplyCheck(
  store: JobStore,
  jobIds?: readonly number[],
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
           ORDER BY (t.archived_at IS NOT NULL) ASC, COALESCE(t.applied_at, t.status_at) DESC, t.job_id DESC`,
        ).all(JSON.stringify([...new Set(jobIds)]))
      : sql(
          `SELECT t.job_id, j.company, j.title, j.location, j.url, j.apply_url,
                  t.status, t.status_source, t.applied_at, t.status_at,
                  t.manual_status_at, t.archived_at
           FROM tracker t
           JOIN jobs j ON j.id = t.job_id
           WHERE t.status NOT IN ('applying', 'not_sent')
           ORDER BY (t.archived_at IS NOT NULL) ASC, COALESCE(t.applied_at, t.status_at) DESC, t.job_id DESC`,
        ).all()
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
    existing.push(toStoredTrackerEvent(eventRow));
    eventsByJob.set(eventRow.job_id, existing);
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
    automatic?: boolean;
    now?: number;
    /** The person's time zone, for the day a message arrived. */
    timeZone?: string;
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
      // Undo reverts the tracker, not the fact that this message has been
      // processed. A later automatic check must not reapply a dismissed update.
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

    // Interviews recorded (or found already processed) earlier in this batch,
    // by the finding key the reader gave them. A later message in the same
    // check can reschedule or cancel them before they were ever persisted.
    const interviewByFindingKey = new Map<string, { jobId: number; eventId: number }>();
    const openInterview = (id: number, jobId: number) =>
      sql(
        `SELECT * FROM tracker_events
         WHERE id = ? AND job_id = ? AND kind = 'interview' AND done_at IS NULL`,
      ).get(id, jobId) as StoredEventRow | undefined;
    const interviewForKey = (key: string | null | undefined, jobId: number) => {
      const entry = key ? interviewByFindingKey.get(key.trim()) : undefined;
      return entry && entry.jobId === jobId ? entry.eventId : null;
    };
    const rememberKey = (finding: ReplyCheckFinding, eventId: number | null) => {
      if (finding.key && eventId !== null) {
        interviewByFindingKey.set(finding.key.trim(), { jobId: finding.jobId, eventId });
      }
    };
    const insertMailboxEvent = (
      finding: ReplyCheckFinding,
      fingerprint: string,
      params: {
        kind: "reply" | "interview";
        at: number;
        dueAt: number | null;
        place: string | null;
      },
    ): number => {
      const insertedId = Number(
        sql(
          `INSERT INTO tracker_events (
             job_id, kind, at, title, body, due_at, place, source, message_fingerprint
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'mailbox', ?)`,
        ).run(
          finding.jobId,
          params.kind,
          params.at,
          finding.title,
          finding.summary,
          params.dueAt,
          params.place,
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
                t.status_source, t.manual_status_at, t.archived_at
         FROM tracker t
         JOIN jobs j ON j.id = t.job_id
         WHERE t.job_id = ?`,
      ).get(finding.jobId) as StoredTrackerRow | undefined;
      if (!row || row.status === "applying" || row.status === "not_sent") {
        continue;
      }

      const fingerprint = computeReplyFingerprint(finding, input.timeZone);
      if (seenFingerprints.has(fingerprint)) continue;
      const processed = processedReplyRecord(store, finding, input.timeZone);
      if (processed) {
        // Still let later findings in this batch point at the interview this
        // already-recorded message created.
        if (processed.event_id !== null && openInterview(processed.event_id, finding.jobId)) {
          rememberKey(finding, processed.event_id);
        }
        continue;
      }

      const receivedAtMs = parseTimestamp(finding.receivedAt);
      const dueAtMs = parseTimestamp(finding.dueAt);
      const eventAtMs = receivedAtMs ?? now;

      seenFingerprints.add(fingerprint);
      const createdTitles: string[] = [];

      if (finding.outcome === "interview_rescheduled") {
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
          rememberKey(finding, target.id);
        } else if (target) {
          // Preserve manual or manually edited interview; log the reschedule notice as a reply.
          insertMailboxEvent(finding, fingerprint, {
            kind: "reply",
            at: eventAtMs,
            dueAt: null,
            place: null,
          });
          createdTitles.push(finding.title);
          rememberKey(finding, target.id);
        } else if (dueAtMs !== null) {
          const insertedId = insertMailboxEvent(finding, fingerprint, {
            kind: "interview",
            at: eventAtMs,
            dueAt: dueAtMs,
            place: finding.place,
          });
          createdTitles.push(finding.title);
          rememberKey(finding, insertedId);
        } else {
          insertMailboxEvent(finding, fingerprint, {
            kind: "reply",
            at: eventAtMs,
            dueAt: null,
            place: null,
          });
          createdTitles.push(finding.title);
        }
      } else if (finding.outcome === "interview") {
        const insertedId = insertMailboxEvent(finding, fingerprint, {
          kind: dueAtMs !== null ? "interview" : "reply",
          at: eventAtMs,
          dueAt: dueAtMs,
          place: dueAtMs !== null ? finding.place : null,
        });
        createdTitles.push(finding.title);
        if (dueAtMs !== null) rememberKey(finding, insertedId);
      } else {
        // replied | assessment | offer | rejected
        insertMailboxEvent(finding, fingerprint, {
          kind: "reply",
          at: eventAtMs,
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
            kind: "reminder",
            at: eventAtMs,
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
        sql("UPDATE tracker_events SET done_at = ? WHERE id = ?").run(eventAtMs, id);
        updatedEvents += 1;
      }

      const targetStatus = OUTCOME_TARGET_STATUS[finding.outcome];
      const statusBefore: TrackerStatus = row.status;
      let statusAfter: TrackerStatus = statusBefore;
      // The model determines progression. Preserve personal withdrawals and
      // newer manual changes, including edits made while a check was running.
      if (
        !finding.keepCurrentStatus &&
        row.status !== targetStatus &&
        row.status !== "withdrawn" &&
        (row.manual_status_at === null ||
          (receivedAtMs !== null && receivedAtMs > row.manual_status_at))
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
    if (receipt.undoId !== null) {
      const record = sql(
        `INSERT INTO tracker_reply_changes
         (undo_id, job_id, status_before, status_after, outcome, automatic)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const update of updatesByJob.values()) {
        record.run(
          receipt.undoId, update.jobId, update.statusBefore,
          update.statusAfter, update.outcome, input.automatic ? 1 : 0,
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
