import {
  APPLICATION_NOT_SENT_BY_PERSON,
  CLOSED_TRACKER_STATUSES,
  TRACKER_QUIET_DAYS,
  TRACKER_STATUS_LABEL,
  type ApplicationModelWait,
  type ApplicationWorkState,
  type JobChange,
  type TrackerEvent,
  type TrackerFilterStatus,
  type TrackerRow,
  type TrackerStatus,
  type TrackerStatusCounts,
} from "@nestor/contracts";

import {
  formatDate,
  formatDateTime,
  formatTime,
} from "@renderer/lib/format-date";
import { APPLICATION_WORK_TONE } from "@renderer/features/job-finder/lib/application-status-tone";
import { effectiveApplicationWorkState } from "@renderer/features/job-finder/lib/application-work-state";
import type { BadgeTone } from "@renderer/features/job-finder/lib/job-finder-types";
import type { DateTimeValue } from "@renderer/features/schedule/schedule-event-fields";
import {
  dayKey,
  fromDateTimeInputs,
  toTimeInput,
  weekdayShortName,
} from "@renderer/features/schedule/schedule-model";
import { eventStatusLabel, isTrackedRoundKind } from "./event-outcome";
import { aiAccessWait } from "./ai-access-wait";

/** The tracker includes queued/unsent applications as well as sent ones. */
export function affectsTracker(change: JobChange): boolean | "immediate" {
  // Keep edits, Undo and receipt checks in sync with the detail pane.
  // Frequent form edits and model progress still use the coalesced refresh.
  if (change.cause === "tracker" || change.deliveryChanged) return "immediate";
  return (
    change.cause === "application" ||
    change.cause === "application_progress" ||
    change.stages.includes("resume") ||
    change.stages.includes("applied")
  );
}

/** The board's columns and the list's status chips, in pipeline order. */
export const STAGE_GROUPS: readonly {
  id: string;
  label: string;
  statuses: readonly TrackerFilterStatus[];
  /** Shown only while it has applications (a chip, an option, a column). */
  onlyWhenAny?: boolean;
  /** What its count counts, where a nearby number could read as the same. */
  hint: string;
}[] = [
  {
    id: "applying",
    label: "Applying",
    statuses: ["applying"],
    hint: "Applications queued or in progress, including forms being filled in.",
  },
  {
    id: "ready",
    label: "Ready",
    statuses: ["ready"],
    onlyWhenAny: true,
    hint: "Filled-in applications ready for you to send",
  },
  {
    id: "needs_you",
    label: "Waiting",
    statuses: ["needs_you"],
    onlyWhenAny: true,
    hint: "Applications waiting for an answer, a browser step or a receipt check. Includes unconfirmed sends.",
  },
  // Terminal attempts have their own place, separate from active work.
  {
    id: "not_sent",
    label: TRACKER_STATUS_LABEL.not_sent,
    statuses: ["not_sent"],
    hint: "Applications that stopped before sending, including skipped jobs and failed attempts.",
    onlyWhenAny: true,
  },
  {
    id: "applied",
    label: "Awaiting reply",
    statuses: ["applied"],
    hint: "Sent applications still awaiting a reply, interview, or decision. Sidebar counts all recorded applications.",
  },
  {
    id: "replied",
    label: "Heard back",
    statuses: ["replied"],
    hint: "Applications with an employer reply and no later stage recorded.",
  },
  {
    id: "assessment",
    label: "Assessment",
    statuses: ["assessment"],
    hint: "Applications at the test or assessment stage.",
  },
  {
    id: "interview",
    label: "Interview",
    statuses: ["interview"],
    hint: "Applications at the interview stage.",
  },
  {
    id: "offer",
    label: "Offer",
    statuses: ["offer"],
    hint: "Applications with an offer.",
  },
  {
    id: "closed",
    label: "Closed",
    statuses: CLOSED_TRACKER_STATUSES,
    hint: "Applications marked rejected, withdrawn or no reply.",
  },
];

/**
 * Each stage's mark, from the stage colours Home uses, so a stage looks the
 * same on Home and on the board, and each told apart by shape as well as
 * hue: Applying is a dashed ring (not sent yet), Applied a solid grey dot,
 * Closed an empty ring (over), and every live stage its own hue.
 */
export const STAGE_DOT: Record<
  string,
  { fill: string; edge?: string; ring?: "solid" | "dashed" }
