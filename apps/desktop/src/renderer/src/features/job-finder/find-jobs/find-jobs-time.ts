import { dayName } from "@renderer/lib/day-names";
import { formatTime } from "@renderer/lib/format-date";

/** Dates in Daily search and fit history use the same day names as the list. */
export function formatFindJobsTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${dayName(date, new Date())}, ${formatTime(date)}`;
}
