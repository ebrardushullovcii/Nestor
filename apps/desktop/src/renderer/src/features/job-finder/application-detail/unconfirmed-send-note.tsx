import { type ApplicationDetails } from "@nestor/contracts";
import { useNavigate } from "react-router-dom";
import { Button } from "@renderer/components/ui/button";
import { useAiAccountRefusals } from "../shared/use-ai-account-needs";
import { JOB_FINDER_SETTINGS_AI_HREF } from "../shared/job-finder-route-hrefs";
import { formatWhen } from "./tracker-format";
import { evidenceSource, isReopenedForCheck } from "./receipt-basis";

/**
 * Why a send is unconfirmed, from the record: a send cut off mid-way, a
 * page waiting on email verification, a reopened send, or the last note
 * recorded from the employer's page (shown as recorded, never read for a
 * verdict).
 */
function unconfirmedSendReason(details: ApplicationDetails): string {
  const { receipt, application } = details;
  if (!receipt) {
    const first = application.error?.trim().split(/(?<=[.!?])\s+|\n/u, 1)[0];
    return first || "Apply couldn’t tell whether the employer received it.";
  }
  if (isReopenedForCheck(receipt))
    return "You reopened this send for checking.";
  if (receipt.browserAction?.reason === "awaiting_email_verification")
    return "The site asked to verify your email before it confirms the application.";
  const entry = receipt.evidence.find(
    (item) => item.kind !== "operator_confirmation" && !item.receiptCheck,
  );
  const requested = Boolean(
    receipt.browserAction?.requestsAfterClick?.some((r) => r.finalSubmit),
  );
  const lead = requested
    ? "The browser recorded a submission request, but no receipt from the employer."
    : "No receipt from the employer was recorded after Send.";
  return entry?.summary.trim()
    ? `${lead} ${evidenceSource(entry, receipt)}: “${entry.summary.trim()}”`
    : lead;
}

/**
 * An unconfirmed send, in three parts: why it is unconfirmed, when the
 * automatic receipt check runs (if one is scheduled), and not to apply
 * again before checking.
 */
export function UnconfirmedSendNote(props: {
  details: ApplicationDetails;
  offline: boolean;
}) {
  const { application } = props.details;
  return (
    <div className="grid min-w-0 gap-1.5" data-unconfirmed-send>
      <p
        className="min-w-0 wrap-anywhere text-sm text-foreground"
        data-unconfirmed-why
      >
        <span className="font-medium">Why unconfirmed: </span>
        {unconfirmedSendReason(props.details)}
      </p>
      {application.receiptCheckPending ? (
        <PendingReceiptCheck
          checkAt={application.receiptCheckAt}
          offline={props.offline}
        />
      ) : application.receiptCheckInterruption ? null : (
        <p
          className="min-w-0 wrap-anywhere text-sm text-foreground-soft"
          data-receipt-check-none
        >
          No automatic receipt check is scheduled.
        </p>
      )}
      <p
        className="min-w-0 wrap-anywhere text-xs text-foreground-soft"
        data-no-blind-resend
      >
        Don’t apply again until you’ve checked the employer’s site or your
        email: it may already have your application.
      </p>
    </div>
  );
}

export function PendingReceiptCheck({
  offline,
  checkAt,
}: {
  offline: boolean;
  checkAt?: string | undefined;
}) {
  const refusals = useAiAccountRefusals();
  const navigate = useNavigate();
  const person = refusals.some((need) => need.owner === "person");
  const scheduled =
    checkAt &&
    Number.isFinite(Date.parse(checkAt)) &&
    Date.parse(checkAt) > Date.now()
      ? formatWhen(checkAt)
      : null;
  return (
    <div className="grid gap-2">
      <p
        role="status"
        className="min-w-0 wrap-anywhere text-sm text-foreground-soft"
      >
        {offline
          ? scheduled
            ? `The connection dropped. When you reconnect after ${scheduled}, Nestor will check the employer’s site for a receipt.`
            : "The connection dropped after Send. When you reconnect, Nestor will check the employer’s site for a receipt."
          : refusals.length > 0
            ? "The receipt check is waiting for AI access. Nestor will resume it automatically when access returns."
            : scheduled
              ? `Nestor will automatically check the employer’s site for a receipt after ${scheduled}. If needed, it can also check your mailbox if you’re signed in.`
              : "Nestor checks the employer’s site for a receipt first. If needed, it can also check your mailbox if you’re signed in."}{" "}
        It won’t send this application again.
      </p>
      {!offline && person ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="toolbar"
            onClick={() => void navigate("/job-finder/actions")}
          >
            Check AI account
          </Button>
          <Button
            size="toolbar"
            variant="outline"
            onClick={() => void navigate(JOB_FINDER_SETTINGS_AI_HREF)}
          >
            Open AI settings
          </Button>
        </div>
      ) : null}
    </div>
  );
}
