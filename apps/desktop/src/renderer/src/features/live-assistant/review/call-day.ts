import type { LiveSession } from "@nestor/contracts";
import { formatDate, formatDateTime } from "@renderer/lib/format-date";

const row = ({ job, title, startedAt }: LiveSession) =>
  [job?.company, title, formatDate(startedAt)].join("\n");

/** The day of a call in a list, with the time when another row would read the same. */
export const callDay = (call: LiveSession, list: readonly LiveSession[]) =>
  list.some((other) => other.id !== call.id && row(other) === row(call))
    ? formatDateTime(call.startedAt)
    : formatDate(call.startedAt);
