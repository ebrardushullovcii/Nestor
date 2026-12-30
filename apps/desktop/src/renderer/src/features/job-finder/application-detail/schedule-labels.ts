import { formatDate, formatTime } from "@renderer/lib/format-date";
import { dayDistance } from "./schedule-calendar";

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

export const weekdayShort = cachedFormat({ weekday: "short" });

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
