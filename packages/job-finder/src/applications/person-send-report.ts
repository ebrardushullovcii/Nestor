import { APPLICATION_NOT_SENT_BY_PERSON } from "@nestor/contracts";

/**
 * What the ledger says when the person settles a send ("It went through" /
 * "It didn’t go through", or reporting a send by hand). It records only what
 * they chose. Where they looked (the employer's site, their email or
 * anything else) is not asked, so it is never written.
 */
export function personSendReportSummary(sent: boolean): string {
  return sent
    ? "You reported that this application was sent."
    : APPLICATION_NOT_SENT_BY_PERSON;
}

/**
 * An uncertain send call of the same posting, settled to not sent beside the
 * one the person reported. It names the record it follows, not a check.
 */
export function personReportSiblingSummary(sent: boolean): string {
  return sent
    ? "You reported that this application was sent; this other uncertain attempt is recorded as not sent."
    : personSendReportSummary(false);
}

/**
 * An uncertain send call settled to not sent because another send of the
 * posting is already recorded as sent. That record may not be a confirmation.
 */
export const ALREADY_RECORDED_SIBLING_SUMMARY =
  "Another send of this posting is already recorded as sent; this uncertain attempt is recorded as not sent.";
