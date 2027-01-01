import { type TrackerEvent } from "@nestor/contracts";
import { dayKey, fromDateTimeInputs, toTimeInput } from "./schedule-model";

/** A local form value. Cutting a UTC ISO string can change the calendar day. */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${dayKey(date)}T${toTimeInput(date)}`;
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
export interface DateTimeValue {
  date: string;
  time: string;
  dateOnly: boolean;
}
