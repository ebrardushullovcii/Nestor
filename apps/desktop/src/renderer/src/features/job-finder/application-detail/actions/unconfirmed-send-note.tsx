import { type ApplicationDetails } from "@nestor/contracts";
import { useNavigate } from "react-router-dom";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { useAiAccountRefusals } from "../../shared/notices/use-ai-account-needs";
import { JOB_FINDER_SETTINGS_AI_HREF } from "../../shared/navigation/job-finder-route-hrefs";
import { formatWhen } from "../timeline/tracker-format";
import {
  evidenceSource,
  isReopenedForCheck,
  unclearReceiptCheck,
} from "../record/receipt-basis";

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
 * An unconfirmed send: what to do about it in one breath, and why it is
 * unconfirmed (with what the last check found) one press away.
 */
export function UnconfirmedSendNote(props: {
  details: ApplicationDetails;
  offline: boolean;
}) {
  const { application, receipt } = props.details;
  const lastCheck = unclearReceiptCheck(
    receipt?.evidence.find((entry) => entry.receiptCheck)?.receiptCheck,
    application.receiptCheckInterruption,
  );
  return (
    <div className="grid min-w-0 gap-1" data-unconfirmed-send>
      <p
        className="min-w-0 wrap-anywhere text-sm text-foreground"
        data-no-blind-resend
      >
        {application.receiptCheckPending
          ? "Nestor is still checking if this arrived. Don’t apply again until you know."
          : "Nestor can’t tell if this arrived. Check the employer’s site or your email before you apply again, then mark what you find."}
      </p>
      {application.receiptCheckPending ? (
        <PendingReceiptCheck
          checkAt={application.receiptCheckAt}
          offline={props.offline}
        />
      ) : null}
      <Disclosure
        className="-ml-2"
        contentClassName="grid gap-1.5 pt-1 pb-1 pl-2 text-sm text-foreground-soft"
        key={application.id}
        summary="Why?"
      >
        <p className="min-w-0 wrap-anywhere" data-unconfirmed-why>
          {unconfirmedSendReason(props.details)}
        </p>
        {lastCheck ? (
          <p className="min-w-0 wrap-anywhere">
            {lastCheck} Checking again won’t resend the application.
          </p>
        ) : null}
        {application.state === "closed" ? (
          <p>The posting has closed since. Checking won’t restart Apply.</p>
        ) : null}
        {application.receiptCheckPending ||
        application.receiptCheckInterruption ? null : (
          <p data-receipt-check-none>
            No automatic receipt check is scheduled.
          </p>
        )}
      </Disclosure>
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
            variant="soft"
            onClick={() => void navigate(JOB_FINDER_SETTINGS_AI_HREF)}
          >
            Open AI settings
          </Button>
        </div>
      ) : null}
    </div>
  );
}
