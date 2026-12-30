import { dayName, dayNameInSentence } from "@renderer/lib/day-names";
import { formatTime } from "@renderer/lib/format-date";

export function siteDay(date: Date): string {
  return dayName(date, new Date());
}

export function siteDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : `${dayNameInSentence(date, new Date())}, ${formatTime(date)}`;
}
