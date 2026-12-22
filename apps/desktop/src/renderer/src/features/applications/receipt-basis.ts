import type { ApplicationDetails, ReceiptCheck } from "@nestor/contracts";
import { formatDate } from "@renderer/lib/format-date";

type Receipt = NonNullable<ApplicationDetails["receipt"]>;
type Evidence = Receipt["evidence"][number];

/** Visiting a tab or finding it inaccessible says nothing about delivery. */
function checkedChannels(check: ReceiptCheck) {
  return new Set(
    check.investigations
      .filter(({ result }) => result !== "visited" && result !== "unavailable")
      .map(({ channel }) => channel),
  );
}

export function receiptCheckSource(check: ReceiptCheck): string {
  const channels = checkedChannels(check);
  const mailbox = channels.has("mailbox");
  const employer = channels.has("employer_site");
  const source =
    employer && mailbox
      ? "the employer’s site and your mailbox"
      : employer
        ? "the employer’s site"
        : null;
  const who = check.automatic ? "Automatic receipt check" : "Receipt check";
  if (source) return `${who} on ${source}`;
  return mailbox ? `${who} in your mailbox` : who;
}

export function unavailableReceiptSources(check: ReceiptCheck): string {
  const checked = checkedChannels(check);
  const unavailable = new Set(
    check.investigations
      .filter(
        ({ channel, result }) =>
          result === "unavailable" && !checked.has(channel),
      )
      .map(({ channel }) => channel),
  );
  return [
    unavailable.has("employer_site") && "The employer’s site was unavailable.",
    unavailable.has("mailbox") && "Nestor couldn’t access your mailbox.",
  ]
    .filter(Boolean)
    .join(" ");
}

