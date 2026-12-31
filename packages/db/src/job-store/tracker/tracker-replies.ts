import {
  TRACKER_STATUS_LABEL,
  type MailboxReceiptState,
  type ReplyCheckAmbiguous,
  type ReplyCheckFinding,
  type ReplyCheckOutcome,
  type ReplyCheckPossibleMatch,
  type ReplyCheckReceipt,
  type ReplyCheckState,
  type ReplyCheckUpdateSummary,
  type TrackerEvent,
  type TrackerEventAtPrecision,
  type TrackerEventDuePrecision,
  type TrackerEventSource,
  type TrackerEventStatus,
  type TrackerReplySource,
  type TrackerStatus,
  type TrackerStatusSource,
} from "@nestor/contracts";
import { createHash, randomUUID } from "node:crypto";

import type { createRowUndo } from "../shared/row-undo";
import { STANDING_SEND_OF_ROW } from "../sends/send-identity";
import { ensureSendRecords } from "../sends/send-records";
import type { JobStore } from "../shared/store";
import { toIso } from "../shared/to-iso";
import { employerMailAfterSend } from "../status/application-row-sql";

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
  statusAtPrecision?: TrackerEventAtPrecision;
  manualStatusAt: string | null;
  archivedAt: string | null;
  events: TrackerEvent[];
  /**
   * Where the mailbox check stands on the receipt email for the send Nestor
   * recorded; null when Nestor recorded no confirmed send (a role added by hand).
   */
  mailboxReceipt: MailboxReceiptState | null;
  /** Identifies the exact send that was in scope when this read started. */
  sendInScope: { applicationId: number; sendNo: number } | null;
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

function normalizeKeyPart(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

// Reply and forward markers mail clients prepend (English, German, Nordic,
// Dutch, Romance, Polish, Turkish and others), optionally numbered ("Re[2]:").
const SUBJECT_PREFIX_RE =
  /^(?:\s*(?:re|fw|fwd|aw|wg|sv|vs|vb|antw|rif|r|tr|enc|res|rv|odp|pd|ynt|yn|atb)\s*(?:\[\d+\]|\(\d+\))?\s*:\s*)+/iu;

/** The subject without reply/forward prefixes, case and spacing. */
function normalizeReplySubject(subject: string): string {
  const normalized = normalizeKeyPart(subject);
  return (
    normalizeKeyPart(normalized.replace(SUBJECT_PREFIX_RE, "")) || normalized
  );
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
    const part = (type: string) =>
      parts.find((entry) => entry.type === type)?.value;
    const [year, month, day] = [part("year"), part("month"), part("day")];
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {
    // An unknown zone falls back to UTC below.
  }
  return new Date(ms).toISOString().slice(0, 10);
}

/** Milliseconds the zone's wall clock is ahead of UTC at an instant. */
function zoneOffsetMs(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(ms);
  const part = (type: string) =>
    Number(parts.find((entry) => entry.type === type)?.value);
  const wall = Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  );
  return wall - Math.floor(ms / 1000) * 1000;
}

/** 12:00 on a calendar day in the person's time zone (UTC if it is unknown). */
function middayInZone(day: string, timeZone: string | undefined): number {
  const [year, month, date] = day.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const wallNoon = Date.UTC(year, month - 1, date, 12);
  try {
    const zone = timeZone?.trim() || "UTC";
    const first = wallNoon - zoneOffsetMs(wallNoon, zone);
    return wallNoon - zoneOffsetMs(first, zone);
  } catch {
    return wallNoon;
  }
}

const ISO_DAY_PREFIX_RE = /^(\d{4})-(\d{2})-(\d{2})(?!\d)/u;
const OFFSET_DATE_TIME_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/iu;

/**
 * When a reported message arrived, as precisely as the mailbox showed it.
 * Never more precise than the reader's facts: an exact moment when it gave
 * one (receivedAt, or a messageDate with a time and offset); otherwise the
 * calendar day of a YYYY-MM-DD messageDate, stored as midday that day in the
 * person's time zone and never later than `now`; otherwise unknown, stored as
 * `now` and marked so.
 */
