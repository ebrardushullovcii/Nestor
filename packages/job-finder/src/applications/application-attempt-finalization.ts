import type { ApplicationRow } from "@nestor/contracts";
import { sanitizeApplicationResult } from "./application-result-evidence";
import { recordApplicationQuestionBatch } from "./application-question-batch";
import { readApplicationFinalResult } from "./application-final-result";
import { readEffectiveApplicationResult } from "./application-effective-results";
import { buildFinalApplicationWork } from "./application-final-work";
import { saveFinalApplicationWork } from "./application-final-storage";
import { finishApplicationFromLedger } from "./application-final-ledger";
import { finishFailedApplicationResult } from "./application-failed-result";
import { recordApplicationEligibilityFollowup } from "./application-eligibility-followup";
import { finishApplicationAccessFollowup } from "./application-access-followup";
import { finishApplicationResult } from "./application-finish-result";
import type { ApplicationAttemptDependencies } from "./application-attempt-dependencies";
import type { ApplicationStepResult } from "./application-step-runner";
import type { prepareApplicationAttempt } from "./application-attempt-preparation";
import type { createApplicationAttemptProgress } from "./application-attempt-progress";
import type { executePreparedApplicationAttempt } from "./application-attempt-execution";

export function* finalizeApplicationAttempt(
  attempt: { row: ApplicationRow; signal: AbortSignal },
  ports: Pick<
    ApplicationAttemptDependencies,
    | "applications"
    | "current"
    | "jobs"
    | "closeAllPages"
    | "planLateReceiptCheck"
    | "closePage"
    | "parkRejectedRequest"
    | "browser"
    | "requeueAfterNetworkLoss"
    | "uploadRepaired"
    | "deps"
    | "waiting"
    | "showAccessPage"
    | "matchesCurrentApprovedAggressive"
    | "send"
    | "leaveForPerson"
    | "onError"
  >,
  prepared: NonNullable<
    ApplicationStepResult<ReturnType<typeof prepareApplicationAttempt>>
  >,
  {
    progress,
    executed,
  }: {
    progress: NonNullable<ReturnType<typeof createApplicationAttemptProgress>>;
    executed: NonNullable<
      ApplicationStepResult<
        ReturnType<typeof executePreparedApplicationAttempt>
      >
    >;
  },
) {
  const { row } = attempt;
  const {
    history,
    runSettingsResult,
    admission,
    job,
    resumeFiles,
    attachments,
  } = prepared;
  const { formProgress, retention } = progress;
  const { result } = executed;
  const { authority } = prepared;
  const persisted = yield* persistApplicationFinalResult(
    attempt,
    ports,
    prepared,
    { progress, executed },
  );
  if (!persisted) return;
  const { finalResult, evidence, ledger, storedWork } = persisted;

  if (
    !(yield* finishApplicationFromLedger({
      result,
      formProgress,
      sanitizedResult: evidence.sanitizedResult,
      ...ledger,
      ...ports,
      row,
      employerWeeklyLimit: admission.employerWeeklyLimit,
      job,

      recordedSend: finalResult.recordedSend,

      recordedSiteQuotaCooldown: storedWork.recordedSiteQuotaCooldown,
    }))
  )
    return;
  const failedResult = yield* finishFailedApplicationResult({
    shouldRetainFailedApplicationPage:
      retention.shouldRetainFailedApplicationPage,
    result,
    ...ports,
    identity: runSettingsResult.identity,

    ...attempt,

    sanitizedResult: evidence.sanitizedResult,
    formProgress,

    recordedSiteQuotaCooldown: storedWork.recordedSiteQuotaCooldown,
  });
  if (!failedResult) return;

  const eligibility = yield* recordApplicationEligibilityFollowup({
    prepared: finalResult.prepared,
    ...admission,
    ...ports,

    row,
    target: runSettingsResult.target,
    origin: attachments.origin,
    sanitizedResult: evidence.sanitizedResult,
  });
  if (!eligibility) return;

  recordApplicationQuestionBatch({
    result,
    ...ports,
    ...runSettingsResult,
    job,
    profile: admission.profile,

    row,
    formProgress,
  });
  if (
    !(yield* finishApplicationAccessFollowup({
      ...failedResult,
      ...finalResult,
      ...ports,
      row,
      result,
      ...runSettingsResult,
      formProgress,
      job,
    }))
  )
    return;
  yield* finishApplicationResult({
    result,
    switchedToAlwaysApplyMidRun: eligibility.switchedToAlwaysApplyMidRun,
    ...ports,

    ...attempt,
    recordedSiteQuotaCooldown: storedWork.recordedSiteQuotaCooldown,
    sanitizedResult: evidence.sanitizedResult,

    ...finalResult,

    artifact: resumeFiles.artifact,

    envelope: authority.envelope,
    profileDigest: runSettingsResult.profileDigest,

    formProgress,
    earlierSend: history.earlierSend,
    sends: runSettingsResult.sends,

    reviewRefill: runSettingsResult.reviewRefill,

    identity: runSettingsResult.identity,
  });
}