export function unclearReceiptCheck(
  check?: ReceiptCheck,
  interruption?: ApplicationDetails["application"]["receiptCheckInterruption"],
): string | null {
  if (interruption === "stopped")
    return "You stopped the automatic receipt check. Delivery is still unknown.";
  if (interruption === "failed")
    return "Nestor couldn’t finish the automatic receipt check. Delivery is still unknown.";
  if (!check) return null;
  const channels = checkedChannels(check);
  const unavailable = unavailableReceiptSources(check);
  const mailboxUnrecorded = !check.investigations.some(
    ({ channel, result }) => channel === "mailbox" && result !== "visited",
  );
  return [
    `${receiptCheckSource(check)} couldn’t confirm delivery.`,
    unavailable,
    channels.has("employer_site") &&
      mailboxUnrecorded &&
      "No mailbox check was recorded.",
    channels.size === 0 && !unavailable && "No source was recorded.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Reason the ledger gives a confirmation the person reopened for checking. */
export const REOPENED_FOR_CHECK = "reopened_for_check";

/** Reasons the ledger gives a receipt the in-app model recorded from a page. */
const MODEL_REASONS = new Set([
  "model_observed_outcome",
  "model_reported_send_without_prior_intent",
]);

/**
 * Who recorded a receipt, read only from its structured fields (evidence
 * kinds and the recorded browser reason), never from the notes' words. The
 * ledger's outcome stands as recorded; this only names its basis.
 *
 * - `person`: the person's own answer.
 * - `confirmation_artifact`: a saved confirmation.
 * - `model`: the in-app model's reading of a page.
 * - `browser`: Nestor's browser, after its one send action.
 * - `page_note`: a page note with no recorded checker (older records).
 * - `none`: no evidence recorded.
 */
export type ReceiptBasis =
  | "person"
  | "confirmation_artifact"
  | "model"
  | "browser"
  | "page_note"
  | "none";

export function receiptBasis(receipt: Receipt): ReceiptBasis {
  const kinds = new Set(receipt.evidence.map((entry) => entry.kind));
  if (kinds.has("operator_confirmation")) return "person";
  if (kinds.has("confirmation_artifact")) return "confirmation_artifact";
  if (kinds.has("employer_site_state")) {
    const reason = receipt.browserAction?.reason;
    if (reason && MODEL_REASONS.has(reason)) return "model";
    return reason ? "browser" : "page_note";
  }
  return "none";
}

export function isReopenedForCheck(receipt: Receipt): boolean {
  return (
    receipt.outcome === "outcome_uncertain" &&
    receipt.browserAction?.reason === REOPENED_FOR_CHECK
  );
}

/**
 * Who recorded the outcome, for the receipt's timing line ("… Dec 13"). The
 * AI's and the browser's records identify the author independently of the
 * employer page that was open during a receipt check.
 */
export function receiptCheckedBy(receipt: Receipt): string {
  switch (receiptBasis(receipt)) {
    case "person":
      return receipt.outcome === "submitted"
        ? "you confirmed"
        : receipt.outcome === "not_submitted"
          ? "you marked not sent"
          : isReopenedForCheck(receipt)
            ? "you reopened it"
            : "you answered";
    case "confirmation_artifact":
      return "confirmation saved";
    case "model":
      return "recorded by the AI";
    case "browser":
      return "recorded by Nestor’s browser";
    case "page_note":
    case "none":
      return "recorded";
  }
}

/**
 * Older evidence can carry either the form or the confirmation address.
 * Display only the stored host and safe path for each address.
 */
function formatAddress(destination: Evidence["destination"]): string {
  const host = destination.origin.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "");
  const path = destination.safePath;
  return path && path !== "/" ? `${host}${path}` : host;
}

export function evidenceDestination(entry: Evidence): string {
  return formatAddress(entry.destination);
}

export function receiptCheckPages(check: ReceiptCheck): string[] {
  return [
    ...new Set(
      check.investigations.flatMap(({ channel, result, observedPage }) =>
        channel === "employer_site" &&
        result !== "unavailable" &&
        result !== "visited" &&
        observedPage
          ? [formatAddress(observedPage)]
          : [],
      ),
    ),
  ];
}

/**
 * Whether the record rests on a checker that confirmed something: the person,
 * a saved confirmation, the AI or Nestor's browser. Older page notes with no
 * recorded checker, and records with no evidence, only say it was recorded.
 */
export function hasRecordedChecker(receipt: Receipt): boolean {
  const basis = receiptBasis(receipt);
  return basis !== "page_note" && basis !== "none";
}

/**
 * Whose words an evidence note is. The note itself is shown as recorded: a
 * page note is a description of what was seen, not the employer speaking.
 * A note on the person's answer or reopen is Nestor's wording of what they
 * chose, not their own words; only text they typed is "Your note", and the
 * caller says when that is what it shows. Labels do not infer a page.
 */
export function evidenceSource(entry: Evidence, receipt: Receipt): string {
  switch (entry.kind) {
    case "operator_confirmation":
      return "Nestor’s note";
    case "confirmation_artifact":
      return "Saved confirmation";
    case "employer_site_state": {
      const basis = receiptBasis(receipt);
      return basis === "model"
        ? "AI’s note"
        : basis === "browser"
          ? "Browser’s note"
          : "Recorded note";
    }
  }
}

const preciseTimeFormat = (() => {
  let built: { formatter: Intl.DateTimeFormat; key: string } | null = null;
  return (): Intl.DateTimeFormat => {
    // Rebuilt when the device's time zone changes, like the shared formats.
    const key = `${new Date(0).getTimezoneOffset()}|${new Date(962409600000).getTimezoneOffset()}`;
    if (built?.key !== key)
      built = {
        formatter: new Intl.DateTimeFormat(undefined, {
          hour: "numeric",
          minute: "2-digit",
          second: "2-digit",
        }),
        key,
      };
    return built.formatter;
  };
})();

/**
 * A ledger moment to the second ("Dec 14, 12:19:35 AM"), for Send history,
 * where one send's records are often written within the same minute.
 */
export function formatReceiptMoment(iso: string | null): string {
  const day = formatDate(iso);
  if (!iso || !day) return "";
  const time = preciseTimeFormat()
    .format(new Date(iso))
    .replace(/\s/gu, "\u00a0");
  return `${day}, ${time}`;
}
