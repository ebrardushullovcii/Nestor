import {
  APPLICATION_LANE_WORDS,
  CLOSED_TRACKER_STATUSES,
  TRACKER_QUIET_DAYS,
  TRACKER_STATUS_LABEL,
  changesApplicationStatus,
  describeApplicationStatus,
  type ApplicationModelWait,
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
} from "@renderer/features/job-finder/lib/format-date";
import type { BadgeTone } from "@renderer/features/job-finder/lib/job-finder-types";
import type { DateTimeValue } from "@renderer/features/schedule/schedule-event-fields";
import {
  dayKey,
  fromDateTimeInputs,
  toTimeInput,
  weekdayShortName,
} from "@renderer/features/schedule/schedule-model";
import {
  eventStatusLabel,
  isTrackedRoundKind,
} from "./event-outcome";

/** The tracker includes queued/unsent applications as well as sent ones. */
export function affectsTracker(change: JobChange): boolean | "immediate" {
  // Keep edits, Undo and receipt checks in sync with the detail pane.
  // Frequent form edits and model progress still use the coalesced refresh.
  if (change.cause === "tracker" || change.deliveryChanged) return "immediate";
  return (
    // Every write that can move an application between lanes: the one
    // policy each screen that shows a status reads again on.
    changesApplicationStatus(change) ||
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
    label: APPLICATION_LANE_WORDS.working.label,
    statuses: ["applying"],
    hint: APPLICATION_LANE_WORDS.working.hint,
  },
  {
    id: "ready",
    label: APPLICATION_LANE_WORDS.ready.label,
    statuses: ["ready"],
    onlyWhenAny: true,
    hint: APPLICATION_LANE_WORDS.ready.hint,
  },
  // Everything that waits on the person, one lane each: an answer or step in
  // Needs you, a send to check, a resume to approve, a question set aside.
  {
    id: "needs_you",
    label: "Waiting",
    statuses: ["needs_you", "unconfirmed", "awaiting_approval", "parked"],
    onlyWhenAny: true,
    hint: "Applications waiting on you: an answer or step in Needs you, a send to check, a resume to approve, or a question you parked.",
  },
  // Terminal attempts have their own place, separate from active work.
  {
    id: "not_sent",
    label: APPLICATION_LANE_WORDS.not_sent.label,
    statuses: ["not_sent"],
    hint: APPLICATION_LANE_WORDS.not_sent.hint,
    onlyWhenAny: true,
  },
  {
    id: "applied",
    label: "Awaiting reply",
    statuses: ["applied"],
    hint: "Sent applications still awaiting a reply, interview, or decision. Sidebar counts all recorded applications.",
  },
  { id: "replied", label: "Heard back", statuses: ["replied"], hint: "Applications with an employer reply and no later stage recorded." },
  { id: "assessment", label: "Assessment", statuses: ["assessment"], hint: "Applications at the test or assessment stage." },
  { id: "interview", label: "Interview", statuses: ["interview"], hint: "Applications at the interview stage." },
  { id: "offer", label: "Offer", statuses: ["offer"], hint: "Applications with an offer." },
  { id: "closed", label: "Closed", statuses: CLOSED_TRACKER_STATUSES, hint: "Applications marked rejected, withdrawn or no reply." },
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
 * The date line under a row's status: the status's own lead-in from the one
 * words table ("Queued Nov 2", "Filled in Nov 2", "Waiting since Nov 2",
 * "Stopped Nov 2"), else "Since Nov 2". A send being checked or corrected
 * keeps the date it was tried.
 */
export function describeSince(
  row: Pick<
    TrackerRow,
    "status" | "lane" | "reason" | "statusAt" | "statusAtPrecision"
  > &
    Partial<Pick<TrackerRow, "attemptedAt">>,
): string {
  // Keep month + day together ("Dec 20") so the Status · Since column never
  // orphans a bare day number on a second line.
  const nbDate = (iso: string | null | undefined) =>
    formatDate(iso).replace(/ /gu, "\u00A0");
  const day = nbDate(row.statusAt);
  if (row.lane === "sent")
    return row.statusAtPrecision === "unknown" ? `Recorded ${day}` : `Since ${day}`;
  if (row.attemptedAt) return `Tried ${nbDate(row.attemptedAt)}`;
  return `${describeApplicationStatus(row).since} ${day}`;
}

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

/**
 * The badge for a row: its lane's words until it is sent, its hiring stage
 * after. No screen works a status out; this only names the one it was given.
 */
export function describeStatus(
  row: Pick<TrackerRow, "status" | "lane" | "reason"> &
    Partial<Pick<TrackerRow, "stageEventStatus" | "modelWait">>,
): {
  label: string;
  tone: BadgeTone;
} {
  if (row.lane !== "sent") {
    const { label, tone } = describeApplicationStatus(row);
    return row.reason === "filling" && row.modelWait
      ? { label: MODEL_WAIT_WORDS[row.modelWait].label, tone }
      : { label, tone };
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

/**
 * A row's next step: the next interview, assessment or reminder when set, else
 * what its status waits on. `act` marks a step that is the person's to take.
 * Closed applications have none.
 */
export function describeNext(
  row: Pick<
    TrackerRow,
    "status" | "lane" | "reason" | "nextAt" | "nextTitle"
  > &
    Partial<
      Pick<TrackerRow, "statusAt" | "archivedAt" | "receiptCheckAt" | "modelWait">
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
  if (row.lane !== "sent") {
    if (row.reason === "checking_send") {
      const checkAtMs = row.receiptCheckAt ? Date.parse(row.receiptCheckAt) : Number.NaN;
      if (Number.isFinite(checkAtMs) && checkAtMs > now)
        return {
          text: `Checks delivery after ${describeDueTime(row.receiptCheckAt!, now)}`,
          act: false,
        };
    }
    if (row.reason === "filling" && row.modelWait)
      return { text: "Apply continues when AI responds", act: false };
    return describeApplicationStatus(row).next;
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
