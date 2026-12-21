import type {
  ScheduleEventItem,
  ScheduleUndatedItem,
  TrackerEvent,
} from "@nestor/contracts";

import {
  effectiveEventStatus,
  eventStatusLabel,
  isTrackedRoundKind,
} from "@renderer/features/applications/event-outcome";
import {
  formatDate,
  formatTime,
} from "@renderer/features/job-finder/lib/format-date";

/**
 * Pure grouping and wording for the Schedule screen: which entries are past
 * due, which interviews wait for an outcome, which day each one falls on and
 * how its time reads. No React, no IPC.
 */

export type ScheduleKind = "interview" | "assessment" | "reminder";
export type ScheduleScope = "upcoming" | "past";
export type ScheduleTypeFilter = "all" | ScheduleKind;

export const SCHEDULE_KINDS: readonly ScheduleKind[] = [
  "interview",
  "assessment",
  "reminder",
];

export function isScheduleKind(kind: string): kind is ScheduleKind {
  return kind === "interview" || kind === "assessment" || kind === "reminder";
}

/** Paper and pine tokens only (X1). */
export const KIND_DOT_CLASS: Record<ScheduleKind, string> = {
  interview: "bg-primary",
  assessment: "bg-(--chart-assessment)",
  reminder: "bg-muted-foreground",
};

export const KIND_LABEL: Record<ScheduleKind, string> = {
  interview: "Interview",
  assessment: "Assessment",
  reminder: "Reminder",
};

export const KIND_LEGEND_LABEL: Record<ScheduleKind, string> = {
  interview: "Interview",
  assessment: "Assessment",
  reminder: "Follow-up",
};

export const UNDATED_DOT_CLASS: Record<ScheduleUndatedItem["status"], string> =
  {
    interview: "bg-primary",
    assessment: "bg-(--chart-assessment)",
    offer: "bg-(--chart-offer)",
  };

export const UNDATED_LABEL: Record<ScheduleUndatedItem["status"], string> = {
  interview: "Interview",
  assessment: "Assessment",
  offer: "Offer",
};

/** The kind of entry a role's stage asks for when it still needs a date. */
export const UNDATED_KIND: Record<ScheduleUndatedItem["status"], ScheduleKind> =
  {
    interview: "interview",
    assessment: "assessment",
    offer: "reminder",
  };

export const UNDATED_TITLE: Record<ScheduleUndatedItem["status"], string> = {
  interview: "Interview",
  assessment: "Assessment due",
  offer: "Reply to the offer",
};

// ---------------------------------------------------------------------------
// Days

const pad = (value: number) => String(value).padStart(2, "0");

