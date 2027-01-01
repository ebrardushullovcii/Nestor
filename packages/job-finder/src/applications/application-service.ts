import { applicationIdentity } from "./application-identity";
import type { ApplicationServiceDeps } from "./admission/application-service-deps";
import { createApplicationQueuePump } from "./queue/application-queue-pump";
import { createApplicationLifecycle } from "./run/application-lifecycle";
import { createApplicationReviewCommands } from "./preparation/application-review-commands";
import { createApplicationStopCommand } from "./queue/application-stop-command";
import { createReopenApplication } from "./page-handoffs/reopen-application";
import { createReceiptCheckResume } from "./receipts/receipt-check-resume";
import { createUncertainSendCheckWorker } from "./receipts/uncertain-send-check-worker";
import { createUncertainSendInvestigation } from "./receipts/uncertain-send-investigation";

import { createApplicationServiceSetup } from "./admission/application-service-setup";
import { createApplicationServiceWorkers } from "./queue/application-service-workers";

/** Store rows own admission and progress; the existing engine owns the form and send guards. */
export function createApplicationService(deps: ApplicationServiceDeps) {
  let pumpQueue: () => void;
  const wake = () => pumpQueue();
  const setup = createApplicationServiceSetup(deps, wake);
  const work = createApplicationServiceWorkers(deps, wake, setup);
  return createApplicationCommands(deps, wake, setup, {
    ...work,
    connectQueue: (pump) => {
      pumpQueue = pump;
    },
  });
}

function createApplicationCommands(
  deps: ApplicationServiceDeps,
  wake: () => void,
  setup: ReturnType<typeof createApplicationServiceSetup>,
  work: ReturnType<typeof createApplicationServiceWorkers> & {
    connectQueue: (pump: () => void) => void;
  },
) {
  const { jobs, applications, browser } = deps;
  const {
    resumes,
    access,
    lifecycleState,
    accountCheckState,
    workers,
    listing,
    timers,
    sites,
    rejected,
    factsCutoff,
    network,
    activity,
    formRecheck,
    account,
    watchedPages,
    pages,
    resumeApproval,
    aiAccount,
  } = setup;
  const { personSend, waitingWatch, dueReceipt, claimed, connectQueue } = work;
  const lifecycle = createApplicationLifecycle({
    deps,
    applications,
    jobs,
    ...rejected,
    browser,
    recordPersonSend: personSend.recordPersonSend,
    resumes,
    reconcileInvalidatedAggressiveApplications:
      resumeApproval.reconcileInvalidatedAggressiveApplications,
    ...workers,
    wake,
    ...activity,
    noteConnectivity: network.noteConnectivity,
    watch: waitingWatch.watch,
    access,
    ...aiAccount,
    ...timers,
    lifecycleState,
    accountCheckState,
  });
  const review = createApplicationReviewCommands({
    applications,
    jobs,
    ...resumeApproval,
    closeAllPages: pages.closeAllPages,
    onError: rejected.onError,
    personSends: workers.personSends,
    notifyActivityChange: activity.notifyActivityChange,
    runClaimed: claimed.runClaimed,
    watchClosely: watchedPages.watchClosely,
    wake,
    reportSendByPerson: personSend.reportSendByPerson,
    deps,
  });
  const stopCommands = createApplicationStopCommand({
    applications,
    ...workers,
    scheduleReceiptCheckWake: timers.scheduleReceiptCheckWake,
    deps,
    onError: rejected.onError,
    ...pages,
    wake,
  });
  const reopen = createReopenApplication({
    applications,
    browser,
    onError: rejected.onError,
    findLiveRetainedAttempt: pages.findLiveRetainedAttempt,
    deps,
    waiting: workers.waiting,
    watchClosely: watchedPages.watchClosely,
    jobs,
  });
  const receiptResume = createReceiptCheckResume({ applications, resumes });
  const investigation = createUncertainSendInvestigation({
    applications,
    deps,
    jobs,
    resolveResumeArtifactForCheck: receiptResume.resolveResumeArtifactForCheck,
    browser,
    ...pages,
    ...account,
    listingDiscovery: listing.listingDiscovery,
    updateUncertainCheckSiteKey: sites.updateUncertainCheckSiteKey,
    onError: rejected.onError,
    lifecycleState,
  });
  const receiptChecks = createUncertainSendCheckWorker({
    ...workers,
    applications,
    jobs,
    runCheckUncertainSend: investigation.runCheckUncertainSend,
    offline: network.offline,
    access,
    notifyActivityChange: activity.notifyActivityChange,
    wake,
    lifecycleState,
  });
  const queue = createApplicationQueuePump({
    ...timers,
    applications,
    ...workers,
    noteConnectivity: network.noteConnectivity,
    reviewWaitingForms: formRecheck.reviewWaitingForms,
    ...rejected,
    ...activity,
    access,
    factsRecheck: factsCutoff.factsRecheck,
    retryRefusedApplications: aiAccount.retryRefusedApplications,
    nextReceiptCheck: dueReceipt.nextReceiptCheck,
    startUncertainSendCheck: receiptChecks.startUncertainSendCheck,
    deps,
    occupiedSiteKeys: sites.occupiedSiteKeys,
    browser,
    runClaimed: claimed.runClaimed,
    lifecycleState,
    accountCheckState,
  });
  connectQueue(queue.wake);
  return {
    start: lifecycle.start,
    stop: lifecycle.stop,
    isActive: activity.isActive,
    onActivityChange: activity.onActivityChange,
    wake,
    sendPrepared: review.sendPrepared,
    checkAccess: review.checkAccess,
    reportSendByPerson: personSend.reportSendByPerson,
    saveLetterEdit: review.saveLetterEdit,
    retryPreparation: review.retryPreparation,
    refillForReview: review.refillForReview,
    resolveUncertainByPerson: review.resolveUncertainByPerson,
    checkUncertainSend: receiptChecks.checkUncertainSend,
    stopApplication: stopCommands.stopApplication,
    continueBindings: stopCommands.continueBindings,
    open: reopen.openApplication,
  };
}
export type ApplicationService = ReturnType<typeof createApplicationService>;
export { applicationIdentity };
export type { ApplicationServiceDeps } from "./admission/application-service-deps";
export { createApplyHistoryReader } from "./send-evidence/application-history";
export { PERSON_SEND_INSTRUCTION } from "./run/application-form-instructions";
