import type { LiveSession } from "@nestor/contracts";
import { formatDate, formatDateTime } from "@renderer/lib/format-date";

const row = ({ job, title, startedAt }: LiveSession) =>
  [job?.company, title, formatDate(startedAt)].join("\n");

/**
 * The day of a call in a list, with the time when another row would read the
 * same. Nothing when its name says it, as the one Nestor gives a call does.
 */
export function callDay(call: LiveSession, list: readonly LiveSession[]) {
  const day = formatDate(call.startedAt);
  if (call.title.includes(day)) return "";
  return list.some((other) => other.id !== call.id && row(other) === row(call))
    ? formatDateTime(call.startedAt)
    : day;
}
