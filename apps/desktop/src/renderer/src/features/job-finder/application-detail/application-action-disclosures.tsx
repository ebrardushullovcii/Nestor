import { Disclosure } from "@renderer/components/ui/disclosure";
import { type ApplicationWorkState } from "@nestor/contracts";
import { Check, RotateCcw, Sparkles, X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import type { ApplyActionBusy } from "./application-action-types";

export function ApplicationDraftDisclosures({
  canRefill,
  state,
  busy,
  refill,
  canReopen,
  reopen,
}: {
  canRefill: boolean | undefined;
  state: ApplicationWorkState;
  busy: ApplyActionBusy;
  refill: () => Promise<void>;
  canReopen: boolean;
  reopen: () => Promise<void>;
}) {
  return (
    <>
      {canRefill ? (
        <Disclosure
          className="text-sm"
          contentClassName="grid gap-2 pl-7.5"
          summary={
            state === "failed"
              ? "Restore the previous draft"
              : "Did the form open blank?"
          }
        >
          <p className="text-xs text-foreground-soft">
            Ask Nestor to use AI to fill this form again with the answers and
            files from your last attempt. You can review it before sending.
          </p>
          <div>
            <Button
              disabled={busy !== null}
              onClick={() => void refill()}
              pending={busy === "refill"}
              size="toolbar"
              variant="outline"
            >
              <Sparkles aria-hidden />
              Refill for review
            </Button>
          </div>
        </Disclosure>
      ) : null}
      {canReopen ? (
        <Disclosure
          className="text-sm"
          contentClassName="grid gap-2 pl-7.5"
          summary="Not sure it went through?"
        >
          <p className="text-xs text-foreground-soft">
            Reopens this for checking without sending again. The earlier record
            stays in Send history.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={busy !== null}
              onClick={() => void reopen()}
              pending={busy === "reopen"}
              size="toolbar"
              variant="outline"
            >
              <RotateCcw aria-hidden />
              Reopen for checking
            </Button>
          </div>
        </Disclosure>
      ) : null}
    </>
  );
}

export function ApplicationMoreActions({
  canSettle,
  unconfirmed,
  canReportOwnSend,
  busy,
  settle,
  canRetry,
  retryLeads,
  retry,
}: {
  canSettle: boolean;
  unconfirmed: boolean;
  canReportOwnSend: boolean;
  busy: ApplyActionBusy;
  settle: (sent: boolean, ownSend?: boolean) => Promise<void>;
  canRetry: boolean;
  retryLeads: boolean;
  retry: () => Promise<void>;
}) {
  return canSettle && !unconfirmed ? (
    <Disclosure
      className="text-sm"
      contentClassName="flex flex-wrap gap-2 pl-7.5"
      summary="More actions…"
    >
      {/* "I sent it myself" above already records the person's send. */}
      {canReportOwnSend ? null : (
        <Button
          disabled={busy !== null}
          onClick={() => void settle(true)}
          pending={busy === "sent"}
          size="toolbar"
          variant="outline"
        >
          <Check aria-hidden />
          It went through
        </Button>
      )}
      <Button
        disabled={busy !== null}
        onClick={() => void settle(false)}
        pending={busy === "not_sent"}
        size="toolbar"
        variant="outline"
      >
        <X aria-hidden />
        It didn’t go through
      </Button>
      {canRetry && !retryLeads ? (
        <Button
          disabled={busy !== null}
          onClick={() => void retry()}
          pending={busy === "retry"}
          size="toolbar"
          variant="ghost"
        >
          <RotateCcw aria-hidden />
          Apply again
        </Button>
      ) : null}
    </Disclosure>
  ) : null;
}
