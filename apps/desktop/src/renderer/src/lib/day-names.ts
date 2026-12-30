import { formatDate } from "./format-date";

/**
 * How Nestor names a day, in both modules: "Today", "Tomorrow" and
 * "Yesterday" by name, every other day by its date ("Jan 2").
 */
const NEAR_DAYS: Record<number, string> = {
  [-1]: "Yesterday",
  0: "Today",
  1: "Tomorrow",
};

function startOfDay(date: Date): number {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

/** Whole calendar days from `now` to `date`, safe across clock changes. */
function daysAway(date: Date, now: Date): number {
  return Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000);
}

/** "Today", "Tomorrow", "Yesterday" or the date. */
export function dayName(date: Date, now: Date): string {
  return NEAR_DAYS[daysAway(date, now)] ?? formatDate(date, now);
}

/** The day inside a sentence: "today", "tomorrow", "yesterday" or the date. */
export function dayNameInSentence(date: Date, now: Date): string {
  return NEAR_DAYS[daysAway(date, now)]?.toLowerCase() ?? formatDate(date, now);
}

/**
 * A day group's heading: "Today" with "Mon Dec 21" muted beside it, otherwise
 * "Thursday" with "Dec 24" ("Jan 8, 2027" outside this year).
 */
export function dayHeading(
  date: Date,
  now: Date,
): { label: string; detail: string } {
  const detail = formatDate(date, now);
  const near = NEAR_DAYS[daysAway(date, now)];
  if (near) {
    const weekday = date.toLocaleDateString(undefined, { weekday: "short" });
    return { label: near, detail: `${weekday} ${detail}` };
  }
  return {
    label: date.toLocaleDateString(undefined, { weekday: "long" }),
    detail,
  };
}
