import { resolveSafeSendDestinationUrl } from "./confirmed-submission-details";
import type {
  ApplicationAttemptProgress,
  JobDetail,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { sanitizeDurableMailboxEvidence } from "@nestor/core/run-trace";
import { randomUUID } from "node:crypto";
import type { createApplyFormPreparer } from "../applying/agent-application-preparation";
import { formatLocalClockWithOffset } from "./application-form-instructions";
import type { readReceiptCheckObservations } from "./application-receipt-handoff";
import type { ApplicationStepResult } from "./application-step-runner";
import type { lookupInvestigatedSend } from "./receipt-check-send-lookup";

type BuildInvestigatedSendEvidenceInput = {
  decision: Parameters<
    NonNullable<
      Parameters<typeof createApplyFormPreparer>[0]["recordSendOutcome"]
    >
  >[0];
  previousReceipt: SubmissionOutcomeRecord | null;
  previous: Exclude<
    ApplicationStepResult<ReturnType<typeof lookupInvestigatedSend>>,
    { completed: unknown }
  >["previous"];
  snapshotFor: NonNullable<
    ReturnType<typeof readReceiptCheckObservations>
  >["snapshotFor"];
  target: string;
  job: JobDetail;
  options: {
    automatic: boolean;
    onScheduleReceiptCheck: (checkAt?: number | null) => void;
  };
  investigations: NonNullable<ApplicationAttemptProgress["investigations"]>;
};

export function buildInvestigatedSendEvidence(
  state: BuildInvestigatedSendEvidenceInput,
) {
  const {
    decision,
    previousReceipt,
    previous,
    snapshotFor,
    target,
    job,
    options,
  } = state;

  const outcome =
    decision.outcome === "confirmed"
      ? "submitted"
      : decision.outcome === "failed"
        ? "not_submitted"
        : "outcome_uncertain";
  const sanitizedEvidence = sanitizeDurableMailboxEvidence(decision.evidence);
  const at = new Date().toISOString();
  const baseReceipt =
    previousReceipt?.outcome === "outcome_uncertain" ? previousReceipt : null;
  const priorReceipt = previous ?? baseReceipt;
  const priorEvidenceUrls = (priorReceipt?.evidence ?? [])
    .map((entry) =>
      entry.destination
        ? `${entry.destination.origin}${entry.destination.safePath}`
        : null,
    )
    .filter((url): url is string => Boolean(url));
  const destination = priorReceipt
    ? resolveSafeSendDestinationUrl(
        snapshotFor(priorReceipt)?.observation.pageUrl,
        priorEvidenceUrls[0] ?? target,
        [...priorEvidenceUrls.slice(1), target, job.url],
      )
    : resolveSafeSendDestinationUrl(decision.pageUrl, target, [
        job.applyUrl,
        job.url,
      ]);
  const destinationRecord = {
    origin: destination.origin,
    safePath: destination.pathname,
  };
  const evidenceEntry = {
    id: `model_${randomUUID()}`,
    kind: "employer_site_state" as const,
    observedAt: at,
    destination: destinationRecord,
    receiptCheck: {
      automatic: options.automatic,
      investigations: state.investigations,
    },
    artifactRefId: null,
    summary: sanitizedEvidence,
  };
  const noteReschedule = () => {
    if (decision.outcome === "uncertain" && decision.receiptCheck) {
      const nextAt = Date.parse(decision.receiptCheck.checkAt);
      if (Number.isFinite(nextAt) && nextAt > Date.now()) {
        options.onScheduleReceiptCheck(nextAt);
        return ` Scheduled another automatic verification-only receipt check for ${new Date(nextAt).toISOString()} (local ${formatLocalClockWithOffset(new Date(nextAt))}).`;
      }
    } else if (
      decision.outcome === "confirmed" ||
      decision.outcome === "failed"
    ) {
      options.onScheduleReceiptCheck(null);
      return "";
    }
    options.onScheduleReceiptCheck();
    return "";
  };
  return {
    outcome,
    sanitizedEvidence,
    at,
    destinationRecord,
    evidenceEntry,
    noteReschedule,
    baseReceipt,
  };
}
