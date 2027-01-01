import { withoutModelRequestYield } from "@nestor/ai-providers";
import type { AiAccessWatch } from "../../shared/ai-access-watch";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type {
  ApplicationRow,
  CheckUncertainSendResult,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import {
  readEmployerPacingLimitFromSettings,
  resolvePacingAndCooldownExclusions,
} from "./pacing-and-quota";
import {
  mergeDeferredApplicationIds,
  resolveSiteQueueExclusions,
} from "./site-queue-scheduling";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";
import type {
  createApplicationWorkers,
  createLifecycleState,
  createAccountCheckState,
} from "./application-workers";

type CreateApplicationQueuePumpInput = {
  scheduleReceiptCheckWake: (nextCheckAt: number | null) => void;
  applications: ApplicationStore;
  uncertainCheckControllers: Map<number, AbortController>;
  noteConnectivity: () => boolean;
  reviewWaitingForms: () => Promise<void>;
  workerCount: () => number;
  capacity: () => number;
  readPaused: () => Promise<boolean>;
  access: () => AiAccessWatch;
  rejectedRequests: Set<number>;
  factsRecheck: () => { settledBy: number; activeIds: number[] };
  retryRefusedApplications: (only?: "oldest") => boolean;
  nextReceiptCheck: () => ApplicationRow | null;
  startUncertainSendCheck: (
    id: number,
    options: { automatic: boolean },
  ) => Promise<CheckUncertainSendResult>;
  onError: (error: unknown) => void;
  clearSiteCooldownWake: () => void;
  deps: ApplicationServiceDeps;
  occupiedSiteKeys: () => Set<string>;
  activeRunState: ReturnType<typeof createApplicationWorkers>["activeRunState"];
  browser: BrowserSessionRuntime;
  scheduleSiteCooldownWake: (nextWakeAt: number | null) => void;
  runClaimed: (
    row: ApplicationRow,
    controller: AbortController,
  ) => Promise<void>;
  notifyActivityChange: () => void;
  lifecycleState: ReturnType<typeof createLifecycleState>;
  accountCheckState: ReturnType<typeof createAccountCheckState>;
};

export function createApplicationQueuePump({
  scheduleReceiptCheckWake,
  applications,
  uncertainCheckControllers,
  noteConnectivity,
  reviewWaitingForms,
  workerCount,
  capacity,
  readPaused,
  access,
  rejectedRequests,
  factsRecheck,
  retryRefusedApplications,
  nextReceiptCheck,
  startUncertainSendCheck,
  onError,
  clearSiteCooldownWake,
  deps,
  occupiedSiteKeys,
  activeRunState,
  browser,
  scheduleSiteCooldownWake,
  runClaimed,
  notifyActivityChange,
  lifecycleState,
  accountCheckState,
}: CreateApplicationQueuePumpInput) {
  let pumping: Promise<void> | null = null;
  let pumpAgain = false;

  function wake(): void {
    if (lifecycleState.stopped) return;
    scheduleReceiptCheckWake(applications.nextPendingReceiptCheckAt());
    // Even a full queue needs to observe a disconnection during a check.
    if (uncertainCheckControllers.size) noteConnectivity();
    void reviewWaitingForms();
    if (pumping) {
      pumpAgain = true;
      return;
    }
    pumping = withoutModelRequestYield(() =>
      pumpAvailableApplications({
        lifecycleState,
        workerCount,
        capacity,
        readPaused,
        accountCheckState,
        access,
        applications,
        rejectedRequests,
        factsRecheck,
        retryRefusedApplications,
        noteConnectivity,
        nextReceiptCheck,
        startUncertainSendCheck,
        onError,
        clearSiteCooldownWake,
        deps,
        occupiedSiteKeys,
        activeRunState,
        browser,
        scheduleSiteCooldownWake,
        runClaimed,
      }),
    )
      .catch((error) => {
        if (!lifecycleState.stopped) onError(error);
      })
      .finally(() => {
        pumping = null;
        notifyActivityChange();
        if (pumpAgain) {
          pumpAgain = false;
          wake();
        }
      });
  }
  return { wake };
}

async function pumpAvailableApplications({
  lifecycleState,
  workerCount,
  capacity,
  readPaused,
  accountCheckState,
  access,
  applications,
  rejectedRequests,
  factsRecheck,
  retryRefusedApplications,
  noteConnectivity,
  nextReceiptCheck,
  startUncertainSendCheck,
  onError,
  clearSiteCooldownWake,
  deps,
  occupiedSiteKeys,
  activeRunState,
  browser,
  scheduleSiteCooldownWake,
  runClaimed,
}: Pick<
  CreateApplicationQueuePumpInput,
  | "lifecycleState"
  | "workerCount"
  | "capacity"
  | "readPaused"
  | "accountCheckState"
  | "access"
  | "applications"
  | "rejectedRequests"
  | "factsRecheck"
  | "retryRefusedApplications"
  | "noteConnectivity"
  | "nextReceiptCheck"
  | "startUncertainSendCheck"
  | "onError"
  | "clearSiteCooldownWake"
  | "deps"
  | "occupiedSiteKeys"
  | "activeRunState"
  | "browser"
  | "scheduleSiteCooldownWake"
  | "runClaimed"
>) {
  function canClaimApplicationWork() {
    return !lifecycleState.stopped && workerCount() < capacity();
  }
  function isQueueBlockedByAccount() {
    return (
      access().status() === "blocked" && accountCheckState.checksAllowed === 0
    );
  }

  function isWaitingForAccessCheck(blocked: boolean) {
    return blocked && accountCheckState.checksAllowed === 0;
  }
  while (canClaimApplicationWork() && !(await readPaused())) {
    if (lifecycleState.stopped || workerCount() >= capacity()) break;
    function checkRefusedWorkOnStartup() {
      // Access is unknown on launch. Prefer work already in the queue.
      // Otherwise one previously refused application can establish that
      // access is back. Leave the rest failed until a call succeeds.
      if (accountCheckState.checkAccessOnStart && !lifecycleState.stopped) {
        accountCheckState.checkAccessOnStart = false;
        if (
          access().status() === "unknown" &&
          workerCount() === 0 &&
          !applications.hasDueReceiptCheck() &&
          !applications.hasClaimableWork(rejectedRequests, factsRecheck())
        ) {
          retryRefusedApplications("oldest");
        }
      }
    }
    checkRefusedWorkOnStartup();
    // While the AI account refuses calls, queued applications wait in
    // the queue instead of each failing; the periodic check claims one.
    if (isQueueBlockedByAccount()) break;
    // No network: queued work waits for it instead of each failing.
    if (noteConnectivity()) break;
    const pendingCheck = nextReceiptCheck();
    if (pendingCheck) {
      if (access().status() === "blocked") accountCheckState.checksAllowed--;
      void startUncertainSendCheck(pendingCheck.id, {
        automatic: true,
      }).catch((error) => {
        if (!lifecycleState.stopped) onError(error);
      });
      continue;
    }
    // An idle queue must not hydrate every form that still needs a person.
    if (!applications.hasClaimableWork(rejectedRequests, factsRecheck())) {
      clearSiteCooldownWake();
      break;
    }
    let employerLimit: number | null = null;
    try {
      employerLimit = readEmployerPacingLimitFromSettings(
        (await deps.readInputs()).settings,
      );
    } catch {
      // A failed settings read is reported by the run itself.
    }
    function cannotClaimAfterSettingsRead(paused: boolean) {
      return paused || lifecycleState.stopped || workerCount() >= capacity();
    }
    if (cannotClaimAfterSettingsRead(await readPaused())) break;
    // Network or account access can change while loading settings or
    // starting the browser. Leave the attempt untouched until ready.
    if (noteConnectivity()) break;
    const checkingAccess = access().status() === "blocked";
    if (isWaitingForAccessCheck(checkingAccess)) break;
    // Use one cutoff and active set through the synchronous claim.
    const recheck = factsRecheck();
    const deferredByPacing = resolvePacingAndCooldownExclusions({
      applications,
      candidates: applications.claimableWork(rejectedRequests, recheck),
      activeIds: recheck.activeIds,
      employerLimit,
    });
    const sites = resolveSiteQueueExclusions({
      applications,
      candidates: applications.claimableWork(
        rejectedRequests,
        recheck,
        deferredByPacing,
      ),
      occupiedSiteKeys: occupiedSiteKeys(),
      activePostingKeys: new Set(
        [...activeRunState.values()].flatMap((run) => run.postingKeys),
      ),
      sitePausedUntil: browser.applicationSitePausedUntil?.bind(browser),
    });
    scheduleSiteCooldownWake(sites.nextWakeAt);
    const deferred = mergeDeferredApplicationIds(
      deferredByPacing,
      sites.deferred,
    );
    if (!lifecycleState.browserReady && deps.waitForBrowserReady) {
      if (!applications.hasClaimableWork(rejectedRequests, recheck, deferred))
        break;
      await deps.waitForBrowserReady();
      lifecycleState.browserReady = true;
      // Sites, account access and connectivity may have changed meanwhile.
      continue;
    }
    const row = applications.claimNext(rejectedRequests, recheck, deferred);
    if (!row) break;
    if (checkingAccess) accountCheckState.checksAllowed--;
    void runClaimed(row, new AbortController());
  }
}
