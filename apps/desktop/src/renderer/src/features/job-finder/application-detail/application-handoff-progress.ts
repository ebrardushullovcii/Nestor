import { type ApplicationDetails } from "@nestor/contracts";
import { formProgress } from "./form-progress";
import { receiptCheckedBy } from "./receipt-basis";
import { formatWhen } from "./tracker-format";

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/** What the run recorded putting on the form; nothing it only selected. */
export function doneSoFar(details: ApplicationDetails): string {
  const { reviewCard: card, earlierSendForm } = details;
  if (
    earlierSendForm &&
    (earlierSendForm.filledFieldCount > 0 ||
      earlierSendForm.attachedFileNames.length > 0)
  ) {
    const { filledFieldCount, attachedFileNames } = earlierSendForm;
    const parts = [
      filledFieldCount > 0
        ? `filled ${plural(filledFieldCount, "field", "fields")}`
        : null,
      attachedFileNames.length > 0
        ? `had ${[...new Set(attachedFileNames)].join(", ")} on the form`
        : null,
    ].filter(Boolean);
    return `the attempt that pressed Send ${parts.join(" and ")}.`;
  }
  if (!card) return "nothing is recorded on the form yet.";
  const parts: string[] = [];
  const { answers } = formProgress(card);
  if (answers.length > 0)
    parts.push(`filled ${plural(answers.length, "field", "fields")}`);
  const attached = new Set<string>();
  const retained = new Set<string>();
  for (const file of card.attachments)
    (file.retained ? retained : attached).add(file.fileName);
  if (attached.size) parts.push(`attached ${[...attached].join(", ")}`);
  if (retained.size)
    parts.push(`already on the form: ${[...retained].join(", ")}`);
  if (card.letter) parts.push("added a cover letter");
  return parts.length > 0
    ? `${parts.join(", ")} (${formatWhen(card.preparedAt)}).`
    : "nothing is recorded on the form yet.";
}

/**
 * Whether the application went out, from the send's own receipt. Without
 * one it says no send is recorded, and that what the site saved on its own
 * is not known, unless the browser saw a save.
 */
export function sentStatus(details: ApplicationDetails): string {
  const { application, receipt, reviewCard: card } = details;
  if (
    receipt?.outcome === "submitted" ||
    (!receipt && application.submittedAt)
  ) {
    // Who recorded it, from the receipt's structure: a page note is not the
    // employer's own confirmation.
    const by = receipt ? receiptCheckedBy(receipt) : "recorded";
    const when = receipt?.verifiedAt ?? application.submittedAt;
    return `yes, ${by}${when ? ` ${formatWhen(when)}` : ""}.`;
  }
  if (
    receipt?.outcome === "outcome_uncertain" &&
    receipt.browserAction?.reason === "reopened_for_check"
  )
    // The record that was reopened may have been a page note with no
    // checker, so it is "the earlier record", never a confirmation.
    return "unconfirmed (reopened — the earlier record is in Send history).";
  if (
    receipt?.outcome === "outcome_uncertain" ||
    application.state === "uncertain"
  )
    return "unknown. There’s no confirmation from the employer.";
  if (receipt?.outcome === "not_submitted")
    return `no, the application was not sent${receipt.verifiedAt ? ` (checked ${formatWhen(receipt.verifiedAt)})` : ""}.`;
  return unrecordedSendStatus(card);
}

/**
 * Formats the delivery clause for a handoff line without printing a
 * contradictory "Sent: no application send recorded." prefix when nothing was
 * sent.
 */
export function formatSentClause(sent: string): {
  label: string | null;
  text: string;
} {
  if (/^no application send recorded\b/u.test(sent)) {
    return {
      label: null,
      text: `No${sent.slice(2)}`,
    };
  }
  if (/^no, the application was not sent\b/u.test(sent)) {
    return {
      label: null,
      text: `Not sent${sent.slice("no, the application was not sent".length)}`,
    };
  }
  if (/^yes,/u.test(sent)) {
    return { label: "Sent:", text: sent };
  }
  return { label: "Send status:", text: sent };
}

function unrecordedSendStatus(card: ApplicationDetails["reviewCard"]): string {
  if (card?.intermediateSaved)
    return "no application send recorded. The site saved some answers or files while Nestor filled the form.";
  if (card)
    return "no application send recorded. Whether the site saved answers on its own is not verified.";
  return "no application send recorded.";
}