function replyEventTime(
  finding: Pick<ReplyCheckFinding, "receivedAt" | "messageRef">,
  timeZone: string | undefined,
  now: number,
): {
  at: number;
  precision: TrackerEventAtPrecision | null;
  day: string | null;
} {
  const received = parseTimestamp(finding.receivedAt);
  if (received !== null) {
    return {
      at: received,
      precision: null,
      day: dayInZone(received, timeZone),
    };
  }
  const raw = finding.messageRef.messageDate.normalize("NFKC").trim();
  if (OFFSET_DATE_TIME_RE.test(raw)) {
    const exact = parseTimestamp(raw);
    if (exact !== null) {
      return { at: exact, precision: null, day: dayInZone(exact, timeZone) };
    }
  }
  const match = ISO_DAY_PREFIX_RE.exec(raw);
  if (match) {
    const [day, year, month, date] = match as unknown as [
      string,
      string,
      string,
      string,
    ];
    const check = new Date(
      Date.UTC(Number(year), Number(month) - 1, Number(date)),
    );
    if (
      check.getUTCFullYear() === Number(year) &&
      check.getUTCMonth() === Number(month) - 1 &&
      check.getUTCDate() === Number(date)
    ) {
      return {
        at: Math.min(middayInZone(day, timeZone), now),
        precision: "day",
        day,
      };
    }
  }
  return { at: now, precision: "unknown", day: null };
}

/**
 * The calendar day a message arrived, in the person's time zone. The list
 * view can show only a date while the open thread shows the full time; both
 * name the same day, so both map to the same key.
 */