function* persistApplicationFinalResult(
  attempt: { row: ApplicationRow; signal: AbortSignal },
  ports: Pick<
    ApplicationAttemptDependencies,
    | "applications"
    | "current"
    | "jobs"
    | "closeAllPages"
    | "planLateReceiptCheck"
    | "closePage"
    | "parkRejectedRequest"
    | "browser"
    | "requeueAfterNetworkLoss"
    | "uploadRepaired"
    | "deps"
    | "waiting"
    | "showAccessPage"
    | "matchesCurrentApprovedAggressive"
    | "send"
    | "leaveForPerson"
    | "onError"
  >,
  prepared: NonNullable<
    ApplicationStepResult<ReturnType<typeof prepareApplicationAttempt>>
  >,
  {
    progress,
    executed,
  }: {
    progress: NonNullable<ReturnType<typeof createApplicationAttemptProgress>>;
    executed: NonNullable<
      ApplicationStepResult<
        ReturnType<typeof executePreparedApplicationAttempt>
      >
    >;
  },
) {
  const { row } = attempt;
  const { applications } = ports;
  const {
    history,
    runSettingsResult,
    previous,
    admission,
    job,
    resumeFiles,
    attachments,
    authority,
  } = prepared;
  const { formProgress, progressWriter, mailbox, presses, usageRecorder } =
    progress;
  const { result } = executed;
  const finalResult = readApplicationFinalResult({
    ...attempt,
    ...progress,
    ...history,
    ...runSettingsResult,

    previous,

    profile: admission.profile,
    job,
    handoffReview: progressWriter.handoffReview,

    result,

    applications,
  });
  const evidence = sanitizeApplicationResult({
    ...mailbox,
    result,
    accessHandoff: finalResult.accessHandoff,
  });
  const ledger = yield* readEffectiveApplicationResult({
    ...history,
    identity: runSettingsResult.identity,
    preparationSends: presses.preparationSends,
    recordedSend: finalResult.recordedSend,
    row,
    previous,
    usageRecorder,
  });
  const finalWork = buildFinalApplicationWork({
    ...finalResult,
    result,
    formProgress,
    ...ledger,
    ...runSettingsResult,
    sanitizedResult: evidence.sanitizedResult,
    job,
    artifact: resumeFiles.artifact,
    preparedSnapshot: resumeFiles.preparedSnapshot,
    previous,
    answerDependencies: attachments.answerDependencies,
    applications,
    row,
    ...history,
    durableEvidenceOptions: mailbox.durableEvidenceOptions,
  });
  const storedWork = saveFinalApplicationWork({
    ...ports,
    row,

    ...ledger,
    ...finalWork,

    profileDigest: runSettingsResult.profileDigest,
    previous,
    artifact: resumeFiles.artifact,
    envelope: authority.envelope,
    ...finalResult,
    ...evidence,
    origin: attachments.origin,
    job,
  });
  if (!storedWork) return;
  return { finalResult, evidence, ledger, storedWork };
}
