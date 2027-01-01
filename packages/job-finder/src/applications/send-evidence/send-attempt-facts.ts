import {
  SubmissionOutcomeRecordSchema,
  type ApplicationSendPress,
} from "@nestor/contracts";

import type { ApplicationSubmissionRuntimeResult } from "../../applying/sending/application-submission-runtime";

/**
 * Plain sentences for the reason codes Nestor's own send path reports. They
 * describe what our browser did, so a failure of ours reads as ours and is
 * never mistaken for the employer's answer. Codes the model reported itself
 * need no gloss: its own words are on the record.
 */
const SEND_REASON_EXPLANATIONS: Readonly<Record<string, string>> = {
  aborted:
    "Apply was stopped before the press, so nothing was pressed and nothing reached the employer.",
  vetoed:
    "Apply was stopped just before the press, so nothing was pressed and nothing reached the employer.",
  action_error:
    "Nestor's browser could not press the send control, so nothing reached the employer. This was Nestor's failure, not the employer's answer.",
  account_window_open:
    "An account window was still open on top of the form, so Nestor pressed nothing.",
  ambiguous_final_controls:
    "Nestor found more than one control that could send this form and pressed none of them.",
  no_final_control:
    "Nestor found no control that sends this form on the page, so nothing was pressed.",
  observation_failed:
    "Nestor could not read the page just before the press, so nothing was pressed and nothing reached the employer. This was Nestor's failure, not the employer refusing; the send control may still be on the page.",
  origin_drift:
    "The page had moved to a different site before the press, so nothing was pressed.",
  control_unreachable:
    "Nestor found the same send control but could not reach it for a click. Nothing was pressed. Inspect the frame, overlays, validation and the control's enabled state. This result contains no evidence of an employer rejection or browser block.",
  stale_control:
    "The send control named for this press had changed or was gone from the page, so nothing was pressed and nothing reached the employer. Observe the page again for its current controls.",
  stale_observation:
    "The page changed after it was last read, so nothing was pressed and nothing reached the employer. Observe the page again.",
  site_unreachable:
    "The press went out, but the employer's site refused the connection, so nothing reached it.",
  form_validation_failed:
    "The employer's form rejected one or more fields, so it was not sent.",
  confirmation_timeout:
    "The press went out, but the site did not confirm receipt in time.",
  runtime_exception:
    "Nestor's browser failed during the press, so whether anything reached the employer is unknown. This was Nestor's failure.",
  immediate_recheck_failed:
    "Nestor could not confirm the form and its send control just before the press, so nothing was pressed and nothing reached the employer.",
  preflight_missing:
    "Nestor could not prepare its record of this send, so nothing was pressed. This was Nestor's failure.",
  origin_not_allowed:
    "Nestor could not confirm which site the form was on, so nothing was pressed.",
  arm_rejected:
    "The send ledger did not accept this send call, so nothing was pressed.",
};

/** The plain sentence for a send reason code, or null for one with no gloss. */
export function explainSendReason(
  reason: string | null | undefined,
): string | null {
  return reason ? (SEND_REASON_EXPLANATIONS[reason] ?? null) : null;
}

/**
 * What became of one send call: refused before any press (no ledger
 * record), or pressed with the outcome the ledger gave it.
 */
export function sendPressFacts(
  result: ApplicationSubmissionRuntimeResult,
): ApplicationSendPress | null {
  // An earlier arming of this call with no outcome to read: whether it was
  // pressed is not known here, so nothing is claimed.
  if (result.status === "recovery_needed" && !result.outcome) return null;
  if (result.status === "blocked") {
    return {
      issued: false,
      reason: result.reason,
      explanation: `${
        result.detail.trim() || explainSendReason(result.reason) || ""
      } No press was issued, so nothing reached the employer.`.trim(),
    };
  }
  const outcome = result.outcome;
  const action = outcome?.browserAction;
  const issued =
    action?.actionIssued ??
    (outcome ? outcome.outcome !== "not_submitted" : false);
  const explanation = explainSendReason(action?.reason);
  return {
    issued,
    ...(outcome ? { outcome: outcome.outcome } : {}),
    ...(action?.reason ? { reason: action.reason.slice(0, 80) } : {}),
    ...(explanation ? { explanation } : {}),
  };
}

/**
 * For a ledger record whose call never pressed anything, the sentence that
 * says so; empty for every other record.
 */
export function unpressedSendNote(record: { outcome: string }): string {
  const receipt = SubmissionOutcomeRecordSchema.safeParse(record).data;
  if (
    receipt?.outcome !== "not_submitted" ||
    receipt.browserAction?.actionIssued !== false
  )
    return "";
  // A report of a send elsewhere issues no press of its own. It says
  // nothing about delivery of the application that was being reported.
  if (receipt.evidence.some((item) => item.kind === "operator_confirmation"))
    return " The person reported non-delivery. This record issued no press of its own.";
  if (
    receipt.browserAction.reason === "model_reported_send_without_prior_intent"
  )
    return " This was a report of an earlier send, with no new press.";
  const why = explainSendReason(receipt.browserAction.reason);
  return ` No press was issued for this call, so it never reached the employer.${why ? ` ${why}` : ""}`;
}
