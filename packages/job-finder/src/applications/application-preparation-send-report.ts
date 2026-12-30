import type { applicationIdentity } from "./application-identity";
import type { resolveSendResume } from "../applying/verified-upload-receipts";
import { isWaitingSendOutcome } from "./uncertain-send-settlement";
import type { ApplyPrePressSnapshot } from "@nestor/browser-agent";
import type {
  ApplicationAttemptProgress,
  ApplicationAuthorityEnvelope,
  ApplicationResumeArtifact,
  ApplicationReviewCard,
  ApplicationRow,
  JobDetail,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { sanitizeDurableMailboxEvidence } from "@nestor/core/run-trace";
import type { createApplyFormPreparer } from "../applying/agent-application-preparation";
import type { ApplicationServiceDeps } from "./application-service-deps";
import { formatLocalClockWithOffset } from "./application-form-instructions";
import { runApplicationSteps } from "./application-step-runner";
import { lookupPreparationSend } from "./preparation-send-lookup";
import { recordPreparationWithoutArmedSend } from "./preparation-send-no-ledger";
import { validatePreparationReceiptRevision } from "./preparation-send-validation";
import { buildPreparationReceiptRevision } from "./preparation-send-evidence";
import { commitPreparationReceiptRevision } from "./preparation-send-commit";
import type { createFormProgress } from "./application-attempt-state";

type CreateApplicationPreparationSendReportInput = {
  signal: AbortSignal;
  captureMailboxProvenance: () => void;
  durableEvidenceOptions: () => Parameters<
    typeof sanitizeDurableMailboxEvidence
  >[1];
  applications: ApplicationStore;
  row: ApplicationRow;
  scheduledCheckSendIds: Set<string>;
  offline: () => boolean;
  identity: ReturnType<typeof applicationIdentity>;
  deps: ApplicationServiceDeps;
  readSendHistory: () => Promise<
    {
      id?: string;
      runId: string;
      attemptedAt: string;
      idempotencyKey: string;
      outcome: string;
    }[]
  >;
  recordPrePressSnapshot: (
    sendCallId: string,
    prePress: ApplyPrePressSnapshot | undefined,
    preparedAt: string,
    review?: ApplicationReviewCard,
  ) => void;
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
  target: string;
  job: JobDetail;
  retainSend: (receipt: SubmissionOutcomeRecord) => void;
  persistConfirmedSubmissionDetails: (receipt: SubmissionOutcomeRecord) => void;
  formProgress: ReturnType<typeof createFormProgress>;
  snapshotFor: (
    send: SubmissionOutcomeRecord,
  ) => NonNullable<ApplicationAttemptProgress["sends"]>[number] | undefined;
  sendSnapshots: Map<
    string,
    NonNullable<ApplicationAttemptProgress["sends"]>[number]
  >;
};

export function createApplicationPreparationSendReport(
  state: CreateApplicationPreparationSendReportInput,
): NonNullable<
  Parameters<typeof createApplyFormPreparer>[0]["recordSendOutcome"]
> {
  const {
    signal,
    captureMailboxProvenance,
    durableEvidenceOptions,
    applications,
    row,
    scheduledCheckSendIds,
    offline,
    identity,
    deps,
    readSendHistory,
    recordPrePressSnapshot,
    mode,
    resumeForPress,
    artifact,
    reviewForPress,
    target,
    job,
    retainSend,
    persistConfirmedSubmissionDetails,
    snapshotFor,
    sendSnapshots,
  } = state;

  return (decision) =>
    runApplicationSteps(
      (function* () {
        signal.throwIfAborted();
        captureMailboxProvenance();
        const sanitizedEvidence = sanitizeDurableMailboxEvidence(
          decision.evidence,
          durableEvidenceOptions(),
        );
        const requestedReceiptCheckAt =
          decision.outcome === "uncertain" && decision.receiptCheck
            ? Date.parse(decision.receiptCheck.checkAt)
            : Number.NaN;
        const applyScheduledReceiptCheck = (
          receipt: SubmissionOutcomeRecord,
        ): string => {
          if (
            decision.outcome === "uncertain" &&
            receipt.outcome === "outcome_uncertain" &&
            !isWaitingSendOutcome(receipt) &&
            Number.isFinite(requestedReceiptCheckAt)
          ) {
            applications.scheduleReceiptCheck(row.id, row.attempt, {
              checkAt: requestedReceiptCheckAt,
            });
            scheduledCheckSendIds.add(receipt.idempotencyKey);
            return ` Scheduled an automatic verification-only receipt check for ${new Date(requestedReceiptCheckAt).toISOString()} (local ${formatLocalClockWithOffset(new Date(requestedReceiptCheckAt))}); this send will never be replayed.`;
          }
          if (
            (decision.outcome === "confirmed" ||
              decision.outcome === "failed") &&
            scheduledCheckSendIds.delete(receipt.idempotencyKey) &&
            scheduledCheckSendIds.size === 0 &&
            !offline()
          ) {
            applications.finishReceiptCheck(row.id, row.attempt);
          }
          return "";
        };
        const lookup = yield* lookupPreparationSend({
          identity,
          decision,
          deps,
          readSendHistory,
        });
        const recordPreparationWithoutArmedSendResult =
          yield* recordPreparationWithoutArmedSend({
            ...lookup,
            decision,
            recordPrePressSnapshot,
            identity,
            row,
            get envelope() {
              return state.envelope;
            },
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
          });
        if (recordPreparationWithoutArmedSendResult.completed !== undefined)
          return recordPreparationWithoutArmedSendResult.completed;

        const validatePreparationReceiptRevisionResult =
          validatePreparationReceiptRevision({
            ...lookup,
            identity,
            row,
            decision,
            retainSend,
            recordPrePressSnapshot,
            persistConfirmedSubmissionDetails,
            applyScheduledReceiptCheck,
          });
        if (validatePreparationReceiptRevisionResult.completed !== undefined)
          return validatePreparationReceiptRevisionResult.completed;
        const { outcome, reason } = validatePreparationReceiptRevisionResult;
        const { receipt, at } = buildPreparationReceiptRevision({
          previous: lookup.previous!,
          identity,
          formProgress: state.formProgress,
          decision,
          recordPrePressSnapshot,
          snapshotFor,
          target,
          job,
          sendSnapshots,
          inferredSend: lookup.inferredSend,
          reportOutcomeId: lookup.reportOutcomeId,
          outcome,
          sanitizedEvidence,
          reason,
        });
        return (yield* commitPreparationReceiptRevision({
          repository: lookup.repository,
          previous: lookup.previous!,
          ledger: lookup.ledger!,
          at,
          receipt,
          retainSend,
          decision,
          identity,
          recordPrePressSnapshot,
          persistConfirmedSubmissionDetails,
          applications,
          row,
          applyScheduledReceiptCheck,
          sanitizedEvidence,
        })).completed;
      })(),
    );
}