/** The person's local calendar day, `YYYY-MM-DD`; sorts as text. */
export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function parseDayKey(key: string): Date {
  const [year = 1970, month = 1, day = 1] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Calendar days, safe across daylight-saving changes. */
export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

/** Monday of the week holding `date`, at local midnight. */
export function startOfWeek(date: Date): Date {
  const day = startOfDay(date);
  return addDays(day, -((day.getDay() + 6) % 7));
}

export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

export function addMonths(date: Date, months: number): Date {
  return new Date(date.getFullYear(), date.getMonth() + months, 1);
}

/** Whole calendar days from `from` to `to` (negative in the past). */
export function dayDistance(from: Date, to: Date): number {
  return Math.round(
    (startOfDay(to).getTime() - startOfDay(from).getTime()) / 86_400_000,
  );
}

/** The next Monday strictly after `date`'s day. */
export function nextMonday(date: Date): Date {
  const day = startOfDay(date);
  const ahead = (8 - day.getDay()) % 7 || 7;
  return addDays(day, ahead);
}

// ---------------------------------------------------------------------------
// Events

export function dueDate(event: TrackerEvent): Date | null {
  if (!event.dueAt) return null;
  const date = new Date(event.dueAt);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function isDateOnly(event: TrackerEvent): boolean {
  return event.dueAtPrecision === "day";
}

export function itemDayKey(item: ScheduleEventItem): string | null {
  const due = dueDate(item.event);
  return due ? dayKey(due) : null;
}

/** An interview stays on its day while it is likely still going on. */
const INTERVIEW_RUNNING_MS = 60 * 60_000;

/**
 * Open and already behind: a date-only deadline once its day has ended, an
 * interview an hour after it started, anything else once its time passed.
 */
export function isBehind(event: TrackerEvent, now: Date): boolean {
  const due = dueDate(event);
  if (!due) return false;
  if (isDateOnly(event)) return dayKey(due) < dayKey(now);
  if (event.kind === "interview")
    return due.getTime() + INTERVIEW_RUNNING_MS <= now.getTime();
  return due.getTime() < now.getTime();
}

export function isWebUrl(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function eventKind(item: ScheduleEventItem): ScheduleKind | null {
  return isScheduleKind(item.event.kind) ? item.event.kind : null;
}

export function matchesFilters(
  item: ScheduleEventItem,
  kind: ScheduleTypeFilter,
  text: string,
): boolean {
  const itemKind = eventKind(item);
  if (!itemKind) return false;
  if (kind !== "all" && itemKind !== kind) return false;
  const words = text.toLowerCase().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [
    item.company,
    item.title,
    item.event.title,
    item.event.place ?? "",
  ]
    .join(" ")
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/** Date-only entries first on their day (like all-day events), then by time. */
function compareWithinDay(a: ScheduleEventItem, b: ScheduleEventItem): number {
  const aDay = isDateOnly(a.event) ? 0 : 1;
  const bDay = isDateOnly(b.event) ? 0 : 1;
  if (aDay !== bDay) return aDay - bDay;
  return compareDue(a, b);
}

function compareDue(a: ScheduleEventItem, b: ScheduleEventItem): number {
  const aTime = dueDate(a.event)?.getTime() ?? 0;
  const bTime = dueDate(b.event)?.getTime() ?? 0;
  return aTime - bTime || a.event.id - b.event.id;
}

export interface AgendaDay {
  key: string;
  date: Date;
  items: ScheduleEventItem[];
}

export interface AgendaModel {
  /** Upcoming only: open assessments and reminders whose time has passed. */
  pastDue: ScheduleEventItem[];
  /** Upcoming only: open interviews that already happened. */
  awaiting: ScheduleEventItem[];
  days: AgendaDay[];
  /** Upcoming only: nothing this week while later days have entries. */
  quietWeek: boolean;
  total: number;
}

export function buildAgenda(input: {
  open: readonly ScheduleEventItem[];
  done: readonly ScheduleEventItem[];
  scope: ScheduleScope;
  now: Date;
  kind: ScheduleTypeFilter;
  text: string;
}): AgendaModel {
  const { now, kind, text } = input;
  const keep = (item: ScheduleEventItem) =>
    dueDate(item.event) !== null && matchesFilters(item, kind, text);
  const pastDue: ScheduleEventItem[] = [];
  const awaiting: ScheduleEventItem[] = [];
  const dated: ScheduleEventItem[] = [];

  if (input.scope === "upcoming") {
    for (const item of input.open) {
      if (!keep(item)) continue;
      if (!isBehind(item.event, now)) dated.push(item);
      else if (item.event.kind === "interview") awaiting.push(item);
      else pastDue.push(item);
    }
  } else {
    // Past holds what was completed, only. Open entries whose time passed
    // stay in Upcoming's Past due / Awaiting outcome until marked done, so
    // the two tabs never list the same entry.
    for (const item of input.done) if (keep(item)) dated.push(item);
  }

  const byDay = new Map<string, ScheduleEventItem[]>();
  for (const item of dated) {
    const key = itemDayKey(item);
    if (!key) continue;
    const list = byDay.get(key);
    if (list) list.push(item);
    else byDay.set(key, [item]);
  }
  const keys = [...byDay.keys()].sort();
  if (input.scope === "past") keys.reverse();
  const days = keys.map((key) => ({
    key,
    date: parseDayKey(key),
    items: (byDay.get(key) ?? []).sort(compareWithinDay),
  }));

  pastDue.sort(compareDue);
  awaiting.sort(compareDue);
  const weekEnd = dayKey(addDays(startOfWeek(now), 7));
  const quietWeek =
    input.scope === "upcoming" &&
    days.length > 0 &&
    (days[0]?.key ?? "") >= weekEnd;

  return {
    pastDue,
    awaiting,
    days,
    quietWeek,
    total: pastDue.length + awaiting.length + dated.length,
  };
}

/** Which kinds have an entry on each day, for the mini-month's dots. */
export function kindsByDay(
  items: readonly ScheduleEventItem[],
): Map<string, Set<ScheduleKind>> {
  const map = new Map<string, Set<ScheduleKind>>();
  for (const item of items) {
    const key = itemDayKey(item);
    const kind = eventKind(item);
    if (!key || !kind) continue;
    const set = map.get(key);
    if (set) set.add(kind);
    else map.set(key, new Set([kind]));
  }
  return map;
}

/**
 * The one meeting about to start: the earliest open timed interview starting
 * within the next hour today. At most one row on screen is accented (C4).
 */
export function imminentEventId(
  open: readonly ScheduleEventItem[],
  now: Date,
): number | null {
  let best: { id: number; at: number } | null = null;
  const today = dayKey(now);
  for (const item of open) {
    const event = item.event;
    if (event.kind !== "interview" || isDateOnly(event)) continue;
    const due = dueDate(event);
    if (!due || dayKey(due) !== today) continue;
    const ahead = due.getTime() - now.getTime();
    if (ahead <= 0 || ahead > 60 * 60_000) continue;
    if (!best || due.getTime() < best.at)
      best = { id: event.id, at: due.getTime() };
  }
  return best?.id ?? null;
}

export function minutesUntil(event: TrackerEvent, now: Date): number {
  const due = dueDate(event);
  if (!due) return 0;
  return Math.max(1, Math.ceil((due.getTime() - now.getTime()) / 60_000));
}

// ---------------------------------------------------------------------------
// Wording

/** A formatter rebuilt only when the device's time zone changes (as format-date does). */
function cachedFormat(options: Intl.DateTimeFormatOptions) {
  let built: { format: Intl.DateTimeFormat; zone: string } | null = null;
  return {
    format(date: Date): string {
      const zone = `${new Date(0).getTimezoneOffset()}|${new Date(962409600000).getTimezoneOffset()}`;
      if (built?.zone !== zone)
        built = { format: new Intl.DateTimeFormat(undefined, options), zone };
      return built.format.format(date);
    },
  };
}

const weekdayShort = cachedFormat({ weekday: "short" });
const weekdayLong = cachedFormat({ weekday: "long" });
const monthYear = cachedFormat({ month: "long", year: "numeric" });
const fullDay = cachedFormat({
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});

export function formatMonthYear(date: Date): string {
  return monthYear.format(date);
}

export function formatFullDay(date: Date): string {
  return fullDay.format(date);
}

export function weekdayShortName(date: Date): string {
  return weekdayShort.format(date);
}

/** "Today", "Tomorrow", "Yesterday", a weekday within six days, else "Dec 29". */
export function relativeDayLabel(date: Date, now: Date): string {
  const distance = dayDistance(now, date);
  if (distance === 0) return "Today";
  if (distance === 1) return "Tomorrow";
  if (distance === -1) return "Yesterday";
  if (Math.abs(distance) <= 6) return weekdayShort.format(date);
  return formatDate(date, now);
}

/** A day group's heading: a name, and its date in a muted second part. */
export function dayHeading(
  date: Date,
  now: Date,
): { label: string; detail: string } {
  const distance = dayDistance(now, date);
  const detail = formatDate(date, now);
  if (distance === 0)
    return { label: "Today", detail: `${weekdayShort.format(date)} ${detail}` };
  if (distance === 1)
    return {
      label: "Tomorrow",
      detail: `${weekdayShort.format(date)} ${detail}`,
    };
  if (distance === -1)
    return {
      label: "Yesterday",
      detail: `${weekdayShort.format(date)} ${detail}`,
    };
  return { label: weekdayLong.format(date), detail };
}

/** "Tue 10:00", or "Dec 3 10:00" further away, or "Today 10:00". */
export function shortDayTime(iso: string, now: Date): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${relativeDayLabel(date, now)} ${formatTime(date)}`;
}

export interface TimeCell {
  primary: string;
  secondary?: string;
}

/**
 * The fixed time column. Under a day heading: `10:30` for an interview,
 * `By 18:00` for a deadline, `Due Tue` for a date-only one (never a made-up
 * time). In the Past due / Awaiting outcome sections, which have no day
 * heading, the day comes first.
 */
export function timeCell(
  event: TrackerEvent,
  now: Date,
  context: "day" | "section",
): TimeCell {
  const due = dueDate(event);
  if (!due) return { primary: "" };
  const deadline = event.kind !== "interview";
  const time = formatTime(due);
  const dayLabel = relativeDayLabel(due, now);
  if (isDateOnly(event)) {
    if (!deadline) return { primary: context === "day" ? "All day" : dayLabel };
    return { primary: `Due ${dueDayName(due, now)}` };
  }
  if (context === "day") return { primary: deadline ? `By ${time}` : time };
  return { primary: dayLabel, secondary: deadline ? `By ${time}` : time };
}

/** "today", a weekday within six days ("Tue"), else the date ("Dec 29"). */
function dueDayName(due: Date, now: Date): string {
  const distance = dayDistance(now, due);
  if (distance === 0) return "today";
  if (Math.abs(distance) <= 6) return weekdayShort.format(due);
  return formatDate(due, now);
}

/** The one quiet cue on a row's second line, if any. */
export type RowCue =
  | { kind: "imminent"; text: string }
  | { kind: "status"; text: string }
  | { kind: "moved"; text: string }
  | { kind: "email"; text: string }
  | { kind: "place"; text: string };

const RESCHEDULE_CUE_MS = 48 * 60 * 60_000;

export function rowCue(
  item: ScheduleEventItem,
  now: Date,
  imminent: boolean,
): RowCue | null {
  const event = item.event;
  if (imminent)
    return { kind: "imminent", text: `in ${minutesUntil(event, now)} min` };
  if (isTrackedRoundKind(event.kind)) {
    const status = effectiveEventStatus(event);
    if (status !== "open") {
      return { kind: "status", text: eventStatusLabel(event.kind, status) };
    }
  }
  if (
    event.previousDueAt &&
    event.rescheduledAt &&
    !event.doneAt &&
    !isBehind(event, now)
  ) {
    const movedAt = new Date(event.rescheduledAt).getTime();
    if (
      Number.isFinite(movedAt) &&
      now.getTime() - movedAt <= RESCHEDULE_CUE_MS
    ) {
      const from = shortDayTime(event.previousDueAt, now);
      if (from) return { kind: "moved", text: `Moved from ${from}` };
    }
  }
  if (event.source === "mailbox") return { kind: "email", text: "From email" };
  if (event.place && !isWebUrl(event.place))
    return { kind: "place", text: event.place };
  return null;
}

// ---------------------------------------------------------------------------
// Date inputs

/** `YYYY-MM-DD` for `<input type="date">`. */
export function toDateInput(date: Date): string {
  return dayKey(date);
}

/** `HH:MM` for `<input type="time">`. */
export function toTimeInput(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * The ISO instant stored for a date and time picked in the person's time.
 * A date-only deadline is kept at the end of its local day, so every reader
 * that compares instants (Home, the Assistant's agenda) only calls it overdue
 * once that day is over; its precision says never to show that time.
 */
export function fromDateTimeInputs(
  date: string,
  time: string,
  dateOnly: boolean,
): string | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date);
  if (!day) return null;
  const [, y, m, d] = day;
  if (dateOnly) {
    return new Date(
      Number(y),
      Number(m) - 1,
      Number(d),
      23,
      59,
      59,
    ).toISOString();
  }
  const clock = /^(\d{2}):(\d{2})$/u.exec(time);
  if (!clock) return null;
  const [, hh, mm] = clock;
  return new Date(
    Number(y),
    Number(m) - 1,
    Number(d),
    Number(hh),
    Number(mm),
  ).toISOString();
}

/** The same moment (or the same date, for date-only) on another day. */
export function moveToDay(event: TrackerEvent, day: Date): string | null {
  const due = dueDate(event);
  if (!due) return null;
  return fromDateTimeInputs(
    toDateInput(day),
    toTimeInput(due),
    isDateOnly(event),
  );
}
