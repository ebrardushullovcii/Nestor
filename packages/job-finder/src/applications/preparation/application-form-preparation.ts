import { retainAfterPressObservations } from "@nestor/browser-agent";
import { createApplyFormPreparer } from "../../applying/preparation/agent-application-preparation";
import { createApplyHistoryReader } from "../send-evidence/application-history";
import { buildPreparationQuestionInput } from "./application-preparer-questions";
import { buildPreparationAttachmentInput } from "./application-preparer-attachments";
import { buildPreparationReplayInput } from "./application-preparer-replay";

import type { ExecuteApplicationFormInput } from "../run/application-form-execution-input";
import {
  buildPreparationPressTool,
  buildPreparationReceiptTool,
  buildPreparedReviewHandler,
} from "./application-form-preparation-tools";
import type { ExecuteApplicationFlowInput } from "@nestor/browser-runtime";

export function buildExecutionFormInput(
  state: ExecuteApplicationFormInput,
): ExecuteApplicationFlowInput {
  const {
    facts,
    updateActiveSiteKey,
    row,
    shouldRetainFailedApplicationPage,
    canReclaimWaitingPage,
    siteProfileFor,
    accountSite,
    artifact,
    profile,
    signal,
    applications,
    job,
    captureMailboxProvenance,
    persistProgressAndConfirmedUsage,
    identity,
    searchPreferences,
    deps,
    employerWeeklyLimit,
    earlyPacing,
    saveProgress,
    priorWaitingReceipt,
    snapshotFor,
    sendSnapshots,
  } = state;
  return {
    ...facts,
    onApplicationSiteKeyChange: (nextSiteKey) => {
      updateActiveSiteKey(row.id, row.attempt, nextSiteKey);
    },
    shouldRetainFailedApplicationPage,
    canReclaimWaitingPage,
    prepareApplicationForm: createApplyFormPreparer({
      siteProfile: siteProfileFor(accountSite, artifact, profile, signal),
      readApplicationHistory: createApplyHistoryReader(
        applications,
        job.company,
      ),
      relatedPostings: job.relatedPostings,
      earlierApplications: job.earlierApplications,
      onProgress: () => {
        captureMailboxProvenance();
        persistProgressAndConfirmedUsage();
      },
      ...buildPreparationQuestionInput(state),
      executionInput: facts,
      applicationRecordId: identity.applicationRecordId,
      searchPreferences,
      aiClient: deps.aiClient,
      envelope: state.envelope,
      siteLabel: job.company,
      employerPacing: {
        company: job.company,
        maxApplicationsPerEmployerPerWeek: employerWeeklyLimit,
        submittedLast7Days: earlyPacing.totalCount,
        recentSubmissions: earlyPacing.recentSubmissions.map(
          ({ applicationId, title, submittedAt, state }) => ({
            applicationId,
            title,
            submittedAt,
            state,
          }),
        ),
        sameWaveActiveCount: earlyPacing.activeWaveCount,
      },
      ...buildPreparationAttachmentInput(state),
      saveAttemptProgress: saveProgress,
      saveSendObservation: (sendCallId, observation) => {
        const previousSnapshot =
          priorWaitingReceipt?.idempotencyKey === sendCallId
            ? snapshotFor(priorWaitingReceipt)
            : undefined;
        const snapshot =
          sendSnapshots.get(sendCallId) ??
          (previousSnapshot ? { ...previousSnapshot } : undefined);
        if (!snapshot || !state.formProgress.attemptProgress) return;
        snapshot.afterPress = retainAfterPressObservations([
          ...(snapshot.afterPress ?? []),
          observation,
        ]);
        sendSnapshots.set(sendCallId, snapshot);
        saveProgress(state.formProgress.attemptProgress);
      },
      ...buildPreparationReplayInput(state),
      submitApplication: buildPreparationPressTool(state),
      recordSendOutcome: buildPreparationReceiptTool(state),
      onPrepared: buildPreparedReviewHandler(state),
    }),
  };
}
