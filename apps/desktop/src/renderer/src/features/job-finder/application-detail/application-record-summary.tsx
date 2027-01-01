import type {
  TrackedApplication,
  ApplicationDetails,
  TrackerRow,
  TrackerEvent,
} from "@nestor/contracts";

import type {
  applicationDetailState,
  applicationRelatedLinks,
} from "./application-detail-state";

import {
  type describeApplyReason,
  type describeStructuredFailure,
  plainApplyReason,
} from "../shared/notices/apply-failure";

import { EvidenceReview } from "./record/evidence-review";
import { RecordJumps } from "./record/record-jumps";
import { isScheduleKind } from "./tracking/schedule-model";
import {
  describeDue,
  describeDueDateOnly,
  describeDueTime,
} from "./tracking/tracker-format";

/** What stands in the way or comes next, and how sure the send is. */
export function ApplicationRecordSummary({
  shown,
  state,
  work,
  links,
}: {
  shown: TrackedApplication;
  state: ReturnType<typeof applicationDetailState>;
  work: ApplicationDetails | null;
  links: ReturnType<typeof applicationRelatedLinks>;
}) {
  const { job, row, events } = shown;
  const { stopReason, applyOwned, stopCopy, structuredOutcome, record } = state;
  const { hideFormLinks } = links;
  const { nextTime, nextLabel } = applicationNextStep({ row, events });
  return (
    <>
      <ApplicationStatusSummary
        stopReason={stopReason}
        applyOwned={applyOwned}
        stopCopy={stopCopy}
        structuredOutcome={structuredOutcome}
        row={row}
        nextLabel={nextLabel}
        nextTime={nextTime}
      />
      {work && (record?.sent || hideFormLinks) ? (
        <EvidenceReview
          key={work.application.id}
          details={work}
          job={job}
          hideFormLinks={hideFormLinks}
          jumps={
            record?.sent ? (
              <RecordJumps
                answers={record.card?.answers.length ?? 0}
                letter={Boolean(record.card?.letter)}
              />
            ) : undefined
          }
        />
      ) : null}
    </>
  );
}

function ApplicationStatusSummary({
  stopReason,
  applyOwned,
  stopCopy,
  structuredOutcome,
  row,
  nextLabel,
  nextTime,
}: {
  stopReason: string | null;
  applyOwned: boolean;
  stopCopy: ReturnType<typeof describeApplyReason>;
  structuredOutcome: ReturnType<typeof describeStructuredFailure>;
  row: TrackerRow;
  nextLabel: string;
  nextTime: string;
}) {
  return (
    <>
      {stopReason &&
      !(applyOwned && stopCopy) &&
      structuredOutcome?.kind !== "person_not_sent" &&
      stopReason !== structuredOutcome?.cause ? (
        <p className="min-w-0 whitespace-pre-line wrap-anywhere text-sm text-foreground">
          {stopCopy?.cause ?? plainApplyReason(stopReason)}
        </p>
      ) : null}
      {row.nextAt ? (
        <p className="min-w-0 wrap-anywhere text-sm tabular-nums">
          <span className="font-semibold">{nextLabel}:</span> {row.nextTitle}
          {nextTime ? ` (${nextTime})` : null}
        </p>
      ) : null}
    </>
  );
}

function applicationNextStep({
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
  const now = Date.now();
  const dueOptions = { kind: nextKind };
  const nextDay =
    row.nextAt && nextEvent?.dueAtPrecision === "day"
      ? describeDueDateOnly(row.nextAt, now, dueOptions)
      : null;
  return {
    nextLabel: nextDay?.label ?? describeDue(row.nextAt, now, dueOptions),
    nextTime: nextDay ? "" : describeDueTime(row.nextAt, now, dueOptions),
  };
}
