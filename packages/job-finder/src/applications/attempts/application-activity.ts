import type { AiAccessWatch } from "../../shared/ai-access-watch";
import type { CheckUncertainSendResult } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import {
  createActivityControlStore,
  type JobStore,
} from "@nestor/db/job-store";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";
import type {
  createLifecycleState,
  createPausedState,
} from "../queue/application-workers";

type CreateApplicationActivityInput = {
  jobs: JobStore;
  active: Map<number, AbortController>;
  personSends: Map<number, Set<AbortController>>;
  checkingUncertain: Map<number, Promise<CheckUncertainSendResult>>;
  applications: ApplicationStore;
  access: () => AiAccessWatch;
  offline: () => boolean;
  rejectedRequests: Set<number>;
  factsRecheck: () => { settledBy: number; activeIds: number[] };
  deps: ApplicationServiceDeps;
  lifecycleState: ReturnType<typeof createLifecycleState>;
  pausedState: ReturnType<typeof createPausedState>;
};

export function createApplicationActivity({
  jobs,
  active,
  personSends,
  checkingUncertain,
  applications,
  access,
  offline,
  rejectedRequests,
  factsRecheck,
  deps,
  lifecycleState,
  pausedState,
}: CreateApplicationActivityInput) {
  const activityControl = createActivityControlStore(jobs);
  const activityListeners = new Set<(active: boolean) => void>();

  let lastReportedActive = false;

  const isActive = (): boolean => {
    if (active.size > 0 || personSends.size > 0 || checkingUncertain.size > 0) {
      return true;
    }
    if (lifecycleState.stopped) return false;
    try {
      if (applications.hasActiveExecution()) {
        return true;
      }
      if (
        !pausedState.lastKnownPaused &&
        !activityControl.read().paused &&
        access().status() !== "blocked" &&
        !offline() &&
        (applications.hasDueReceiptCheck() ||
          applications.hasClaimableWork(rejectedRequests, factsRecheck()))
      ) {
        return true;
      }
    } catch {
      // The underlying SQLite store may already be closed during teardown.
    }
    return false;
  };
  const notifyActivityChange = (): void => {
    const busy = isActive();
    if (busy === lastReportedActive) return;
    lastReportedActive = busy;
    for (const listener of [...activityListeners]) {
      try {
        listener(busy);
      } catch {
        /* An observer cannot interrupt Apply work. */
      }
    }
  };
  const readPaused = async (): Promise<boolean> => {
    const paused = await deps.isPaused();
    pausedState.lastKnownPaused = paused;
    return paused;
  };

  function onActivityChange(listener: (active: boolean) => void) {
    activityListeners.add(listener);
    return () => {
      activityListeners.delete(listener);
    };
  }
  return { isActive, notifyActivityChange, readPaused, onActivityChange };
}
