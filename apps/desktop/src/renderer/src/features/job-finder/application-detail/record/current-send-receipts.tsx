import type { ApplicationDetails } from "@nestor/contracts";
import { isReopenedForCheck } from "./receipt-basis";
import { sendNumbers } from "./send-history";
import { SendReceipt, originalSentAtForReceipt } from "./send-receipt";

export function submissionReceipts(details: ApplicationDetails, sent: boolean) {
  const { receipt, mailboxReceipt } = details;
  const others = details.otherSendReceipts ?? [];
  const receipts = receipt ? [receipt, ...others] : [];
  const numbers = sendNumbers(receipts);
  const unresolved = receipts.filter(
    (entry) =>
      entry.outcome === "outcome_uncertain" &&
      entry.browserAction?.reason !== "awaiting_email_verification",
  );
  return receipt ? (
    <div className="grid gap-3">
      {unresolved.length > 1 ? (
        <p
          className="text-sm font-medium"
          data-unconfirmed-send-count={unresolved.length}
        >
          {unresolved.length} unconfirmed sends for this application. Your
          answer applies to all of them.
        </p>
      ) : null}
      {receipts.map((entry, index) => (
        <div key={entry.id ?? index} className="grid gap-1">
          {others.length > 0 ? (
            <span
              className="text-xs text-foreground-soft"
              data-send-attempted-at={entry.attemptedAt}
              data-send-number={numbers[index]}
            >
              Send {numbers[index]} of {receipts.length}
            </span>
          ) : null}
          <SendReceipt
            emailConfirmed={
              sent && mailboxReceipt?.result === "receipt_observed"
            }
            omitOutcomeBadge={
              sent &&
              others.length === 0 &&
              !isReopenedForCheck(entry) &&
              entry.outcome === "submitted"
            }
            originalSentAt={originalSentAtForReceipt(details, entry)}
            receipt={entry}
          />
        </div>
      ))}
    </div>
  ) : null;
}
