import { createModelUsageRecorder } from "@nestor/ai-providers";
import type {
  ApplicationAttemptProgress,
  ApplicationRow,
} from "@nestor/contracts";
import { readApplicationLinkedAnswers } from "./application-linked-answers";
import { trackApplicationPresses } from "./application-run-press-tracking";
import { createProgressUsageWriter } from "./application-progress-usage";
import { createFormProgressWriter } from "./application-form-progress";
import { buildRetainedPagePolicy } from "./application-retained-page-policy";
import { wrapApplicationFlowUsage } from "./application-flow-usage";
import { trackApplicationMailboxEvidence } from "./application-mailbox-evidence";
import { createPrePressReview } from "./application-pre-press-review";
import { createPressSnapshotWriter } from "./application-press-snapshots";
import { createConfirmedWorkWriter } from "./application-confirmed-work";
import {
  createSendState,
  createFormProgress,
  createConfirmedProgress,
} from "./application-attempt-state";
import type { ApplicationAttemptDependencies } from "./application-attempt-dependencies";
import type { ApplicationStepResult } from "./application-step-runner";
import type { prepareApplicationAttempt } from "./application-attempt-preparation";

type ApplicationSendSnapshots = Map<
  string,
  NonNullable<ApplicationAttemptProgress["sends"]>[number]
>;

export function createApplicationAttemptProgress(
  attempt: { row: ApplicationRow; signal: AbortSignal },
  ports: Pick<
    ApplicationAttemptDependencies,
    | "activeRunState"
    | "deps"
    | "onError"
    | "applications"
    | "jobs"
    | "current"
    | "observeModelWait"
    | "browser"
  >,
  prepared: NonNullable<
    ApplicationStepResult<ReturnType<typeof prepareApplicationAttempt>>
  >,
) {
  const { row } = attempt;
  const { applications } = ports;
  const {
    page,
    runSettingsResult,
    resumeFiles,
    attachments,
    job,
    previous,
    admission,
  } = prepared;
  const { authority, history } = prepared;
  const sendState = createSendState();
  const presses = trackApplicationPresses({
    sendState,
    ...ports,
    row,
  });
  const formProgress = createFormProgress();
  const sendSnapshots: ApplicationSendSnapshots = new Map();
  const usageRecorder = createModelUsageRecorder();
  const confirmedProgress = createConfirmedProgress();
  const progressUsage = createProgressUsageWriter({
    confirmedProgress,
    usageRecorder,
    formProgress,
    startingUrl: page.startingUrl,
    target: runSettingsResult.target,
    applications,
    row,
    sendSnapshots,
  });
  const progressWriter = createFormProgressWriter({
    formProgress,
    usageRecorder,
    row,
    artifact: resumeFiles.artifact,
    attachmentArtifacts: attachments.attachmentArtifacts,
    ...history,
    ...ports,
    ...progressUsage,

    sendSnapshots,
    get syncConfirmedWorkInTx() {
      return confirmedWork.syncConfirmedWorkInTx;
    },
    startingUrl: page.startingUrl,
    target: runSettingsResult.target,
  });
  const retention = buildRetainedPagePolicy({
    formProgress,
    ...ports,
    ...attempt,

    sendState,
    preparationSends: presses.preparationSends,
    ...history,
    job,
  });
  const openQuestions = applications.needsYou.openFactQuestions(row.id);
  const previousQuestions = new Map(
    previous?.execution.questions.map((question) => [question.id, question]),
  );
  const linkedAnswers = readApplicationLinkedAnswers({
    applications,
    row,
    previousQuestions,
    job,
    savedAnswers: attachments.savedAnswers,
  });
  const { executeApplicationFlow } = wrapApplicationFlowUsage({
    row,
    job,
    identity: runSettingsResult.identity,
    usageRecorder,
    ...ports,
  });
  const earlierStep = previous?.execution.stepReceipts?.findLast(
    (receipt) => receipt.kind === "final",
  );
  const mailbox = trackApplicationMailboxEvidence();
  const { reviewForPress } = createPrePressReview({
    job,
    profile: admission.profile,
    retainedReview: attachments.retainedReview,
    formProgress,
  });
  const snapshots = createPressSnapshotWriter({
    sendSnapshots,
    reviewForPress,
    ...admission,
    ...progressWriter,
    formProgress,
  });
  const confirmedWork = createConfirmedWorkWriter({
    row,
    ...history,
    ...ports,
    artifact: resumeFiles.artifact,
    usageRecorder,
    job,
    target: runSettingsResult.target,
    sendSnapshots,
    previous,
    formProgress,
    answerDependencies: attachments.answerDependencies,
    durableEvidenceOptions: mailbox.durableEvidenceOptions,
    get envelope() {
      return authority.envelope;
    },
    profileDigest: runSettingsResult.profileDigest,
    confirmedProgress,

    ...progressUsage,
  });

  return {
    executeApplicationFlow,
    retention,
    mailbox,
    confirmedWork,
    linkedAnswers,
    openQuestions,
    previousQuestions,
    progressWriter,
    sendSnapshots,
    formProgress,
    earlierStep,
    reviewForPress,
    presses,
    snapshots,
    sendState,
    confirmedProgress,
    usageRecorder,
  };
}
