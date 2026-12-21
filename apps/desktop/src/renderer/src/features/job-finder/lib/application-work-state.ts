import type {
  ApplicationDetails,
  ApplicationWorkState,
} from "@nestor/contracts";

/**
 * Historical runs that declined to apply before `state = "stopped"` was saved
 * directly left `state = "ready"` with a decline note such as
 * "Did not apply: ..." or "The model finished without sending: ...".
 */
const DECLINED_READY_ERROR_RE =
  /^(?:did not apply\b|the model finished without sending\b)/iu;

export function isDeclinedReadyError(
  error: string | null | undefined,
): boolean {
  return Boolean(error && DECLINED_READY_ERROR_RE.test(error.trim()));
}

export interface ApplicationWorkSummary {
  state: ApplicationWorkState | null;
  error?: string | null | undefined;
}

/**
 * Whether an application stored in `ready` is actually an unfilled/declined run
 * that must be presented as `stopped` rather than `Ready to send`.
 *
 * Accepts either full `ApplicationDetails` (checking receipt and filled form
 * content in addition to the error text) or a lightweight list row summary
 * (`TrackerRow` / `ApplicationRow` / activity item).
 */
export function isUnfilledDeclinedApplication(
  input: ApplicationDetails | ApplicationWorkSummary,
): boolean {
  if ("application" in input) {
    const { application, reviewCard: card, receipt } = input;
    if (application.state !== "ready" || Boolean(receipt)) return false;
    if (isDeclinedReadyError(application.error)) return true;
    const hasFilledContent = Boolean(
      card &&
      (card.answers.length > 0 ||
        card.attachments.length > 0 ||
        card.letter !== null ||
        card.intermediateSaved),
    );
    if (hasFilledContent) return false;
    return Boolean(
      application.error?.trim() ||
      (card != null &&
        (isDeclinedReadyError(input.detail) ||
          isDeclinedReadyError(input.summary))),
    );
  }
  if (input.state !== "ready") return false;
  return isDeclinedReadyError(input.error);
}

/**
 * The effective work state shown across Applications, Needs you, Activity, and
 * detail views so legacy declined `ready` rows always render as `stopped`.
 */
export function effectiveApplicationWorkState(
  input: ApplicationDetails | ApplicationWorkSummary,
): ApplicationWorkState | null {
  if ("application" in input) {
    return isUnfilledDeclinedApplication(input)
      ? "stopped"
      : input.application.state;
  }
  return isUnfilledDeclinedApplication(input) ? "stopped" : input.state;
}
