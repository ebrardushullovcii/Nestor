import type { ApplicationRow } from "@nestor/contracts";
import { sanitizeApplicationResult } from "../results/application-result-evidence";
import { recordApplicationQuestionBatch } from "../preparation/application-question-batch";
import { readApplicationFinalResult } from "../results/application-final-result";
import { readEffectiveApplicationResult } from "../results/application-effective-results";
import { buildFinalApplicationWork } from "../results/application-final-work";
import { saveFinalApplicationWork } from "../results/application-final-storage";
import { finishApplicationFromLedger } from "../send-records/application-final-ledger";
import { finishFailedApplicationResult } from "../results/application-failed-result";
import { recordApplicationEligibilityFollowup } from "../run/application-eligibility-followup";
import { finishApplicationAccessFollowup } from "../run/application-access-followup";
import { finishApplicationResult } from "../results/application-finish-result";
import type { ApplicationAttemptDependencies } from "./application-attempt-dependencies";
import type { prepareApplicationAttempt } from "../preparation/application-attempt-preparation";
import type { createApplicationAttemptProgress } from "./application-attempt-progress";
import type { executePreparedApplicationAttempt } from "./application-attempt-execution";

export async function finalizeApplicationAttempt(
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
  prepared: NonNullable<Awaited<ReturnType<typeof prepareApplicationAttempt>>>,
  {
    progress,
    executed,
  }: {
    progress: NonNullable<ReturnType<typeof createApplicationAttemptProgress>>;
    executed: NonNullable<
      Awaited<ReturnType<typeof executePreparedApplicationAttempt>>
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
  const persisted = await persistApplicationFinalResult(
    attempt,
    ports,
    prepared,
    { progress, executed },
  );
  if (!persisted) return;
  const { finalResult, evidence, ledger, storedWork } = persisted;

  if (
    !(await finishApplicationFromLedger({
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
  const failedResult = await finishFailedApplicationResult({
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

  const eligibility = await recordApplicationEligibilityFollowup({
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
    !(await finishApplicationAccessFollowup({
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
  await finishApplicationResult({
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

async function persistApplicationFinalResult(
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
  prepared: NonNullable<Awaited<ReturnType<typeof prepareApplicationAttempt>>>,
  {
    progress,
    executed,
  }: {
    progress: NonNullable<ReturnType<typeof createApplicationAttemptProgress>>;
    executed: NonNullable<
      Awaited<ReturnType<typeof executePreparedApplicationAttempt>>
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
  const ledger = await readEffectiveApplicationResult({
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
