import { isAiProviderAccessMessage } from "@nestor/ai-providers";
import type { AiAccessWatch } from "../../shared/ai-access-watch";
import type { ApplicationStore } from "@nestor/db/applications";
import type { ApplicationServiceDeps } from "./application-service-deps";
import type {
  createLifecycleState,
  createAccountCheckState,
  createPausedState,
} from "../queue/application-workers";

type CreateApplicationAiAccountInput = {
  applications: ApplicationStore;
  isResumeApplyReady: (jobId: number) => boolean;
  deps: ApplicationServiceDeps;
  wake: () => void;
  workerCount: () => number;
  rejectedRequests: Set<number>;
  factsRecheck: () => { settledBy: number; activeIds: number[] };
  access: () => AiAccessWatch;
  lifecycleState: ReturnType<typeof createLifecycleState>;
  pausedState: ReturnType<typeof createPausedState>;
  accountCheckState: ReturnType<typeof createAccountCheckState>;
};

export function createApplicationAiAccount({
  applications,
  isResumeApplyReady,
  deps,
  wake,
  workerCount,
  rejectedRequests,
  factsRecheck,
  access,
  lifecycleState,
  pausedState,
  accountCheckState,
}: CreateApplicationAiAccountInput) {
  /**
   * Applications the AI account refused go back in the queue, through the
   * same path as Try again: all of them once calls go through again, or the
   * oldest as the check while it still refuses. Each is tried once per
   * recovery; the queue runs them at its normal pace.
   */
  const retryRefusedApplications = (only?: "oldest"): boolean => {
    if (lifecycleState.stopped) return false;
    let queued = false;
    for (const row of applications.listWorkInState("failed", -1)) {
      if (!isAiProviderAccessMessage(row.error)) continue;
      if (!isResumeApplyReady(row.jobId)) continue;
      if (!queued && !deps.aiClient.getStatus("apply").ready) return false;
      if (
        applications.retryPreparation(row.id, row.attempt, { automatic: true })
      )
        queued = true;
      if (queued && only) break;
    }
    if (queued) wake();
    return queued;
  };

  /** The check while the account refuses: one waiting application, claimed now. */
  const checkWithOneApplication = (): boolean => {
    if (
      lifecycleState.stopped ||
      workerCount() > 0 ||
      pausedState.lastKnownPaused
    )
      return false;
    const waitingRow =
      applications.hasDueReceiptCheck() ||
      retryRefusedApplications("oldest") ||
      (applications.hasClaimableWork(rejectedRequests, factsRecheck()) &&
        deps.aiClient.getStatus("apply").ready);
    if (!waitingRow) return false;
    accountCheckState.checksAllowed = access().status() === "blocked" ? 1 : 0;
    wake();
    return true;
  };
  return { retryRefusedApplications, checkWithOneApplication };
}
