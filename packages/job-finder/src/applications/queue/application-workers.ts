import type {
  ApplicationResumeArtifact,
  CheckUncertainSendResult,
} from "@nestor/contracts";
import type { ResumeWriteLease } from "@nestor/db/job-store";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";

export function createLifecycleState(deps: ApplicationServiceDeps) {
  return {
    stopped: true,
    browserReady: !deps.waitForBrowserReady,
  };
}

export function createAccountCheckState() {
  return {
    /** Claims the periodic check may make while the AI account refuses calls. */
    checksAllowed: 0,
    checkAccessOnStart: false,
  };
}

export function createPausedState() {
  return {
    lastKnownPaused: false,
  };
}

export function createApplicationWorkers() {
  const active = new Map<number, AbortController>();
  const activeRunState = new Map<
    number,
    {
      jobId: number;
      attempt: number;
      artifact: ApplicationResumeArtifact | null;
      siteKey: string | null;
      postingKeys: string[];
      hasOpenPress: () => boolean;
      hasUnconfirmedSend: () => boolean;
    }
  >();
  const activeWriteLeases = new Map<number, ResumeWriteLease>();
  const personSends = new Map<number, Set<AbortController>>();
  const waiting = new Map<number, number>();
  // Chrome can show Continue before the run has persisted its Needs you item.
  const pendingAccessReturns = new Set<string>();
  const checkingUncertain = new Map<
    number,
    Promise<CheckUncertainSendResult>
  >();
  const checkingUncertainSiteKeys = new Map<number, string | null>();
  const uncertainCheckControllers = new Map<number, AbortController>();
  const workerCount = () => active.size + checkingUncertain.size;
  return {
    active,
    activeRunState,
    activeWriteLeases,
    personSends,
    waiting,
    pendingAccessReturns,
    checkingUncertain,
    checkingUncertainSiteKeys,
    uncertainCheckControllers,
    workerCount,
  };
}
