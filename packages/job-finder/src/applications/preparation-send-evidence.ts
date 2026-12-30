import type { applicationIdentity } from "./application-identity";
import { resolveSafeSendDestinationUrl } from "./confirmed-submission-details";
import type { ApplyPrePressSnapshot } from "@nestor/browser-agent";
import {
  SubmissionOutcomeRecordSchema,
  type ApplicationAttemptProgress,
  type ApplicationReviewCard,
  type JobDetail,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { randomUUID } from "node:crypto";
import type { createApplyFormPreparer } from "../applying/agent-application-preparation";
import type { ApplicationStepResult } from "./application-step-runner";
import type { lookupPreparationSend } from "./preparation-send-lookup";
import type { validatePreparationReceiptRevision } from "./preparation-send-validation";
import type { createFormProgress } from "./application-attempt-state";

type BuildPreparationReceiptRevisionInput = {
  previous: SubmissionOutcomeRecord;
  identity: ReturnType<typeof applicationIdentity>;
  formProgress: ReturnType<typeof createFormProgress>;
  decision: Parameters<
    NonNullable<
      Parameters<typeof createApplyFormPreparer>[0]["recordSendOutcome"]
    >
  >[0];
  recordPrePressSnapshot: (
    sendCallId: string,
    prePress: ApplyPrePressSnapshot | undefined,
    preparedAt: string,
    review?: ApplicationReviewCard,
  ) => void;
  snapshotFor: (
    send: SubmissionOutcomeRecord,
  ) => NonNullable<ApplicationAttemptProgress["sends"]>[number] | undefined;
  target: string;
  job: JobDetail;
  sendSnapshots: Map<
    string,
    NonNullable<ApplicationAttemptProgress["sends"]>[number]
  >;
  inferredSend: NonNullable<
    ApplicationStepResult<ReturnType<typeof lookupPreparationSend>>
  >["inferredSend"];
  reportOutcomeId: NonNullable<
    ApplicationStepResult<ReturnType<typeof lookupPreparationSend>>
  >["reportOutcomeId"];
  outcome: Exclude<
    ReturnType<typeof validatePreparationReceiptRevision>,
    { completed: unknown }
  >["outcome"];
  sanitizedEvidence: string;
  reason: Exclude<
    ReturnType<typeof validatePreparationReceiptRevision>,
    { completed: unknown }
  >["reason"];
};

export function buildPreparationReceiptRevision(
  state: BuildPreparationReceiptRevisionInput,
) {
  const {
    previous,
    identity,
    decision,
    recordPrePressSnapshot,
    snapshotFor,
    target,
    job,
    sendSnapshots,
    inferredSend,
    reportOutcomeId,
    outcome,
    sanitizedEvidence,
    reason,
  } = state;

  const at = new Date().toISOString();
  const isPriorAttemptOutcome = previous.resultId !== identity.resultId;
  // A fresh Apply can discover a receipt from an earlier attempt.
  // Link its check to that call, never to the new submission.
  const checkedSources = isPriorAttemptOutcome
    ? state.formProgress.attemptProgress?.investigations?.filter(
        (entry) => entry.channel !== "auxiliary_tab",
      )
    : undefined;
  // Persist a current-attempt auxiliary snapshot BEFORE the send
  // ledger resolves so crash recovery and send-guards' atomic
  // projection always see the snapshot with the confirmed send.
  if (
    decision.outcome === "confirmed" &&
    decision.prePressSnapshot &&
    !isPriorAttemptOutcome
  ) {
    recordPrePressSnapshot(
      previous.idempotencyKey,
      decision.prePressSnapshot,
      at,
    );
  }
  const priorEvidenceUrls = previous.evidence
    .map((entry) =>
      entry.destination
        ? `${entry.destination.origin}${entry.destination.safePath}`
        : null,
    )
    .filter((url): url is string => Boolean(url));
  function resolveReceiptRevisionDestination() {
    return isPriorAttemptOutcome
      ? resolveSafeSendDestinationUrl(
          snapshotFor(previous)?.observation.pageUrl,
          priorEvidenceUrls[0] ?? target,
          [...priorEvidenceUrls.slice(1), target, job.url],
        )
      : resolveSafeSendDestinationUrl(
          decision.pageUrl,
          sendSnapshots.get(previous.idempotencyKey)?.observation.pageUrl ??
            snapshotFor(previous)?.observation.pageUrl ??
            target,
          [target, job.url],
        );
  }
  const destination = resolveReceiptRevisionDestination();
  const baseOutcomeId = previous.id.replace(/(?:_model_[0-9a-f-]+)+$/iu, "");
  const receipt = SubmissionOutcomeRecordSchema.parse({
    ...previous,
    id: inferredSend
      ? reportOutcomeId
      : `${baseOutcomeId || previous.id}_model_${randomUUID()}`,
    outcome,
    verifiedAt:
      decision.outcome === "uncertain" || decision.outcome === "waiting"
        ? null
        : at,
    evidence: [
      {
        id: `model_${randomUUID()}`,
        kind: "employer_site_state",
        observedAt: at,
        destination: {
          origin: destination.origin,
          safePath: destination.pathname,
        },
        ...(checkedSources?.length
          ? {
              receiptCheck: {
                automatic: false,
                investigations: checkedSources,
              },
            }
          : {}),
        artifactRefId: null,
        summary: sanitizedEvidence,
      },
    ],
    retry: {
      eligible: false,
      blockReason:
        decision.outcome === "confirmed"
          ? "submission_confirmed"
          : decision.outcome === "failed"
            ? "policy_decision"
            : "outcome_uncertain",
    },
    browserAction: {
      ...previous.browserAction,
      reason,
      ...(decision.verificationForm
        ? { verificationForm: decision.verificationForm }
        : {}),
    },
  });
  return { receipt, at };
}
