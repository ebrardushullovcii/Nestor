import {
  type TrackedApplication,
  applicationPageUrl,
  type ApplicationDetails,
} from "@nestor/contracts";
import type { applicationDetailState } from "../application-detail-state";

import { cn } from "@renderer/lib/cn";
import { MODEL_WAIT_WORDS } from "../tracking/tracker-format";
import { applyFailureLine, plainApplyReason } from "../../shared/notices/apply-failure";
import {
  UnconfirmedSendNote,
  PendingReceiptCheck,
} from "../actions/unconfirmed-send-note";

import { UnconfirmedSendFallback } from "../actions/unconfirmed-send-fallback";
import { HandoffText } from "./application-handoff-text";

interface WorkStatusProps {
  shown: TrackedApplication;
  state: ReturnType<typeof applicationDetailState>;
  work: ApplicationDetails | null;
  offline: boolean;
}
export function ApplicationWorkStatus(props: WorkStatusProps) {
  const {
    shown: { row, job },
    state,
    work,
    offline,
  } = props;
  const {
    applyOwned,
    sendToSettle,
    reason,
    couldNotApply,
    endedByStop,
    structuredOutcome,
    stopReason,
    sendOpen,
  } = state;
  return applyOwned ? (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5 empty:hidden">
      {(sendToSettle || reason === "checking_send") && work ? (
        <UnconfirmedSendNote details={work} offline={offline} />
      ) : reason === "checking_send" ? (
        <PendingReceiptCheck offline={offline} checkAt={row.receiptCheckAt} />
      ) : sendToSettle ? (
        <UnconfirmedSendFallback
          jobId={job.id}
          listingUrl={applicationPageUrl(job)}
        />
      ) : couldNotApply ? (
        <ApplicationFailed {...props} />
      ) : work && reason === "skipped" ? null : endedByStop &&
        structuredOutcome ? (
        <div
          className="grid gap-0.5"
          data-outcome-kind={structuredOutcome.kind}
        >
          <p className="min-w-0 wrap-anywhere text-sm text-foreground">
            {structuredOutcome.cause}
          </p>
          {structuredOutcome.recovery ? (
            <p className="min-w-0 wrap-anywhere text-xs text-foreground-soft">
              {structuredOutcome.recovery}
            </p>
          ) : null}
        </div>
      ) : (
        <ApplicationProgress {...props} />
      )}
      {row.workError?.trim() &&
      !stopReason &&
      !couldNotApply &&
      !sendOpen &&
      reason !== "skipped" &&
      reason !== "declined" ? (
        <div className="flex min-w-0 max-w-[70ch] items-baseline gap-2 text-sm text-foreground">
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 -translate-y-0.5 rounded-full bg-(--warning-text)"
          />
          <div className="min-w-0 flex-1 wrap-anywhere">
            <HandoffText text={plainApplyReason(row.workError)} />
          </div>
        </div>
      ) : null}
    </div>
  ) : null;
}

function ApplicationFailed({ shown: { row }, state, work }: WorkStatusProps) {
  const { structuredOutcome, canRetryOutcome } = state;
  return (
    <div className="grid gap-0.5" data-outcome-kind={structuredOutcome?.kind}>
      <p
        className="min-w-0 wrap-anywhere text-sm text-foreground"
        data-apply-failed
      >
        {structuredOutcome?.cause ??
          applyFailureLine(
            work?.application.error?.trim() ||
              row.workError?.trim() ||
              work?.detail ||
              work?.summary,
          )}
      </p>
      {structuredOutcome?.recovery ? (
        <p className="min-w-0 wrap-anywhere text-xs text-foreground-soft">
          {structuredOutcome.recovery}
        </p>
      ) : canRetryOutcome ? (
        <p className="min-w-0 wrap-anywhere text-xs text-foreground-soft">
          Use Apply again, or Apply by hand.
        </p>
      ) : null}
    </div>
  );
}

function ApplicationProgress({
  shown: { row },
  state,
  work,
  offline,
}: WorkStatusProps) {
  const {
    handedToOwnBrowser,
    lane,
    stopCopy,
    reason,
    stopReason,
    modelWait,
    hint,
    endedByStop,
    canRetryOutcome,
  } = state;
  return (
    <div className="grid gap-0.5 empty:hidden">
      {((handedToOwnBrowser && work && row.workError?.trim()) ||
        (lane === "needs_you" && work)) &&
      !stopCopy ? null : (
        <p
          className={cn(
            "min-w-0 whitespace-pre-line wrap-anywhere text-sm",
            stopCopy ? "text-foreground" : "text-foreground-soft",
          )}
          data-stop-reason={stopCopy ? true : undefined}
        >
          {stopCopy
            ? stopCopy.cause
            : reason === "queued" && offline && !row.workError
              ? "You’re offline. This application stays in the queue and can continue when you reconnect."
              : reason === "stopped" && !stopReason
                ? "Apply stopped (no reason recorded)."
                : modelWait
                  ? MODEL_WAIT_WORDS[modelWait].hint
                  : hint}
        </p>
      )}
      <ApplicationProgressRecovery
        stopCopy={stopCopy}
        endedByStop={endedByStop}
        canRetryOutcome={canRetryOutcome}
        reason={reason}
      />
    </div>
  );
}

function ApplicationProgressRecovery({
  stopCopy,
  endedByStop,
  canRetryOutcome,
  reason,
}: {
  stopCopy: WorkStatusProps["state"]["stopCopy"];
  endedByStop: boolean;
  canRetryOutcome: boolean;
  reason: WorkStatusProps["state"]["reason"];
}) {
  return (
    <>
      {stopCopy?.recovery ? (
        <p className="min-w-0 wrap-anywhere text-xs text-foreground-soft">
          {stopCopy.recovery}
        </p>
      ) : endedByStop && canRetryOutcome && reason !== "declined" ? (
        <p className="min-w-0 wrap-anywhere text-xs text-foreground-soft">
          Use Apply again to start a new attempt, or Apply by hand.
        </p>
      ) : null}
    </>
  );
}
