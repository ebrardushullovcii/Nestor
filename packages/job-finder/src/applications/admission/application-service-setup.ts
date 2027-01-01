import { APP_AI_ACCESS } from "../../shared/ai-access-watch";
import { createResumeStore } from "@nestor/db/job-store";
import type { ApplicationServiceDeps } from "./application-service-deps";
import {
  createApplicationWorkers,
  createLifecycleState,
  createAccountCheckState,
  createPausedState,
} from "../queue/application-workers";

import { createApplicationListingEvidence } from "../posting-review/application-listing-evidence";
import { createObservedFormSubmission } from "../send-evidence/observed-form-submission";
import { createApplicationQueueTimers } from "../queue/application-queue-timers";
import { createLateReceiptCheck } from "../receipts/late-receipt-check";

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

import { createApplicationAccountSite } from "./application-account-site";

import type {
  ApplicationAutomationMode,
  ApplicationRow,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import {
  withModelRequestWait,
  type ModelRequestWait,
} from "@nestor/ai-providers";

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

export function createActiveApplicationSites({
  activeRunState,
  checkingUncertainSiteKeys,
  wake,
}: {
  activeRunState: ReturnType<typeof createApplicationWorkers>["activeRunState"];
  checkingUncertainSiteKeys: Map<number, string | null>;
  wake: () => void;
}) {
  const occupiedSiteKeys = (): Set<string> => {
    const keys = new Set<string>();
    for (const state of activeRunState.values()) {
      if (state.siteKey) keys.add(state.siteKey);
    }
    for (const key of checkingUncertainSiteKeys.values()) {
      if (key) keys.add(key);
    }
    return keys;
  };
  const updateActiveSiteKey = (
    id: number,
    attempt: number,
    nextSiteKey: string | null,
  ) => {
    const tracker = activeRunState.get(id);
    if (!tracker || tracker.attempt !== attempt) return;
    if (tracker.siteKey === nextSiteKey) return;
    const previousSiteKey = tracker.siteKey;
    tracker.siteKey = nextSiteKey;
    if (previousSiteKey !== null) wake();
  };
  const updateUncertainCheckSiteKey = (
    id: number,
    nextSiteKey: string | null,
  ) => {
    if (!checkingUncertainSiteKeys.has(id)) return;
    const previousSiteKey = checkingUncertainSiteKeys.get(id) ?? null;
    if (previousSiteKey === nextSiteKey) return;
    checkingUncertainSiteKeys.set(id, nextSiteKey);
    if (previousSiteKey !== null) wake();
  };
  return { occupiedSiteKeys, updateActiveSiteKey, updateUncertainCheckSiteKey };
}

export function createApplicationRunMode({
  applications,
  deps,
}: {
  applications: ApplicationStore;
  deps: ApplicationServiceDeps;
}) {
  async function modeFor(
    row: ApplicationRow,
  ): Promise<ApplicationAutomationMode | null> {
    const instruction = applications.instructionFor(row.id);
    const requested = instruction
      ? await deps.instructionMode?.({ ...instruction, jobId: row.jobId })
      : row.mode;
    if (!requested) return null;
    if (requested !== "autonomous_submit") return requested;
    // A queued attempt may predate a change in Settings or a long resume write.
    const { settings } = await deps.readInputs();
    return row.mode === "autonomous_submit" &&
      settings.applicationAutomationMode === "autonomous_submit"
      ? "autonomous_submit"
      : "confirm_before_submit";
  }
  return { modeFor };
}

export function createApplicationModelWait({
  applications,
}: {
  applications: ApplicationStore;
}) {
  /**
   * Shows what Apply's AI request is waiting on while it fills in a form,
   * and nothing once the model answers, the run ends or it is stopped.
   */
  const observeModelWait = async <T>(
    row: { id: number; attempt: number },
    work: () => Promise<T>,
  ): Promise<T> => {
    let ended = false;
    const report = (wait: ModelRequestWait | null) => {
      try {
        applications.setModelWait(row.id, row.attempt, wait);
      } catch {
        // A status line cannot change the run.
      }
    };
    try {
      return await withModelRequestWait((wait) => {
        if (!ended) report(wait);
      }, work);
    } finally {
      ended = true;
      report(null);
    }
  };
  return { observeModelWait };
}

export function createWaitingApplicationWatchPlan() {
  /** When each waiting page is read next, and until when it is read closely. */
  const watchPlan = new Map<number, { next: number; closeUntil: number }>();
  const watchClosely = (id: number) =>
    watchPlan.set(id, { next: 0, closeUntil: Date.now() + WATCH_CLOSE_FOR_MS });

  const WATCH_CLOSE_FOR_MS = 120_000;
  return { watchClosely, watchPlan };
}
