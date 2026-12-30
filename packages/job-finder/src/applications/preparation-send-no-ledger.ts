import type { applicationIdentity } from "./application-identity";
import { resolveSafeSendDestinationUrl } from "./confirmed-submission-details";
import type { resolveSendResume } from "../applying/verified-upload-receipts";
import type { ApplyPrePressSnapshot } from "@nestor/browser-agent";
import type {
  ApplicationAuthorityEnvelope,
  ApplicationResumeArtifact,
  ApplicationReviewCard,
  ApplicationRow,
  JobDetail,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { createApplyFormPreparer } from "../applying/agent-application-preparation";
import { recordReportedSend } from "../applying/record-reported-send";
import { traceVerificationOutcome } from "./application-verification-trace";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { lookupPreparationSend } from "./preparation-send-lookup";

type RecordPreparationWithoutArmedSendInput = {
  ledger: NonNullable<
    ApplicationStepResult<ReturnType<typeof lookupPreparationSend>>
  >["ledger"];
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
  reportedKey: NonNullable<
    ApplicationStepResult<ReturnType<typeof lookupPreparationSend>>
  >["reportedKey"];
  repository: NonNullable<
    ApplicationStepResult<ReturnType<typeof lookupPreparationSend>>
  >["repository"];
  identity: ReturnType<typeof applicationIdentity>;
  row: ApplicationRow;
  envelope: ApplicationAuthorityEnvelope | null;
  mode: "prepare_only" | "confirm_before_submit" | "autonomous_submit";
  resumeForPress: (
    row: ApplicationRow,
    artifact: ApplicationResumeArtifact,
    attachments: Parameters<typeof resolveSendResume>[1],
  ) => {
    version: ReturnType<typeof resolveSendResume>["version"];
    loadBytes: () => Promise<Uint8Array>;
  };
  artifact: ApplicationResumeArtifact;
  reviewForPress: (
    prePress: ApplyPrePressSnapshot,
    preparedAt: string,
  ) => ApplicationReviewCard;
  sanitizedEvidence: string;
  target: string;
  job: JobDetail;
  retainSend: (receipt: SubmissionOutcomeRecord) => void;
  persistConfirmedSubmissionDetails: (receipt: SubmissionOutcomeRecord) => void;
  applications: ApplicationStore;
  applyScheduledReceiptCheck: (receipt: SubmissionOutcomeRecord) => string;
};

export function* recordPreparationWithoutArmedSend(
  state: RecordPreparationWithoutArmedSendInput,
) {
  const {
    ledger,
    decision,
    recordPrePressSnapshot,
    reportedKey,
    repository,
    identity,
    row,
    mode,
    resumeForPress,
    artifact,
    reviewForPress,
    sanitizedEvidence,
    target,
    job,
    retainSend,
    persistConfirmedSubmissionDetails,
    applications,
    applyScheduledReceiptCheck,
  } = state;

  if (!ledger) {
    const reportAt = new Date().toISOString();
    // Persist an out-of-band auxiliary snapshot BEFORE the send
    // ledger commits so crash recovery and send-guards' atomic
    // projection always see the snapshot with the confirmed send.
    if (decision.outcome === "confirmed" && decision.prePressSnapshot) {
      recordPrePressSnapshot(reportedKey, decision.prePressSnapshot, reportAt);
    }
    const recorded = yield* waitFor(
      recordReportedSend({
        repository,
        lineage: {
          ...identity,
          jobId: String(row.jobId),
          campaignId: null,
        },
        envelope: state.envelope,
        mode,
        resumeBytes: yield* waitFor(
          resumeForPress(
            row,
            artifact,
            decision.prePressSnapshot
              ? reviewForPress(decision.prePressSnapshot, reportAt).attachments
              : undefined,
          ).loadBytes(),
        ),
        decision: {
          ...decision,
          evidence: sanitizedEvidence,
          sendCallId: reportedKey,
          pageUrl: resolveSafeSendDestinationUrl(decision.pageUrl, target, [
            job.url,
          ]).toString(),
        },
        now: reportAt,
      }),
    );
    const receipt = "outcome" in recorded ? recorded.outcome : null;
    if (!receipt)
      return {
        completed: {
          recorded: false,
          content:
            "detail" in recorded
              ? recorded.detail
              : "The model report could not be recorded.",
        },
      };
    retainSend(receipt);
    if (receipt.outcome === "submitted") {
      if (decision.prePressSnapshot && receipt.resultId === identity.resultId) {
        recordPrePressSnapshot(
          receipt.idempotencyKey,
          decision.prePressSnapshot,
          receipt.verifiedAt ?? receipt.attemptedAt,
        );
      }
      persistConfirmedSubmissionDetails(receipt);
    }
    if (decision.outcome === "waiting") {
      applications.recordUnsettledSend(row.id, row.attempt, receipt);
      traceVerificationOutcome(receipt);
    }
    const scheduledNote = applyScheduledReceiptCheck(receipt);
    return {
      completed: {
        recorded: true,
        sendCallId: receipt.idempotencyKey,
        ...(receipt.resultId !== identity.resultId
          ? { priorAttempt: true }
          : {}),
        content: `Recorded ${decision.outcome}: ${sanitizedEvidence}. No browser action was issued; the original send had no prior intent.${scheduledNote}`,
      },
    };
  }
  return {};
}
