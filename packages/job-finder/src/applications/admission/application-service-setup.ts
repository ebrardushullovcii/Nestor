import { APP_AI_ACCESS } from "../../shared/ai-access-watch";
import { createResumeStore } from "@nestor/db/job-store";
import type { ApplicationServiceDeps } from "./application-service-deps";
import {
  createApplicationWorkers,
  createLifecycleState,
  createAccountCheckState,
  createPausedState,
} from "../queue/application-workers";
import { createApplicationModelWait } from "../attempts/application-model-wait";
import { createApplicationListingEvidence } from "../posting-review/application-listing-evidence";
import { createObservedFormSubmission } from "../send-evidence/observed-form-submission";
import { createApplicationQueueTimers } from "../queue/application-queue-timers";
import { createLateReceiptCheck } from "../receipts/late-receipt-check";
import { createActiveApplicationSites } from "./active-application-sites";
import { createRejectedApplyRequests } from "../run/rejected-apply-requests";
import { createApplicationFactsCutoff } from "../preparation/application-facts-cutoff";
import { createWaitingFormRecheck } from "../page-handoffs/waiting-form-recheck";
import { createApplicationActivity } from "../attempts/application-activity";
import { createApplicationResumeApproval } from "../preparation/application-resume-approval";
import { createApplicationSendResume } from "../send-records/application-send-resume";
import { createApplicationAiAccount } from "./application-ai-account";
import { createApplicationNetworkRecovery } from "../page-handoffs/application-network-recovery";
import { createApplicationPages } from "../page-handoffs/application-pages";
import { createApplicationUploadRepair } from "../page-handoffs/application-upload-repair";
import { createApplicationPickerHistory } from "../send-evidence/application-picker-history";
import { createApplicationRunMode } from "./application-run-mode";
import { createApplicationAccountSite } from "./application-account-site";
import { createWaitingApplicationWatchPlan } from "../page-handoffs/waiting-application-watch-plan";

export function createApplicationServiceSetup(
  deps: ApplicationServiceDeps,
  wake: () => void,
) {
  const { jobs, applications, browser } = deps;
  const resumes = createResumeStore(jobs);
  const access = () => deps.aiAccess ?? APP_AI_ACCESS;
  const lifecycleState = createLifecycleState(deps);
  const accountCheckState = createAccountCheckState();
  const pausedState = createPausedState();
  const workers = createApplicationWorkers();
  const modelWait = createApplicationModelWait({ applications });
  const listing = createApplicationListingEvidence({ deps });
  const observedForm = createObservedFormSubmission();
  const timers = createApplicationQueueTimers({ wake, lifecycleState });
  const lateReceipt = createLateReceiptCheck({ jobs, applications });
  const sites = createActiveApplicationSites({ ...workers, wake });
  const rejected = createRejectedApplyRequests({ deps, applications });
  const factsCutoff = createApplicationFactsCutoff({ active: workers.active });
  const sendResume = createApplicationSendResume({ applications });
  const network = createApplicationNetworkRecovery({
    deps,
    ...workers,
    applications,
    onError: rejected.onError,
    wake,
    lifecycleState,
  });
  const activity = createApplicationActivity({
    jobs,
    ...workers,
    applications,
    access,
    offline: network.offline,
    rejectedRequests: rejected.rejectedRequests,
    factsRecheck: factsCutoff.factsRecheck,
    deps,
    lifecycleState,
    pausedState,
  });
  const formRecheck = createWaitingFormRecheck({
    access,
    readPaused: activity.readPaused,
    applications,
    offline: network.offline,
    deps,
    wake,
    onError: rejected.onError,
    lifecycleState,
  });
  const pickerHistory = createApplicationPickerHistory({ applications });
  const runMode = createApplicationRunMode({ applications, deps });
  const account = createApplicationAccountSite({ jobs });
  const watchedPages = createWaitingApplicationWatchPlan();
  const pages = createApplicationPages({
    applications,
    waiting: workers.waiting,
    browser,
    deps,
    watchClosely: watchedPages.watchClosely,
    onError: rejected.onError,
  });
  const resumeApproval = createApplicationResumeApproval({
    resumes,
    ...workers,
    applications,
    onError: rejected.onError,
    closeAllPages: pages.closeAllPages,
  });
  const aiAccount = createApplicationAiAccount({
    applications,
    isResumeApplyReady: resumeApproval.isResumeApplyReady,
    deps,
    wake,
    workerCount: workers.workerCount,
    rejectedRequests: rejected.rejectedRequests,
    factsRecheck: factsCutoff.factsRecheck,
    access,
    lifecycleState,
    pausedState,
    accountCheckState,
  });
  const uploads = createApplicationUploadRepair({
    applications,
    browser,
    current: pages.current,
    wake,
  });

  return {
    resumes,
    access,
    lifecycleState,
    accountCheckState,
    pausedState,
    workers,
    modelWait,
    listing,
    observedForm,
    timers,
    lateReceipt,
    sites,
    rejected,
    factsCutoff,
    sendResume,
    network,
    activity,
    formRecheck,
    pickerHistory,
    runMode,
    account,
    watchedPages,
    pages,
    resumeApproval,
    aiAccount,
    uploads,
  };
}
