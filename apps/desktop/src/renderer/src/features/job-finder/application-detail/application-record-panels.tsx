import {
  type TrackedApplication,
  applicationPageUrl,
  type ApplicationDetails,
  type TrackerRow,
} from "@nestor/contracts";
import { applicationNextStep } from "./application-next-step";
import type {
  applicationDetailState,
  applicationRelatedLinks,
} from "./application-detail-state";

import { type describeDueDateOnly, formatWhen } from "./tracker-format";

import { ApplicationWork } from "./application-work";
import {
  type describeApplyReason,
  type describeStructuredFailure,
  plainApplyReason,
} from "../shared/apply-failure";

import { EvidenceReview } from "./evidence-review";
import { RecordJumps } from "./record-jumps";

export function ApplicationRecordPanels({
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
  const {
    stopReason,
    applyOwned,
    stopCopy,
    structuredOutcome,
    record,
    handedToOwnBrowser,
  } = state;
  const { hideFormLinks } = links;
  const { nextDay, nextLabel } = applicationNextStep({ row, events });
  return (
    <>
      <ApplicationStatusSummary
        stopReason={stopReason}
        applyOwned={applyOwned}
        stopCopy={stopCopy}
        structuredOutcome={structuredOutcome}
        row={row}
        nextLabel={nextLabel}
        nextDay={nextDay}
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
      <ApplicationWork
        applyUrl={applicationPageUrl(job)}
        details={work}
        hideActionNeededLine={
          handedToOwnBrowser && Boolean(row.workError?.trim())
        }
        showStop={!applyOwned}
        trackerStatus={row.status}
      />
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
  nextDay,
}: {
  stopReason: string | null;
  applyOwned: boolean;
  stopCopy: ReturnType<typeof describeApplyReason>;
  structuredOutcome: ReturnType<typeof describeStructuredFailure>;
  row: TrackerRow;
  nextLabel: string;
  nextDay: ReturnType<typeof describeDueDateOnly> | null;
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
          {nextDay ? null : ` · ${formatWhen(row.nextAt)}`}
        </p>
      ) : null}
    </>
  );
}
