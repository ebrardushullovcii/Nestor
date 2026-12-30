import type {
  ApplyActionsProps,
  ApplyActionBusy,
} from "./application-action-types";

import { unclearReceiptCheck } from "./receipt-basis";
import {
  applicationSendNeedsSettling,
  type ApplicationDetails,
} from "@nestor/contracts";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useToast } from "@renderer/components/ui/toast";
import { OwnSendUndo, useOwnSendUndo } from "./own-send-report";
import { isConfirmedSent, useWaitingTask } from "./application-action-status";

import {
  applicationPreparationActions,
  applicationOutcomeActions,
  canReopenApplication,
} from "./application-action-availability";

import {
  applicationConfirmationCommands,
  applicationReceiptCheckCommand,
} from "./application-confirmation-commands";
import { applicationPreparationCommands } from "./application-preparation-commands";

import { applicationSendCommand } from "./application-send-toast";
import { ApplicationActionNotes } from "./application-action-notes";
import {
  ApplicationStartButtons,
  UnconfirmedSendButtons,
  ApplicationHandoffButtons,
} from "./application-primary-actions";

import {
  ApplicationDraftDisclosures,
  ApplicationMoreActions,
} from "./application-action-disclosures";

/**
 * Open the page Apply prepared, stop Apply before it sends, start a run
 * that failed or was stopped before sending again, or settle a send the app
 * could not confirm with what the person saw on the site.
 */
export function ApplyActions(props: ApplyActionsProps) {
  const { showToast, dismissToast } = useToast();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<ApplyActionBusy>(null);
  const { application, receipt } = props.details;
  const { setRetryFor } = useApplicationRetryToast({
    application,
    showToast,
    dismissToast,
  });
  const { id, attempt, state } = application;
  const checkDescription = unclearReceiptCheck(
    receipt?.evidence.find((entry) => entry.receiptCheck)?.receiptCheck,
    application.receiptCheckInterruption,
  );
  const confirmedSent = isConfirmedSent(props.details);
  // Only a send the person alone can settle leads with checking it and
  // marking what they found. A send Nestor is still checking, an emailed
  // code it is entering, and an older press on an attempt that has since
  // stopped or failed ask nothing here: that press stays below as a record,
  // and still keeps a new attempt from starting until it is settled.
  const unconfirmed = applicationSendNeedsSettling(application.status);
  const canCheck =
    unconfirmed &&
    typeof window.nestor.jobFinder?.checkUncertainSend === "function";
  const waitingOn = useWaitingTask(application);
  const preparation = applicationPreparationActions({
    waitingOn,
    confirmedSent,
    props,
    unconfirmed,
    canCheck,
    application,
    state,
    receipt,
  });
  const outcome = applicationOutcomeActions({
    paused: preparation.paused,
    application,
    confirmedSent,
    receipt,
    props,
  });
  const canUndoOwnSend = useOwnSendUndo(
    props.details,
    confirmedSent,
    props.trackerStatus,
  );
  const { canReopen } = canReopenApplication({ props, confirmedSent, receipt });
  if (
    !preparation.canOpen &&
    !preparation.canWatchBrowser &&
    !preparation.canStop &&
    !outcome.canRetry &&
    !outcome.canSettle &&
    !outcome.byHand &&
    !outcome.canReportOwnSend &&
    !canUndoOwnSend &&
    !canReopen
  )
    return null;

  const confirmation = applicationConfirmationCommands({
    setBusy,
    application,
    showToast,
    unconfirmed,
  });

  const commands = applicationPreparationCommands({
    setBusy,
    id,
    attempt,
    showToast,
    application,
    setRetryFor,
    unconfirmed,
  });

  const check = applicationReceiptCheckCommand({
    setBusy,
    application,
    showToast,
  });
  const send = applicationSendCommand({ application, setBusy, showToast });
  const buttonState = {
    application,
    busy,
    navigate,
    waitingOn,
    unconfirmed,
    canCheck,
  };

  return (
    <>
      <ApplicationActionNotes
        {...preparation}
        {...buttonState}
        checkDescription={checkDescription}
        props={props}
      />
      <div className="flex flex-wrap gap-2">
        <ApplicationStartButtons
          {...preparation}
          {...outcome}
          {...buttonState}
          {...send}
          retry={commands.retry}
        />
        <UnconfirmedSendButtons
          {...buttonState}
          {...check}
          act={commands.act}
          settle={confirmation.settle}
        />
        <ApplicationHandoffButtons
          {...preparation}
          {...outcome}
          {...buttonState}
          act={commands.act}
          settle={confirmation.settle}
        />
      </div>
      <ApplicationDraftDisclosures
        canRefill={preparation.canRefill}
        state={state}
        busy={busy}
        refill={commands.refill}
        canReopen={canReopen}
        reopen={confirmation.reopen}
      />
      {canUndoOwnSend ? (
        <OwnSendUndo
          disabled={busy !== null}
          onUndo={() => void confirmation.takeBackOwnSend()}
          pending={busy === "undo_own_send"}
        />
      ) : null}
      <ApplicationMoreActions
        {...outcome}
        unconfirmed={unconfirmed}
        busy={busy}
        settle={confirmation.settle}
        retry={commands.retry}
      />
    </>
  );
}

function useApplicationRetryToast({
  application,
  showToast,
  dismissToast,
}: {
  application: ApplicationDetails["application"];
  showToast: ReturnType<typeof useToast>["showToast"];
  dismissToast: ReturnType<typeof useToast>["dismissToast"];
}) {
  const [retryFor, setRetryFor] = useState<{
    id: number;
    attempt: number;
  } | null>(null);
  const { id, attempt, state } = application;
  useEffect(() => {
    if (
      retryFor?.id !== id ||
      retryFor.attempt !== attempt ||
      state !== "queued"
    )
      return;
    const toastId = `application-retry-${id}`;
    showToast({
      id: toastId,
      title: "New attempt queued",
      description: "Follow its progress in Applications.",
    });
    return () => dismissToast(toastId);
  }, [attempt, dismissToast, id, retryFor, showToast, state]);

  return { setRetryFor };
}
