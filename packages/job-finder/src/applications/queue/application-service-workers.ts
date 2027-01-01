import type { ApplicationServiceDeps } from "../admission/application-service-deps";
import { createApplicationAttemptRun } from "../attempts/application-attempt-run";
import { createApplicationReadySend } from "../send-records/application-ready-send";
import { createApplicationPersonSend } from "../send-records/application-person-send";
import { createWaitingApplicationWatch } from "../page-handoffs/waiting-application-watch";
import { createDueApplicationReceiptCheck } from "../receipts/due-application-receipt-check";
import { createClaimedApplicationAttempt } from "../attempts/claimed-application-attempt";
import { createFailedApplicationAttempt } from "../attempts/failed-application-attempt";

import type { createApplicationServiceSetup } from "../admission/application-service-setup";
export function createApplicationServiceWorkers(
  deps: ApplicationServiceDeps,
  wake: () => void,
  setup: ReturnType<typeof createApplicationServiceSetup>,
) {
  const { jobs, applications, browser } = deps;
  const {
    resumes,
    workers,
    timers,
    lateReceipt,
    sites,
    rejected,
    sendResume,
    network,
    activity,
    listing,
    modelWait,
    observedForm,
    pickerHistory,
    runMode,
    account,
    watchedPages,
    pages,
    resumeApproval,
    uploads,
    lifecycleState,
  } = setup;
  const readySend = createApplicationReadySend({
    deps,
    applications,
    resumeForPress: sendResume.resumeForPress,
    matchesCurrentApprovedAggressive:
      resumeApproval.matchesCurrentApprovedAggressive,
    ...pages,
    browser,
    submitOnObservedForm: observedForm.submitOnObservedForm,
    offline: network.offline,
    planLateReceiptCheck: lateReceipt.planLateReceiptCheck,
    waiting: workers.waiting,
  });
  const attemptRun = createApplicationAttemptRun({
    jobs,
    resumes,
    deps,
    applications,
    browser,
    ...listing,
    ...pages,
    ...workers,
    matchesCurrentApprovedAggressive:
      resumeApproval.matchesCurrentApprovedAggressive,
    modeFor: runMode.modeFor,
    ...account,
    ...rejected,
    observeModelWait: modelWait.observeModelWait,
    updateActiveSiteKey: sites.updateActiveSiteKey,
    pickerAttemptsAfterAnswers: pickerHistory.pickerAttemptsAfterAnswers,
    ...uploads,
    resumeForPress: sendResume.resumeForPress,
    submitOnObservedForm: observedForm.submitOnObservedForm,
    ...network,
    planLateReceiptCheck: lateReceipt.planLateReceiptCheck,
    send: readySend.send,
  });
  const personSend = createApplicationPersonSend({
    applications,
    jobs,
    deps,
    scheduleReceiptCheckWake: timers.scheduleReceiptCheckWake,
    ...workers,
    ...pages,
    browser,
    offline: network.offline,
    planLateReceiptCheck: lateReceipt.planLateReceiptCheck,
  });
  const waitingWatch = createWaitingApplicationWatch({
    waiting: workers.waiting,
    applications,
    closePage: pages.closePage,
    watchPlan: watchedPages.watchPlan,
    recordPersonPress: personSend.recordPersonPress,
    checkUploadRepair: uploads.checkUploadRepair,
    lifecycleState,
  });
  const dueReceipt = createDueApplicationReceiptCheck({
    scheduleReceiptCheckWake: timers.scheduleReceiptCheckWake,
    applications,
    occupiedSiteKeys: sites.occupiedSiteKeys,
    ...workers,
    jobs,
    browser,
  });
  const failed = createFailedApplicationAttempt({
    deps,
    ...rejected,
    applications,
    closePage: pages.closePage,
    ...workers,
    planLateReceiptCheck: lateReceipt.planLateReceiptCheck,
    requeueAfterNetworkLoss: network.requeueAfterNetworkLoss,
    lifecycleState,
  });
  const claimed = createClaimedApplicationAttempt({
    ...workers,
    jobs,
    applications,
    notifyActivityChange: activity.notifyActivityChange,
    deps,
    onError: rejected.onError,
    ...pages,
    run: attemptRun.run,
    ...failed,
    ...network,
    wake,
    lifecycleState,
  });

  return {
    readySend,
    attemptRun,
    personSend,
    waitingWatch,
    dueReceipt,
    failed,
    claimed,
  };
}
