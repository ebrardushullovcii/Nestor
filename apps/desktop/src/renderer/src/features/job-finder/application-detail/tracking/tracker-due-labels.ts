import { dayName } from "@renderer/lib/day-names";
import { formatTime } from "@renderer/lib/format-date";
import { dayKey } from "./schedule-calendar";

/** The person's calendar day a moment falls on, as a whole day number. */
function localDay(ms: number): number {
  const date = new Date(ms);
  return (
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000
  );
}

/** The kind of a dated entry, when the caller knows it. */
type DueKind = "interview" | "assessment" | "reminder";

interface DueOptions {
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
    ? `Past due · ${dayName(new Date(at), new Date(now))}`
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
  const label =
    days < 0
      ? describePassed(due.getTime(), now, options)
      : dayName(due, new Date(now));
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
 * 24-hour spans. Upcoming entries show the day. The existing status words
 * keep their timing: "Due now" close to the scheduled time, then "Started"
 * or "Awaiting outcome" for an interview and "Past due" for other entries.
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
  return dayName(new Date(at), new Date(now));
}

/** The time under the status label, including the day when the label omits it. */
export function describeDueTime(
  iso: string | null,
  now = Date.now(),
  options: DueOptions = {},
): string {
  if (!iso) return "";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const time = formatTime(at);
  const earlierDay = localDay(at) < localDay(now);
  const labelNamesDay =
    options.kind !== "interview" &&
    options.passedDay !== false &&
    now - at > DUE_NOW_MS;
  return earlierDay && !labelNamesDay
    ? `${dayName(new Date(at), new Date(now))}, ${time}`
    : time;
}
