import { type TrackerEvent, type TrackerRow } from "@nestor/contracts";
import { isScheduleKind } from "./schedule-model";
import { describeDue, describeDueDateOnly } from "./tracker-format";

export function applicationNextStep({
  row,
  events,
}: {
  row: TrackerRow;
  events: readonly TrackerEvent[];
}) {
  // The open entry the row's next step comes from, for its kind and
  // precision: an interview that already happened awaits its outcome and a
  // passed deadline is past due, never "Due now" hours later.
  const nextMatches = row.nextAt
    ? events.filter(
        (event) =>
          !event.doneAt &&
          event.dueAt === row.nextAt &&
          event.title === row.nextTitle,
      )
    : [];
  const nextEvent =
    nextMatches.find((event) => event.dueAtPrecision === "day") ??
    nextMatches[0];
  const nextKind =
    nextEvent && isScheduleKind(nextEvent.kind) ? nextEvent.kind : undefined;
  const nextDay =
    row.nextAt && nextEvent?.dueAtPrecision === "day"
      ? describeDueDateOnly(row.nextAt, Date.now(), { kind: nextKind })
      : null;
  // The full date and time follow a timed label, so it never repeats the day.
  const nextLabel = row.nextAt
    ? (nextDay?.label ??
      describeDue(row.nextAt, Date.now(), {
        kind: nextKind,
        passedDay: false,
      }))
    : "";

  return { nextLabel, nextDay };
}