> = {
  applying: {
    fill: "transparent",
    edge: "var(--chart-waiting)",
    ring: "dashed",
  },
  ready: {
    fill: "transparent",
    edge: "var(--primary-fill)",
    ring: "solid",
  },
  needs_you: {
    fill: "var(--warning-text)",
  },
  not_sent: {
    fill: "transparent",
    edge: "var(--warning-text)",
    ring: "solid",
  },
  applied: { fill: "var(--chart-waiting)" },
  replied: { fill: "var(--chart-heard-back)" },
  assessment: { fill: "var(--chart-assessment)" },
  interview: { fill: "var(--chart-interview)" },
  offer: { fill: "var(--chart-offer)" },
  closed: {
    fill: "transparent",
    edge: "var(--chart-closed-edge)",
    ring: "solid",
  },
};

/** The statuses a person sets by hand, in order; closing has its own menu. */
export const OPEN_STATUSES: readonly TrackerStatus[] = [
  "applied",
  "replied",
  "assessment",
  "interview",
  "offer",
];

export function countGroup(
  counts: TrackerStatusCounts,
  statuses: readonly TrackerFilterStatus[],
): number {
  return statuses.reduce((sum, status) => sum + (counts[status] ?? 0), 0);
}

/** The groups to offer now: one shown only while it has applications waits. */
export function shownGroups(counts: TrackerStatusCounts) {
  return STAGE_GROUPS.filter(
    (group) => !group.onlyWhenAny || countGroup(counts, group.statuses) > 0,
  );
}

/** True when an unarchived Applied row has gone quiet for at least `quietDays`. */
export function isQuietAppliedRow(
  row: Pick<TrackerRow, "status" | "statusAt" | "archivedAt">,
  quietDays = TRACKER_QUIET_DAYS,
  nowMs = Date.now(),
): boolean {
  if (row.archivedAt || row.status !== "applied") return false;
  const statusMs = Date.parse(row.statusAt);
  if (!Number.isFinite(statusMs)) return false;
  return statusMs <= nowMs - quietDays * 86_400_000;
}

/**
 * The date line under a row's status: "Applying since Nov 2" while Apply
 * actively works on it, "Filled in Nov 2" / "Waiting on you since Nov 2"
 * while it waits on the person, accurate terminal wording once work ended (such as
 * "Tried Nov 2", "Checked Nov 2", "Closed Nov 2", "Blocked Nov 2"), else
 * "Since Nov 2".
 */
export function describeSince(
  row: Pick<TrackerRow, "status" | "work" | "statusAt" | "statusAtPrecision"> &
    Partial<
      Pick<TrackerRow, "attemptedAt" | "workError" | "resumeApprovalRequired">
    >,
): string {
  // Keep month + day together ("Dec 20") so the Status · Since column never
  // orphans a bare day number on a second line.
  const nbDate = (iso: string | null | undefined) =>
    formatDate(iso).replace(/ /gu, "\u00A0");
  const day = nbDate(row.statusAt);
  if (row.status !== "applying" && row.status !== "not_sent")
    return row.statusAtPrecision === "unknown"
      ? `Recorded ${day}`
      : `Since ${day}`;
  const work = effectiveApplicationWorkState({
    state: row.work,
    error: row.workError,
  });
  switch (work) {
    case "failed":
    case "uncertain":
      if (row.attemptedAt) return `Tried ${nbDate(row.attemptedAt)}`;
      if (row.workError === APPLICATION_NOT_SENT_BY_PERSON)
        return `Marked not sent ${day}`;
      if (work === "uncertain") return `Since ${day}`;
      return `Tried ${day}`;
    case "skipped":
      return `Checked ${day}`;
    case "closed":
      return `Closed ${day}`;
    case "blocked":
      return `Blocked ${day}`;
    case "stopped":
      if (row.workError === APPLICATION_NOT_SENT_BY_PERSON) {
        if (row.attemptedAt) return `Tried ${nbDate(row.attemptedAt)}`;
        return `Marked not sent ${day}`;
      }
      return `Stopped ${day}`;
    case "submitted":
      return `Applied ${day}`;
    // Every in-flight Apply row keeps tracker status "applying", but the
    // Applying chip counts only rows Apply is working on: Ready, Needs you
    // (including queued rows held up there) and Not sent have their own
    // chips. The date line follows the work, so a row never says "Applying
    // since" beside "Applying 0".
    case "ready":
      return `Filled in ${day}`;
    case "needs_you":
      return `Waiting since ${day}`;
    case "queued":
      return row.resumeApprovalRequired
        ? `Awaiting approval ${day}`
        : `Queued ${day}`;
    default:
      return row.status === "not_sent"
        ? `Not sent ${day}`
        : `Applying since ${day}`;
  }
}

