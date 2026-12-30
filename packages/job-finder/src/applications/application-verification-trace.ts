import type { SubmissionOutcomeRecord } from "@nestor/contracts";
import { traceApplyLifecycle } from "@nestor/core/run-trace";

export function traceVerificationOutcome(
  receipt: SubmissionOutcomeRecord,
  previous?: SubmissionOutcomeRecord,
) {
  const waiting =
    receipt.browserAction?.reason === "awaiting_email_verification";
  const verification =
    receipt.browserAction?.verificationForm ??
    previous?.browserAction?.verificationForm;
  function readVerificationTraceUrl() {
    return (
      verification?.origin ??
      (waiting
        ? receipt.evidence[0]?.destination.origin
        : previous?.evidence[0]?.destination.origin) ??
      null
    );
  }
  const url = readVerificationTraceUrl();
  const sendCallId = receipt.idempotencyKey;
  if (waiting) {
    traceApplyLifecycle({
      event: "verification_wait",
      url,
      sendCallId,
      outcome: "waiting",
    });
  } else if (
    (verification ||
      previous?.browserAction?.reason === "awaiting_email_verification") &&
    (receipt.outcome === "submitted" || receipt.outcome === "not_submitted")
  ) {
    traceApplyLifecycle({
      event: "verification_resolved",
      url,
      sendCallId,
      outcome: receipt.outcome === "submitted" ? "confirmed" : "failed",
    });
  }
}
