import type { ApplicationDetails } from "@nestor/contracts";

type Receipt = NonNullable<ApplicationDetails["receipt"]>;
type Evidence = Receipt["evidence"][number];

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

/** Who checked, and how, for the receipt's timing line ("… Dec 13"). */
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
      return "the AI checked the page";
    case "browser":
      return "Nestor’s browser checked the page";
    case "page_note":
    case "none":
      return "recorded";
  }
}

/** Where a page note came from, without the scheme: `host/path`. */
function pageAddress(entry: Evidence): string {
  const host = entry.destination.origin.replace(
    /^[a-z][a-z0-9+.-]*:\/\//iu,
    "",
  );
  const path = entry.destination.safePath;
  return path && path !== "/" ? `${host}${path}` : host;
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
 * caller says when that is what it shows.
 */
export function evidenceSource(entry: Evidence, receipt: Receipt): string {
  switch (entry.kind) {
    case "operator_confirmation":
      return "Nestor’s note";
    case "confirmation_artifact":
      return "Saved confirmation";
    case "employer_site_state": {
      const basis = receiptBasis(receipt);
      const who =
        basis === "model"
          ? "AI’s note"
          : basis === "browser"
            ? "Browser’s note"
            : "Note";
      return `${who} from ${pageAddress(entry)}`;
    }
  }
}
