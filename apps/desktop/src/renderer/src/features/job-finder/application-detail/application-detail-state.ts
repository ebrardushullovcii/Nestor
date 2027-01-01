import {
  type JobDetail,
  applicationSendNeedsSettling,
  describeApplicationStatus,
  nestorIsSettlingSend,
  type ApplicationDetails,
  type TrackerEvent,
  type TrackerRow,
} from "@nestor/contracts";

import { describeStatus } from "./tracking/tracker-format";
import {
  describeApplyReason,
  describeStructuredFailure,
  type ApplyReasonCopy,
  type StructuredOutcomeCopy,
} from "../shared/notices/apply-failure";
import { isRecordedEmployerForm } from "./job-posting";
import { isTrackedRoundKind } from "./timeline/event-outcome";
import { describeRecord } from "./record/record-description";

function currentApplyState({
  work,
  row,
}: {
  work: ApplicationDetails | null;
  row: TrackerRow;
}) {
  const record = work ? describeRecord(work) : null;
  // Where the application stands comes from the store's one rule. The detail
  // read can be a moment newer than the list row, so it leads when loaded.
  const lane = work?.application.status.lane ?? row.lane;
  const reason = work?.application.status.reason ?? row.reason;
  const hint = describeApplicationStatus({ reason }).hint;
  const applyOwned = lane !== "sent";
  // A send whose outcome is still open. Only the person can settle one in
  // the unconfirmed lane; the others Nestor is settling itself, by a receipt
  // check or by entering the code the site emailed, and ask for nothing.
  const sendToSettle = applicationSendNeedsSettling({ lane });
  const sendOpen = sendToSettle || nestorIsSettlingSend({ reason });
  const couldNotApply = reason === "failed" || reason === "checked_not_sent";
  // Ended by a stop, whoever made it: its own recorded sentence says why.
  const endedByStop =
    lane === "not_sent" &&
    !couldNotApply &&
    reason !== "skipped" &&
    reason !== "closed" &&
    reason !== "blocked" &&
    reason !== "resume_failed" &&
    reason !== "left_shortlist" &&
    reason !== "nothing_open";

  return {
    couldNotApply,
    endedByStop,
    reason,
    lane,
    applyOwned,
    sendOpen,
    record,
    sendToSettle,
    hint,
  };
}

function applicationStopDetails({
  work,
  couldNotApply,
  endedByStop,
  row,
  reason,
}: {
  work: ApplicationDetails | null;
  couldNotApply: boolean;
  endedByStop: boolean;
  row: TrackerRow;
  reason: TrackerRow["reason"];
}) {
  const structuredOutcome: StructuredOutcomeCopy | null =
    work && (couldNotApply || endedByStop)
      ? describeStructuredFailure(work)
      : null;
  const stopReason =
    work?.application.state === "stopped"
      ? work.application.error?.trim() || null
      : !work && row.work === "stopped"
        ? row.workError?.trim() || null
        : null;
  // A stop's own reason leads under the badge, in plain words with its
  // next step; a machine code never reaches the screen.
  // The site refused Nestor's browser: the page is the person's to finish.
  const handedToOwnBrowser = reason === "own_browser" || reason === "blocked";
  const stopCopy: ApplyReasonCopy | null =
    endedByStop && !structuredOutcome && reason !== "declined"
      ? describeApplyReason(stopReason, "stopped")
      : null;
  // The tracker follows live progress. The full form and receipt are only
  // read again when saved application details change.
  const modelWait = reason === "filling" ? row.modelWait : undefined;

  return {
    structuredOutcome,
    handedToOwnBrowser,
    stopCopy,
    stopReason,
    modelWait,
  };
}

function applicationOutcomeBadge({
  row,
  lane,
  reason,
  structuredOutcome,
  applyOwned,
  work,
}: {
  row: TrackerRow;
  lane: TrackerRow["lane"];
  reason: TrackerRow["reason"];
  structuredOutcome: ReturnType<typeof describeStructuredFailure>;
  applyOwned: boolean;
  work: ApplicationDetails | null;
}) {
  const baseStatus = describeStatus({ ...row, lane, reason });
  const status =
    structuredOutcome?.badgeLabel && applyOwned
      ? {
          ...baseStatus,
          label: structuredOutcome.badgeLabel,
          ...(structuredOutcome.kind === "person_not_sent"
            ? { tone: "neutral" as const }
            : {}),
        }
      : baseStatus;
  const canRetryOutcome =
    work !== null &&
    (work.receipt === null || work.receipt.outcome === "not_submitted");

  return { status, canRetryOutcome };
}

export function applicationRelatedLinks({
  row,
  events,
  work,
  sendOpen,
  job,
}: {
  row: TrackerRow;
  events: readonly TrackerEvent[];
  work: ApplicationDetails | null;
  sendOpen: boolean;
  job: JobDetail;
}) {
  const stageRoundKind = isTrackedRoundKind(row.status) ? row.status : null;
  const activeStageEvent = stageRoundKind
    ? (events.find((e) => e.kind === stageRoundKind && e.doneAt === null) ??
      events.find((e) => e.kind === stageRoundKind) ??
      null)
    : null;
  const formUrl = work?.reviewCard?.pageUrl ?? null;
  // Never offer the form again beside a press nobody has settled, on this
  // attempt or an earlier one still on record.
  const hideFormLinks =
    sendOpen || work?.receipt?.outcome === "outcome_uncertain";
  const hideListingLink =
    hideFormLinks &&
    isRecordedEmployerForm(job.url, formUrl ? URL.parse(formUrl) : null);

  return {
    hideListingLink,
    activeStageEvent,
    stageRoundKind,
    hideFormLinks,
    formUrl,
  };
}

export function applicationDetailState(
  row: TrackerRow,
  work: ApplicationDetails | null,
) {
  const current = currentApplyState({ row, work });
  const stop = applicationStopDetails({ ...current, row, work });
  const outcome = applicationOutcomeBadge({ ...current, ...stop, row, work });
  // The record already links to Resume and Job posting when there is a send.
  const recordJumpsShown = Boolean(work && current.record?.sent);
  const hideActionNeededLine =
    stop.handedToOwnBrowser && Boolean(row.workError?.trim());
  return {
    ...current,
    ...stop,
    ...outcome,
    recordJumpsShown,
    hideActionNeededLine,
  };
}
