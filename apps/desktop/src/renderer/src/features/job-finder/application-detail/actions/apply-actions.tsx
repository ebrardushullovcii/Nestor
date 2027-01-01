import type {
  ApplyActionsProps,
  ApplyActionBusy,
} from "./application-action-types";

import {
  applicationSendNeedsSettling,
  type TrackerStatus,
  type ApplicationDetails,
} from "@nestor/contracts";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useToast } from "@renderer/components/ui/toast";
import { OwnSendUndo, useOwnSendUndo } from "../record/own-send-report";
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

import {
  ApplicationStartButtons,
  UnconfirmedSendButtons,
  ApplicationHandoffButtons,
} from "./application-primary-actions";

import { applicationMenuActions } from "./application-action-disclosures";
import type { ActionNeeded } from "../handoff/action-needed";
import { ActionNeededLine } from "../handoff/action-needed-line";

/**
 * Open the page Apply prepared, stop Apply before it sends, start a run
 * that failed or was stopped before sending again, or settle a send the app
 * could not confirm with what the person saw on the site.
 */
export function useApplyActions(input: {
  details: ApplicationDetails | null;
  applyUrl: string | null;
  hideActionNeededLine: boolean;
  trackerStatus?: TrackerStatus;
}) {
  const { showToast, dismissToast } = useToast();
  const navigate = useNavigate();
  const [action, setAction] = useState<{
    id: number | undefined;
    busy: ApplyActionBusy;
  } | null>(null);
  const { details } = input;
  const applicationId = details?.application.id;
  const busy = action && action.id === applicationId ? action.busy : null;
  const setBusy = (next: ApplyActionBusy) =>
    setAction((current) =>
      next
        ? { id: applicationId, busy: next }
        : current?.id === applicationId
          ? null
          : current,
    );
  const { setRetryFor } = useApplicationRetryToast({
    application: details?.application,
    showToast,
    dismissToast,
  });
  const confirmedSent = details ? isConfirmedSent(details) : false;
  const waitingOn = useWaitingTask(details?.application);
  const canUndoOwnSend = useOwnSendUndo(
    details,
    confirmedSent,
    input.trackerStatus,
  );
  if (!details) return { content: null, actions: [], progress: null };

  const props: ApplyActionsProps = { ...input, details };
  const { application, receipt } = details;
  const { id, attempt, state } = application;
  const unconfirmed = applicationSendNeedsSettling(application.status);
  const canCheck =
    unconfirmed &&
    typeof window.nestor.jobFinder?.checkUncertainSend === "function";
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
  const { canReopen } = canReopenApplication({ props, confirmedSent, receipt });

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

  const actions = applicationMenuActions({
    ...preparation,
    ...outcome,
    ...commands,
    ...confirmation,
    canReopen,
    busy,
    unconfirmed,
    stopLabel: application.receiptCheckPending ? "Stop check" : "Stop",
  });
  const content = (
    <>
      <ApplicationActionNotes {...preparation} {...buttonState} props={props} />
      <div className="flex flex-wrap gap-2">
        <ApplicationStartButtons
          {...preparation}
          {...outcome}
          {...buttonState}
          {...send}
          retry={commands.retry}
          hasWaitingTask={preparation.waiting !== null}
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
          hasEarlierPrimary={Boolean(
            preparation.paused || preparation.needsAggressiveResumeReview,
          )}
          settle={confirmation.settle}
        />
      </div>
      {canUndoOwnSend ? (
        <OwnSendUndo
          disabled={busy !== null}
          onUndo={() => void confirmation.takeBackOwnSend()}
          pending={busy === "undo_own_send"}
        />
      ) : null}
    </>
  );
  return { content, actions, progress: preparation.line?.done ?? null };
}

function useApplicationRetryToast({
  application,
  showToast,
  dismissToast,
}: {
  application: ApplicationDetails["application"] | undefined;
  showToast: ReturnType<typeof useToast>["showToast"];
  dismissToast: ReturnType<typeof useToast>["dismissToast"];
}) {
  const [retryFor, setRetryFor] = useState<{
    id: number;
    attempt: number;
  } | null>(null);
  const { id, attempt, state } = application ?? {};
  useEffect(() => {
    if (
      !retryFor ||
      retryFor.id !== id ||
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

function ApplicationActionNotes({
  unconfirmed,
  application,
  line,
  props,
  needsAggressiveResumeReview,
}: {
  unconfirmed: boolean;
  application: ApplicationDetails["application"];
  line: ActionNeeded | null;
  props: ApplyActionsProps;
  needsAggressiveResumeReview: boolean;
}) {
  return (
    <>
      {/* An unconfirmed send already says what to do above its buttons. */}
      {line && !unconfirmed && !props.hideActionNeededLine ? (
        <ActionNeededLine compact line={line} />
      ) : null}
      {application.resumeApprovalRequired && needsAggressiveResumeReview ? (
        <p className="text-sm text-foreground-soft">
          {application.state === "needs_you"
            ? "You can answer now. Apply also needs your approval of this Aggressive resume."
            : "Your answers are saved. Review the proposed changes to your Aggressive resume."}
        </p>
      ) : null}
    </>
  );
}