export const WORK_LABEL: Record<ApplicationWorkState, string> = {
  queued: "Waiting to apply",
  running: "Filling in the form",
  needs_you: "Needs you",
  ready: "Ready to send",
  submitting: "Sending",
  submitted: "Applied",
  stopped: "Stopped",
  // A skip can also mean the posting was ineligible. Only the detail
  // record has evidence of a previous application.
  skipped: "Skipped",
  blocked: "Blocked",
  failed: "Could not apply",
  closed: "Posting closed",
  uncertain: "Sent? Check the site",
};

/**
 * While Apply fills in a form and its AI request has no model output yet:
 * the short chip, the Activity line and the sentence under the badge.
 */
export const MODEL_WAIT_WORDS: Record<
  ApplicationModelWait,
  { label: string; detail: string; hint: string }
> = {
  waiting: {
    label: "Waiting for AI",
    detail: "Waiting for the AI provider",
    hint: "Apply is waiting for the AI provider to answer.",
  },
  reconnecting: {
    label: "Reconnecting to AI",
    detail: "Reconnecting to the AI provider",
    hint: "An AI request failed. Apply is reconnecting to the AI provider.",
  },
};

/** What Apply's work state means for the person, under the badge. */
export const WORK_HINT: Record<ApplicationWorkState, string> = {
  queued: "Apply will get to it soon, and it moves to Applied once sent.",
  running: "Apply is filling in the form.",
  needs_you: "Apply is waiting for an answer from you in Needs you.",
  ready: "Filled in and waiting for you to send it.",
  submitting: "Apply is sending it.",
  submitted: "Sent. It moves to Applied.",
  stopped: "Apply stopped.",
  skipped: "Apply skipped this posting.",
  blocked:
    "The site blocked this browser. Your card is waiting in Needs you with the application link and resume file to finish in your browser.",
  failed: "Apply couldn’t finish this application.",
  closed: "The employer is no longer accepting applications for this posting.",
  uncertain:
    "Apply could not tell whether it went through. Check the site, then say what you found.",
};

export function describeStatus(
  row: Pick<TrackerRow, "status" | "work"> &
    Partial<
      Pick<
        TrackerRow,
        | "stageEventStatus"
        | "workError"
        | "resumeApprovalRequired"
        | "receiptCheckPending"
        | "checkedNotSent"
        | "modelWait"
      >
    >,
): {
  label: string;
  tone: BadgeTone;
} {
  if (row.status === "applying" || row.status === "not_sent") {
    const work = effectiveApplicationWorkState({
      state: row.work,
      error: row.workError,
    });
    if (work === "uncertain" && row.receiptCheckPending)
      return { label: "Receipt check", tone: "active" };
    if (work === "failed" && row.checkedNotSent)
      return { label: TRACKER_STATUS_LABEL.not_sent, tone: "warning" };
    if (work === "queued" && row.resumeApprovalRequired)
      return { label: "Needs resume approval", tone: "warning" };
    if (work === "running" && row.modelWait)
      return {
        label: MODEL_WAIT_WORDS[row.modelWait].label,
        tone: APPLICATION_WORK_TONE.running,
      };
    const paused = work === "failed" && aiAccessWait(row.workError);
    if (paused) return { label: paused.label, tone: "warning" };
    if (
      (work === "failed" || work === "stopped") &&
      row.workError === APPLICATION_NOT_SENT_BY_PERSON
    )
      return { label: TRACKER_STATUS_LABEL.not_sent, tone: "neutral" };
    if (work) {
      return { label: WORK_LABEL[work], tone: APPLICATION_WORK_TONE[work] };
    }
    if (row.status === "not_sent") {
      return { label: TRACKER_STATUS_LABEL.not_sent, tone: "warning" };
    }
    return { label: WORK_LABEL.queued, tone: APPLICATION_WORK_TONE.queued };
  }
  const tone: BadgeTone =
    row.status === "offer"
      ? "positive"
      : row.status === "interview" || row.status === "assessment"
        ? "active"
        : CLOSED_TRACKER_STATUSES.includes(row.status)
          ? "muted"
          : "neutral";
  const stageSubStatus =
    isTrackedRoundKind(row.status) &&
    row.stageEventStatus &&
    row.stageEventStatus !== "open"
      ? eventStatusLabel(row.status, row.stageEventStatus)
      : null;
  return {
    label: stageSubStatus
      ? `${TRACKER_STATUS_LABEL[row.status]} · ${stageSubStatus}`
      : TRACKER_STATUS_LABEL[row.status],
    tone,
  };
}

/** "Nov 2": the shared date wording (`formatDate`). */
export function formatDay(iso: string | null): string {
  return formatDate(iso);
}