function replyMessageDay(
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
function computeReplyFingerprint(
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

type BoardFingerprintInput = Pick<
  ReplyCheckFinding,
  "jobId" | "outcome" | "dueAt"
>;

/**
 * One-way fingerprint for an application status a signed-in job board showed.
 * A board shows where an application stands, not a dated message, so its
 * identity is the role and that outcome only: the board's wording, a missing
 * or changed date and repeated checks all map to the same key, and an undone
 * board change stays undone. A reschedule also keys on the new time, as mail
 * does. Kept apart from mail fingerprints, so neither hides the other.
 */
function computeBoardFingerprint(finding: BoardFingerprintInput): string {
  const dueAt = parseTimestamp(finding.dueAt);
  const payload = JSON.stringify([
    "board-v1",
    finding.jobId,
    finding.outcome,
    finding.outcome === "interview_rescheduled" && dueAt !== null
      ? Math.floor(dueAt / 60_000)
      : null,
  ]);
  return createHash("sha256").update(payload).digest("hex");
}

/** The dedupe key a finding from `source` is recorded under. */
function replyFindingFingerprint(
  finding: ReplyFingerprintInput,
  timeZone: string | undefined,
  source: TrackerReplySource,
): string {
  return source === "board"
    ? computeBoardFingerprint(finding)
    : computeReplyFingerprint(finding, timeZone);
}

/** The fingerprint earlier versions stored, so their records still count. */
function computeLegacyReplyFingerprint(finding: ReplyFingerprintInput): string {
  const { subjectKey, messageDate } = finding.messageRef;
  const received =
    parseTimestamp(finding.receivedAt) ?? parseTimestamp(messageDate);
  const payload = JSON.stringify([
    finding.jobId,
    normalizeKeyPart(subjectKey),
    received === null
      ? normalizeKeyPart(messageDate)
      : Math.floor(received / 1000),
  ]);
  return createHash("sha256").update(payload).digest("hex");
}

function processedReplyRecord(
  store: JobStore,
  finding: ReplyFingerprintInput,
  timeZone: string | undefined,
  source: TrackerReplySource,
): { event_id: number | null } | undefined {
  if (source === "board") {
    return store
      .sql("SELECT event_id FROM tracker_reply_dedupe WHERE fingerprint = ?")
      .get(computeBoardFingerprint(finding)) as
      | { event_id: number | null }
      | undefined;
  }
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

/**
 * Whether a check already recorded (or the person undid) this message, or,
 * for `source` "board", this role's board status.
 */
export function isReplyMessageProcessed(
  store: JobStore,
  finding: ReplyFingerprintInput,
  timeZone?: string,
  source: TrackerReplySource = "mailbox",
): boolean {
  return processedReplyRecord(store, finding, timeZone, source) !== undefined;
}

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

function possibleMatches(store: JobStore): ReplyCheckPossibleMatch[] {
  const rows = store
    .sql(
      `SELECT a.id, a.outcome, a.title AS reply_title, a.summary, a.at,
            a.at_precision, a.due_at, a.place, a.keep_current_status, a.recorded_at,
            j.id AS jobId, j.title, j.company
     FROM tracker_reply_ambiguous a
     JOIN tracker_reply_candidates c ON c.message_index = a.id
     JOIN jobs j ON j.id = c.job_id
     ORDER BY a.id, j.id`,
    )
    .all() as Array<{
    id: number;
    outcome: ReplyCheckOutcome | null;
    reply_title: string | null;
    summary: string | null;
    at: number | null;
    at_precision: TrackerEventAtPrecision | null;
    due_at: number | null;
    place: string | null;
    keep_current_status: number;
    recorded_at: number;
    jobId: number;
    title: string;
    company: string;
  }>;
  const groups = new Map<number, ReplyCheckPossibleMatch>();
  for (const {
    id,
    outcome,
    reply_title,
    summary,
    at,
    at_precision,
    due_at,
    place,
    keep_current_status,
    recorded_at,
    ...role
  } of rows) {
    const group = groups.get(id) ?? {
      id,
      outcome,
      title: reply_title,
      summary,
      occurredAt: at !== null && at_precision !== "unknown" ? toIso(at) : null,
      ...(at !== null && at_precision === "day"
        ? { occurredAtPrecision: "day" as const }
        : {}),
      dueAt: due_at === null ? null : toIso(due_at),
      place,
      ...(keep_current_status === 1 ? { keepCurrentStatus: true } : {}),
      foundAt: toIso(recorded_at),
      roles: [],
    };
    group.roles.push(role);
    groups.set(id, group);
  }
  return [...groups.values()];
}

function changesToReview(store: JobStore) {
  return store
    .sql(
      `SELECT COUNT(*) AS count, COALESCE(MAX(undo_id), 0) AS through
     FROM tracker_reply_changes
     WHERE source = 'mailbox' AND undo_id > COALESCE(
       (SELECT reviewed_through FROM tracker_reply_checks WHERE id = 1), 0)`,
    )
    .get() as { count: number; through: number };
}

export function readReplyCheckState(store: JobStore): ReplyCheckState {
  const row = store
    .sql("SELECT * FROM tracker_reply_checks WHERE id = 1")
    .get() as StoredReplyCheckRow | undefined;
  // Counts belong to this attempt. Unattributed replies and unreviewed
  // changes stay until the person settles them, whatever later checks find.
  const matches = possibleMatches(store);
  const review = changesToReview(store);
  const kept = {
    ...(matches.length ? { possibleMatches: matches } : {}),
    ...(review.count ? { changesToReview: review } : {}),
  };
  if (!row) return { ...DEFAULT_REPLY_CHECK_STATE, ...kept };
  return {
    status: row.status,
    startedAt: row.started_at === null ? null : toIso(row.started_at),
    finishedAt: row.finished_at === null ? null : toIso(row.finished_at),
    checkedApplications: row.checked_applications,
    updatedApplications: row.updated_applications,
    addedEvents: row.added_events,
    updatedEvents: row.updated_events,
    ambiguousCount: row.ambiguous_count,
    ...kept,
    undoId:
      row.undo_id !== null &&
      store
        .sql("SELECT 1 FROM tracker_reply_changes WHERE undo_id = ? LIMIT 1")
        .get(row.undo_id)
        ? row.undo_id
        : null,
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
function mailboxRootUrl(url: string | null | undefined): string | null {
  const parsed = url ? URL.parse(url.trim()) : null;
  if (
    !parsed ||
    (parsed.protocol !== "https:" && parsed.protocol !== "http:")
  ) {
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
      row?.full_check_started_at == null
        ? null
        : toIso(row.full_check_started_at),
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
 * A confirmed send's receipt-email state. A receipt the apply run itself
 * already saw in the mailbox (its receipt check investigations) or a later
 * reply from the employer counts as observed, so the scheduled check never
 * looks for it again.
 */
const MAILBOX_RECEIPT_STATE = `CASE
  WHEN a.state <> 'submitted' OR a.submitted_at IS NULL THEN NULL
  WHEN r.result = 'receipt_observed' OR ${employerMailAfterSend("e.id")} IS NOT NULL THEN 'receipt_observed'
  WHEN json_valid(a.submission_outcome_json) AND EXISTS (
    SELECT 1 FROM json_each(a.submission_outcome_json, '$.evidence') e,
      json_each(e.value, '$.receiptCheck.investigations') i
    WHERE json_extract(i.value, '$.channel') = 'mailbox'
      AND json_extract(i.value, '$.result') = 'receipt_observed'
  ) THEN 'receipt_observed'
  ELSE COALESCE(r.result, 'awaiting') END`;

/**
 * Sent tracked applications eligible for mailbox reply checking.
 * Strictly excludes `applying` and `not_sent` so Apply work and receipt checks stay untouched.
 */
export function eligibleApplicationsForReplyCheck(
  store: JobStore,
  jobIds?: readonly number[],
): ReplyCheckEligibleApplication[] {
  const { sql } = store;
  // A receipt is looked up for one send, so each sent application's send is
  // named first. One that cannot be named now is checked again next time.
  try {
    ensureSendRecords(store);
  } catch (error) {
    console.error("[send records] sent applications were not recorded", error);
  }
  const rows = sql(
    `SELECT t.job_id, j.company, j.title, j.location, j.url, j.apply_url,
            t.status, t.status_source, t.status_reply_source, t.applied_at, t.status_at,
            ${TRACKER_STATUS_PRECISION}, t.manual_status_at, t.archived_at,
            ${MAILBOX_RECEIPT_STATE} AS mailbox_receipt,
            a.id AS application_id, p.send_no
     FROM tracker t
     JOIN jobs j ON j.id = t.job_id
     LEFT JOIN applications a ON a.job_id = t.job_id
     LEFT JOIN application_standing_sends p ON ${STANDING_SEND_OF_ROW}
     LEFT JOIN application_mailbox_receipts r
       ON r.application_id = a.id AND r.send_no = p.send_no
     WHERE t.status NOT IN ('applying', 'not_sent')
       ${jobIds?.length ? "AND t.job_id IN (SELECT value FROM json_each(?))" : ""}
     ORDER BY (t.archived_at IS NOT NULL) ASC, COALESCE(t.applied_at, t.status_at) DESC, t.job_id DESC`,
  ).all(
    ...(jobIds?.length ? [JSON.stringify([...new Set(jobIds)])] : []),
  ) as (StoredTrackerRow & {
    location: string;
    url: string;
    apply_url: string | null;
    status_reply_source: TrackerReplySource | null;
    applied_at: number | null;
    status_at_precision: TrackerEventAtPrecision | null;
    mailbox_receipt: MailboxReceiptState | null;
    application_id: number | null;
    send_no: number | null;
  })[];

  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.job_id);
  const eventsByJob = new Map<number, TrackerEvent[]>();
  const eventRows = sql(
    `SELECT ${TRACKER_EVENT_COLUMNS} FROM tracker_events e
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
    statusSource: trackerStatusSource(
      row.status_source,
      row.status_reply_source,
    ),
    appliedAt: row.applied_at === null ? null : toIso(row.applied_at),
    statusAt: toIso(row.status_at),
    ...(row.status_at_precision
      ? { statusAtPrecision: row.status_at_precision }
      : {}),
    manualStatusAt:
      row.manual_status_at === null ? null : toIso(row.manual_status_at),
    archivedAt: row.archived_at === null ? null : toIso(row.archived_at),
    events: eventsByJob.get(row.job_id) ?? [],
    mailboxReceipt: row.mailbox_receipt,
    sendInScope:
      row.mailbox_receipt && row.application_id !== null && row.send_no !== null
        ? { applicationId: row.application_id, sendNo: row.send_no }
        : null,
  }));
}

/**
 * Records what a mailbox check found for sent applications' receipt emails,
 * each for the send it was looked up for. One whose application has another
 * send by now (sent again, or a report taken back and made again while the
 * check ran) is dropped. A seen receipt is never downgraded by a later check
 * that did not see it. Returns how many receipts were newly seen.
 */
export function recordMailboxReceipts(
  store: JobStore,
  input: {
    receipts: readonly ReplyCheckReceipt[];
    applications: readonly Pick<
      ReplyCheckEligibleApplication,
      "jobId" | "sendInScope"
    >[];
    now: number;
  },
): number {
  if (input.receipts.length === 0) return 0;
  const sends = new Map(
    input.applications.map((item) => [item.jobId, item.sendInScope]),
  );
  let observed = 0;
  store.transaction(() => {
    for (const receipt of input.receipts) {
      const app = sends.get(receipt.jobId);
      if (!app) continue;
      const receivedAt = parseTimestamp(receipt.receivedAt);
      const changed = store
        .sql(
          `INSERT INTO application_mailbox_receipts
             (application_id, attempt, send_no, result, received_at, checked_at)
           SELECT a.id, a.attempt, p.send_no, ?, ?, ? FROM applications a
           JOIN application_standing_sends p ON ${STANDING_SEND_OF_ROW}
           WHERE a.id=? AND a.job_id=? AND a.submitted_at IS NOT NULL AND p.send_no=?
           ON CONFLICT (application_id) DO UPDATE SET
             attempt = excluded.attempt, send_no = excluded.send_no, result = excluded.result,
             received_at = excluded.received_at, checked_at = excluded.checked_at
           WHERE application_mailbox_receipts.send_no IS NOT excluded.send_no
             OR application_mailbox_receipts.result <> 'receipt_observed'`,
        )
        .run(
          receipt.result,
          receivedAt,
          input.now,
          app.applicationId,
          receipt.jobId,
          app.sendNo,
        );
      if (changed.changes && receipt.result === "receipt_observed")
        observed += 1;
    }
  });
  return observed;
}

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

type ReplyStoreDeps = {
  invalidateEmployerFitsForJobs: (jobIds: readonly number[]) => void;
  changed: (ids: number[] | null) => void;
};

/** Removes unattributed replies a later recording or the person settled. */
function forgetPossibleMatches(store: JobStore, ids: readonly number[]): void {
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

const ASSIGNED_TITLE: Record<ReplyCheckOutcome, string> = {
  replied: "Employer reply",
  assessment: "Assessment invitation",
  assessment_completed: "Assessment completed",
  interview: "Interview invitation",
  interview_rescheduled: "Interview rescheduled",
  offer: "Offer received",
  rejected: "Application rejected",
};

type StoredAmbiguousRow = {
  id: number;
  recorded_at: number;
  outcome: ReplyCheckOutcome | null;
  title: string | null;
  summary: string | null;
  at: number | null;
  at_precision: TrackerEventAtPrecision | null;
  at_day: string | null;
  due_at: number | null;
  place: string | null;
  keep_current_status: number;
};

type StoredAssignedPossibleMatchUndo = {
  undo_id: number;
  ambiguous_id: number;
  recorded_at: number;
  outcome: ReplyCheckOutcome;
  title: string | null;
  summary: string | null;
  at: number | null;
  at_precision: TrackerEventAtPrecision | null;
  at_day: string | null;
  due_at: number | null;
  place: string | null;
  keep_current_status: number;
  candidates_json: string;
};

export function readAssignedPossibleMatchUndo(
  store: JobStore,
  undoId: number,
): StoredAssignedPossibleMatchUndo | null {
  return (
    (store
      .sql("SELECT * FROM tracker_reply_assigned_undo WHERE undo_id = ?")
      .get(undoId) as StoredAssignedPossibleMatchUndo | undefined) ?? null
  );
}

/**
 * Restores an ambiguous reply when the person undoes assigning it to a role,
 * clearing its candidate dedupe fingerprints so they can assign it to another
 * candidate role or dismiss it.
 */
export function restoreAssignedPossibleMatch(
  store: JobStore,
  snapshot: StoredAssignedPossibleMatchUndo,
): boolean {
  const { sql } = store;
  const candidates = JSON.parse(snapshot.candidates_json) as Array<{
    jobId: number;
    fingerprint: string | null;
  }>;
  const fingerprints = [
    ...new Set(
      candidates
        .map((candidate) => candidate.fingerprint)
        .filter((fp): fp is string => typeof fp === "string" && fp.length > 0),
    ),
  ];
  if (fingerprints.length > 0) {
    sql(
      "DELETE FROM tracker_reply_dedupe WHERE fingerprint IN (SELECT value FROM json_each(?))",
    ).run(JSON.stringify(fingerprints));
  }
  sql("DELETE FROM tracker_reply_assigned_undo WHERE undo_id = ?").run(
    snapshot.undo_id,
  );
  const liveCandidates = candidates.filter((candidate) =>
    Boolean(sql("SELECT 1 FROM tracker WHERE job_id = ?").get(candidate.jobId)),
  );
  if (liveCandidates.length === 0) return false;
  if (
    fingerprints.length > 0 &&
    sql(
      `SELECT 1 FROM tracker_reply_candidates
       WHERE fingerprint IN (SELECT value FROM json_each(?)) LIMIT 1`,
    ).get(JSON.stringify(fingerprints))
  ) {
    return false;
  }
  const idInUse = Boolean(
    sql("SELECT 1 FROM tracker_reply_ambiguous WHERE id = ?").get(
      snapshot.ambiguous_id,
    ),
  );
  const restoredId = idInUse
    ? Number(
        sql(
          `INSERT INTO tracker_reply_ambiguous
             (recorded_at, outcome, title, summary, at, at_precision, at_day, due_at, place, keep_current_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          snapshot.recorded_at,
          snapshot.outcome,
          snapshot.title,
          snapshot.summary,
          snapshot.at,
          snapshot.at_precision,
          snapshot.at_day,
          snapshot.due_at,
          snapshot.place,
          snapshot.keep_current_status ?? 0,
        ).lastInsertRowid,
      )
    : (sql(
        `INSERT INTO tracker_reply_ambiguous
           (id, recorded_at, outcome, title, summary, at, at_precision, at_day, due_at, place, keep_current_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        snapshot.ambiguous_id,
        snapshot.recorded_at,
        snapshot.outcome,
        snapshot.title,
        snapshot.summary,
        snapshot.at,
        snapshot.at_precision,
        snapshot.at_day,
        snapshot.due_at,
        snapshot.place,
        snapshot.keep_current_status ?? 0,
      ),
      snapshot.ambiguous_id);
  const insertCandidate = sql(
    "INSERT OR IGNORE INTO tracker_reply_candidates (message_index, job_id, fingerprint) VALUES (?, ?, ?)",
  );
  for (const candidate of liveCandidates) {
    insertCandidate.run(restoredId, candidate.jobId, candidate.fingerprint);
  }
  return true;
}

/**
 * Keeps replies a check could not attribute to one role until the person
 * assigns or dismisses them. A reply already recorded, assigned or dismissed
 * for any of its roles is not kept again, and one already waiting is kept
 * once. Returns the reported replies that still await a role.
 */
export function recordAmbiguousReplies(
  store: JobStore,
  input: {
    items: readonly ReplyCheckAmbiguous[];
    timeZone?: string;
    now?: number;
  },
): ReplyCheckAmbiguous[] {
  const { sql } = store;
  const now = input.now ?? Date.now();
  return store.transaction(() => {
    const waiting: ReplyCheckAmbiguous[] = [];
    const groups = () => {
      const rows = sql(
        `SELECT a.id, a.outcome, c.job_id, c.fingerprint
         FROM tracker_reply_ambiguous a
         JOIN tracker_reply_candidates c ON c.message_index = a.id`,
      ).all() as {
        id: number;
        outcome: string | null;
        job_id: number;
        fingerprint: string | null;
      }[];
      const byId = new Map<
        number,
        { known: boolean; jobIds: number[]; fingerprints: string[] }
      >();
      for (const row of rows) {
        const group = byId.get(row.id) ?? {
          known: row.outcome !== null,
          jobIds: [],
          fingerprints: [],
        };
        group.jobIds.push(row.job_id);
        if (row.fingerprint) group.fingerprints.push(row.fingerprint);
        byId.set(row.id, group);
      }
      return byId;
    };
    const roleKey = (ids: readonly number[]) =>
      [...ids].sort((a, b) => a - b).join(",");
    for (const item of input.items) {
      const jobIds = [...new Set(item.candidateJobIds)].filter((jobId) =>
        sql("SELECT 1 FROM tracker WHERE job_id = ?").get(jobId),
      );
      if (!jobIds.length) continue;
      const pending = groups();
      const key = roleKey(jobIds);
      const facts =
        item.outcome && item.messageRef
          ? { outcome: item.outcome, messageRef: item.messageRef }
          : null;
      if (!facts) {
        // Without what it reported, the same roles name the same reply.
        if (
          [...pending.values()].some(
            (group) => !group.known && roleKey(group.jobIds) === key,
          )
        ) {
          waiting.push(item);
          continue;
        }
      } else {
        const lookups = jobIds.map((jobId) => ({
          jobId,
          outcome: facts.outcome,
          receivedAt: item.receivedAt ?? null,
          dueAt: item.dueAt ?? null,
          messageRef: facts.messageRef,
        }));
        if (
          lookups.some((lookup) =>
            processedReplyRecord(store, lookup, input.timeZone, "mailbox"),
          )
        ) {
          continue;
        }
        const fingerprints = lookups.map((lookup) =>
          computeReplyFingerprint(lookup, input.timeZone),
        );
        if (
          [...pending.values()].some((group) =>
            group.fingerprints.some((fingerprint) =>
              fingerprints.includes(fingerprint),
            ),
          )
        ) {
          waiting.push(item);
          continue;
        }
        // A reply kept before its content was stored is this one, now known.
        forgetPossibleMatches(
          store,
          [...pending]
            .filter(
              ([, group]) => !group.known && roleKey(group.jobIds) === key,
            )
            .map(([id]) => id),
        );
        const arrival = replyEventTime(
          { receivedAt: item.receivedAt ?? null, messageRef: facts.messageRef },
          input.timeZone,
          now,
        );
        const id = Number(
          sql(
            `INSERT INTO tracker_reply_ambiguous
             (recorded_at, outcome, title, summary, at, at_precision, at_day, due_at, place, keep_current_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            now,
            facts.outcome,
            item.title ?? null,
            item.summary ?? null,
            arrival.at,
            arrival.precision,
            arrival.day,
            parseTimestamp(item.dueAt),
            item.place ?? null,
            item.keepCurrentStatus ? 1 : 0,
          ).lastInsertRowid,
        );
        const insert = sql(
          "INSERT INTO tracker_reply_candidates (message_index, job_id, fingerprint) VALUES (?, ?, ?)",
        );
        jobIds.forEach((jobId, index) =>
          insert.run(id, jobId, fingerprints[index]!),
        );
        waiting.push(item);
        continue;
      }
      const id = Number(
        sql("INSERT INTO tracker_reply_ambiguous (recorded_at) VALUES (?)").run(
          now,
        ).lastInsertRowid,
      );
      const insert = sql(
        "INSERT INTO tracker_reply_candidates (message_index, job_id) VALUES (?, ?)",
      );
      for (const jobId of jobIds) insert.run(id, jobId);
      waiting.push(item);
    }
    sql(
      "DELETE FROM tracker_reply_ambiguous WHERE id NOT IN (SELECT message_index FROM tracker_reply_candidates)",
    ).run();
    return waiting;
  });
}

/**
 * Settles one unattributed reply. With a jobId, records it on that role like
 * any reply update (with Undo); with null, dismisses it. Either way every
 * candidate role's fingerprint is kept, so later checks never list it again.
 */
export function resolvePossibleMatch(
  store: JobStore,
  undo: ReturnType<typeof createRowUndo>,
  deps: ReplyStoreDeps,
  input: {
    id: number;
    jobId: number | null;
    now?: number;
    keepCurrentStatus?: boolean;
  },
): {
  resolved: boolean;
  update: ReplyCheckUpdateSummary | null;
  undoId: number | null;
  undoCount: number;
} {
  const { sql } = store;
  const now = input.now ?? Date.now();
  return store.transaction(() => {
    const item = sql("SELECT * FROM tracker_reply_ambiguous WHERE id = ?").get(
      input.id,
    ) as StoredAmbiguousRow | undefined;
    const candidates = sql(
      "SELECT job_id, fingerprint FROM tracker_reply_candidates WHERE message_index = ?",
    ).all(input.id) as { job_id: number; fingerprint: string | null }[];
    if (!item || !candidates.length) {
      return { resolved: false, update: null, undoId: null, undoCount: 0 };
    }
    let applied: ApplyReplyFindingsResult | null = null;
    if (input.jobId !== null) {
      const chosen = candidates.find(
        (candidate) => candidate.job_id === input.jobId,
      );
      if (!chosen) {
        throw new Error(
          "That role isn't one of this reply's possible matches.",
        );
      }
      if (!item.outcome || !chosen.fingerprint) {
        throw new Error(
          "Nestor didn't keep what this older reply said. Dismiss it, then log the reply on the right application.",
        );
      }
      const keepCurrentStatus =
        input.keepCurrentStatus ?? item.keep_current_status === 1;
      applied = applyReplyFindings(store, undo, deps, {
        now,
        findings: [
          {
            jobId: input.jobId,
            outcome: item.outcome,
            title: item.title ?? ASSIGNED_TITLE[item.outcome],
            summary: item.summary,
            receivedAt: null,
            dueAt: item.due_at === null ? null : toIso(item.due_at),
            place: item.place,
            rescheduleEventId: null,
            cancelEventIds: [],
            ...(keepCurrentStatus ? { keepCurrentStatus: true } : {}),
            assigned: {
              fingerprint: chosen.fingerprint,
              arrival:
                item.at === null
                  ? { at: now, precision: "unknown", day: null }
                  : {
                      at: item.at,
                      precision: item.at_precision,
                      day: item.at_day,
                    },
            },
          },
        ],
      });
      if (applied.undoId !== null) {
        sql(
          `INSERT INTO tracker_reply_assigned_undo (
             undo_id, ambiguous_id, recorded_at, outcome, title, summary,
             at, at_precision, at_day, due_at, place, keep_current_status, candidates_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          applied.undoId,
          item.id,
          item.recorded_at,
          item.outcome,
          item.title,
          item.summary,
          item.at,
          item.at_precision,
          item.at_day,
          item.due_at,
          item.place,
          item.keep_current_status ?? 0,
          JSON.stringify(
            candidates.map((candidate) => ({
              jobId: candidate.job_id,
              fingerprint: candidate.fingerprint,
            })),
          ),
        );
      }
    }
    // The person settled it, so the other roles must not receive it later.
    const dismiss = sql(
      `INSERT OR IGNORE INTO tracker_reply_dedupe (fingerprint, job_id, event_id, kind, recorded_at)
       VALUES (?, ?, NULL, 'dismissed', ?)`,
    );
    for (const candidate of candidates) {
      if (candidate.fingerprint && candidate.job_id !== input.jobId) {
        dismiss.run(candidate.fingerprint, candidate.job_id, now);
      }
    }
    forgetPossibleMatches(store, [input.id]);
    if (!applied?.updates.length)
      deps.changed(candidates.map((candidate) => candidate.job_id));
    return {
      resolved: true,
      update: applied?.updates[0] ?? null,
      undoId: applied?.undoId ?? null,
      undoCount: applied?.undoCount ?? 0,
    };
  });
}

/** Marks mailbox changes through an undo id reviewed; Undo stays available. */
export function reviewReplyChanges(
  store: JobStore,
  through: number,
): ReplyCheckState {
  store.transaction(() => {
    store
      .sql(
        `INSERT INTO tracker_reply_checks (id, status) VALUES (1, 'idle')
       ON CONFLICT (id) DO NOTHING`,
      )
      .run();
    store
      .sql(
        "UPDATE tracker_reply_checks SET reviewed_through = MAX(reviewed_through, ?) WHERE id = 1",
      )
      .run(through);
    store.notify({
      cause: "tracker",
      stages: ["applied"],
      ids: null,
      searchId: null,
    });
  });
  return readReplyCheckState(store);
}
