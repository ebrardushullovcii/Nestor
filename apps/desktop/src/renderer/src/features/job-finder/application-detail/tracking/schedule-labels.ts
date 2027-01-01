import { dayName } from "@renderer/lib/day-names";
import { formatTime } from "@renderer/lib/format-date";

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

/** The time alongside the same calendar day name used in headings and rows. */
export function shortDayTime(iso: string, now: Date): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${dayName(date, now)} ${formatTime(date)}`;
}