/** "Nov 2, 1:08 PM": the shared date and time wording. */
export function formatWhen(iso: string | null): string {
  return formatDateTime(iso);
}

/** A local form value. Cutting a UTC ISO string can change the calendar day. */
export function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${dayKey(date)}T${toTimeInput(date)}`;
}

export function formatEventDue(
  event: Pick<TrackerEvent, "dueAt" | "dueAtPrecision">,
): string {
  if (!event.dueAt) return "";
  return event.dueAtPrecision === "day"
    ? `Due ${formatDay(event.dueAt)}`
    : formatWhen(event.dueAt);
}

export function eventDateFields(
  iso: string | null,
  dateOnly = false,
): DateTimeValue {
  const local = toLocalInput(iso);
  return {
    date: local.slice(0, 10),
    time: dateOnly ? "" : local.slice(11),
    dateOnly,
  };
}

/** Only send a changed date. A text edit must preserve the original instant and move history. */
export function eventScheduleInput(
  { date, time, dateOnly, place }: DateTimeValue & { place: string },
  original?: TrackerEvent,
) {
  const dueAt = fromDateTimeInputs(date, time, dateOnly);
  if (!dueAt) return null;
  const location = place.trim() || null;
  if (original) {
    const previous = eventDateFields(
      original.dueAt,
      original.dueAtPrecision === "day",
    );
    if (
      dateOnly === previous.dateOnly &&
      date === previous.date &&
      time === previous.time
    )
      return { place: location };
  }
  return {
    place: location,
    dueAt,
    dueAtPrecision: dateOnly ? ("day" as const) : null,
  };
}

/** The person's calendar day a moment falls on, as a whole day number. */
function localDay(ms: number): number {
  const date = new Date(ms);
  return (
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000
  );
}

/** The kind of a dated entry, when the caller knows it. */
export type DueKind = "interview" | "assessment" | "reminder";

export interface DueOptions {
  /** Unknown kinds read as deadlines. */
  kind?: DueKind | undefined;
  /**
   * Name an earlier day in a past-due label ("Past due · Nov 2"). Off where
   * the full date already follows the label.
   */
  passedDay?: boolean;
}

/** "Due now" covers only the moments right around an entry's time. */
const DUE_NOW_MS = 15 * 60_000;
/** An interview is likely still going on for an hour after it starts. */
const INTERVIEW_RUNNING_MS = 60 * 60_000;

/**
 * An open entry whose time has passed: an interview that already happened
 * waits for its outcome; a deadline or reminder is past due ("Past due" on
 * its own day, "Past due · Nov 2" from an earlier one, so a weeks-old one
 * never reads as just due). An unknown kind reads as a deadline.
 */
function describePassed(
  at: number,
  now: number,
  { kind, passedDay = true }: DueOptions,
): string {
  if (kind === "interview") return "Awaiting outcome";
  return passedDay && localDay(at) < localDay(now)
    ? `Past due · ${formatDate(at, new Date(now))}`
    : "Past due";
}

/**
 * Date-only deadlines stay current through the whole local calendar day;
 * after it, a date-only interview awaits its outcome and anything else is
 * past due.
 */
export function describeDueDateOnly(
  iso: string,
  now = Date.now(),
  options: DueOptions = {},
) {
  const due = new Date(iso);
  const days = localDay(due.getTime()) - localDay(now);
  const day = formatDate(due, new Date(now));
  const label =
    days < 0
      ? describePassed(due.getTime(), now, options)
      : days === 0
        ? "Today"
        : days === 1
          ? "Tomorrow"
          : `${weekdayShortName(due)} ${day}`;
  return { date: dayKey(due), label, overdue: days < 0 };
}

/**
 * Whether an open entry's time has passed, as Schedule reads it: an
 * interview an hour after it started, anything else once its time is over.
 */
export function isDuePassed(
  iso: string | null,
  now = Date.now(),
  { kind }: DueOptions = {},
): boolean {
  if (!iso) return false;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return false;
  if (kind === "interview") return at + INTERVIEW_RUNNING_MS <= now;
  return at < now;
}

/**
 * How soon the next thing is, by the person's calendar days rather than
 * 24-hour spans: "Today" (later today), "Tomorrow", "In 3 days"; "Due now"
 * only within 15 minutes of its time ("Started" for an interview still
 * likely going on); after that "Awaiting outcome" for an interview and
 * "Past due" (or "Past due · Nov 2" from an earlier day) for anything else.
 * Never "Due now" hours after the time passed.
 */
export function describeDue(
  iso: string | null,
  now = Date.now(),
  options: DueOptions = {},
): string {
  if (!iso) return "";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  if (at <= now) {
    const late = now - at;
    if (late <= DUE_NOW_MS) return "Due now";
    if (options.kind === "interview" && late < INTERVIEW_RUNNING_MS)
      return "Started";
    return describePassed(at, now, options);
  }
  const days = localDay(at) - localDay(now);
  if (days <= 0) return "Today";
  if (days === 1) return "Tomorrow";
  return `In ${days} days`;
}

/**
 * The clock time to show under {@link describeDue}'s word, so the two read
 * as one "when": "10:00 AM" when the word already names the day (Today,
 * Tomorrow, Due now, Past due · Nov 2), "Nov 16, 10:00 AM" under "In 3 days"
 * and under "Awaiting outcome" for an interview from an earlier day.
 */
export function describeDueTime(
  iso: string | null,
  now = Date.now(),
  { kind }: DueOptions = {},
): string {
  if (!iso) return "";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const days = localDay(at) - localDay(now);
  if (at > now && days > 1) return formatDateTime(at);
  if (kind === "interview" && days < 0) return formatDateTime(at);
  return formatTime(at);
}

/** What comes next on an application with nothing scheduled, by its stage. */
const WORK_NEXT: Record<ApplicationWorkState, { text: string; act: boolean }> =
  {
    queued: { text: "Apply fills it in next", act: false },
    running: { text: "Apply is filling it in", act: false },
    needs_you: { text: "Answer in Needs you", act: true },
    ready: { text: "Review it and send", act: true },
    submitting: { text: "Apply is sending it", act: false },
    submitted: { text: "Moves to Applied", act: false },
    stopped: { text: "Review details", act: true },
    skipped: { text: "Review details", act: false },
    blocked: { text: "Finish in your browser from Needs you", act: true },
    failed: { text: "Review details", act: true },
    closed: { text: "Posting closed", act: false },
    uncertain: { text: "Check the site", act: true },
  };

/**
 * A row's next step: the next interview, assessment or reminder when set, else
 * what its stage waits on. `act` marks a step that is the person's to take.
 * Closed applications have none.
 */
export function describeNext(
  row: Pick<TrackerRow, "status" | "work" | "nextAt" | "nextTitle"> &
    Partial<
      Pick<
        TrackerRow,
        | "workError"
        | "statusAt"
        | "archivedAt"
        | "resumeApprovalRequired"
        | "receiptCheckPending"
        | "receiptCheckAt"
        | "modelWait"
      >
    >,
  now = Date.now(),
): { text: string; act: boolean } | null {
  if (row.nextAt)
    return {
      text: `${describeDue(row.nextAt, now)}: ${row.nextTitle ?? ""}`.replace(
        /: $/u,
        "",
      ),
      act: true,
    };
  if (row.status === "applying" || row.status === "not_sent") {
    const work = effectiveApplicationWorkState({
      state: row.work,
      error: row.workError,
    });
    if (work === "uncertain" && row.receiptCheckPending) {
      const checkAtMs = row.receiptCheckAt
        ? Date.parse(row.receiptCheckAt)
        : Number.NaN;
      return {
        text:
          Number.isFinite(checkAtMs) && checkAtMs > now
            ? `Checks delivery after ${describeDueTime(row.receiptCheckAt!, now)}`
            : "Nestor checks delivery automatically",
        act: false,
      };
    }
    if (work === "running" && row.modelWait)
      return { text: "Apply continues when AI responds", act: false };
    if (work === "queued" && row.resumeApprovalRequired)
      return { text: "Review in Shortlisted", act: true };
    const paused = work === "failed" && aiAccessWait(row.workError);
    if (paused) return { text: paused.next, act: paused.needsAction };
    if (work) return WORK_NEXT[work];
    return row.status === "not_sent" ? null : WORK_NEXT.queued;
  }
  if (row.status === "applied") {
    // The "Quiet" filter's rows: weeks without news are the person's call,
    // to follow up or close as No reply.
    if (
      row.statusAt &&
      isQuietAppliedRow(
        {
          status: row.status,
          statusAt: row.statusAt,
          archivedAt: row.archivedAt ?? null,
        },
        TRACKER_QUIET_DAYS,
        now,
      )
    ) {
      const days = Math.floor((now - Date.parse(row.statusAt)) / 86_400_000);
      return { text: `No news for ${days} days`, act: true };
    }
    return { text: "Waiting for a reply", act: false };
  }
  if (CLOSED_TRACKER_STATUSES.includes(row.status)) return null;
  return { text: "No next step set", act: false };
}
