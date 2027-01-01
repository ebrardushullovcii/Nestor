import type { AiAccessWatch } from "../../shared/ai-access-watch";
import type {
  createResumeStageState,
  createResumeLifecycle,
  createResumeSettingsState,
} from "./resume-writer-state";
import {
  GateDeferredError,
  type StageWaiter,
  type StageActivityLookup,
  WRITER_BUFFER_SIZE,
} from "./resume-writer-state";
import type {
  ResumePipelineActions,
  ResumePermitRequest,
} from "./resume-pipeline-actions";

export function createResumeStagePermit({
  access,
  stageState,
  lifecycle,
  settingsState,
  createStageActivityLookup,
  effectiveVerifyAutoLimit,
  effectiveWriteAutoLimit,
  freeAutoWriteSlots,
  canStartAutoVerify,
  canStartAutoWrite,
  scheduleQueueRecheck,
  wakeStageGates,
}: {
  access: AiAccessWatch;
  stageState: ReturnType<typeof createResumeStageState>;
  lifecycle: ReturnType<typeof createResumeLifecycle>;
  settingsState: ReturnType<typeof createResumeSettingsState>;
} & Pick<
  ResumePipelineActions,
  | "createStageActivityLookup"
  | "effectiveVerifyAutoLimit"
  | "effectiveWriteAutoLimit"
  | "freeAutoWriteSlots"
  | "canStartAutoVerify"
  | "canStartAutoWrite"
  | "scheduleQueueRecheck"
  | "wakeStageGates"
>) {
  async function acquireStagePermit({
    jobId,
    stage,
    signal,
    immediate,
    onPromoted,
  }: ResumePermitRequest): Promise<() => void> {
    const isVerify = stage === "verify";
    const limiter = isVerify ? stageState.verifiers : stageState.writers;
    const waiters = isVerify
      ? stageState.verifyWaiters
      : stageState.writeWaiters;
    const canStartAuto = isVerify ? canStartAutoVerify : canStartAutoWrite;
    const takeAuto = () => {
      if (isVerify) stageState.activeAutoVerifiers += 1;
      else stageState.activeAutoWriters += 1;
    };
    const releaseAuto = () => {
      if (isVerify) stageState.activeAutoVerifiers -= 1;
      else stageState.activeAutoWriters -= 1;
    };
    const takePending = () => {
      if (isVerify) stageState.pendingVerifyAcquires += 1;
      else stageState.pendingWriteAcquires += 1;
    };
    const releasePending = () => {
      if (isVerify) stageState.pendingVerifyAcquires -= 1;
      else stageState.pendingWriteAcquires -= 1;
    };
    const mode = { immediate };

    while (true) {
      signal.throwIfAborted();
      const admission = { countedAsAuto: false, countedAsPending: false };
      if (!mode.immediate) {
        if (
          lifecycle.stopped ||
          access.status() === "blocked" ||
          settingsState.writeOnShortlist === false
        ) {
          throw new GateDeferredError(
            "Deferred while automatic writing is paused.",
          );
        }
        const initialActivity = createStageActivityLookup();
        if (canStartAuto(initialActivity)) {
          takeAuto();
          admission.countedAsAuto = true;
        } else {
          if (!lifecycle.retryTimer && initialActivity.searchRunning())
            scheduleQueueRecheck();
          await waitForAutoAdmission({
            jobId,
            signal,
            onPromoted,
            mode,
            admission,
            waiters,
            canStartAuto,
            takeAuto,
            takePending,
          });
        }
      }

      let releaseLimiter: (() => void) | null = null;
      try {
        if (admission.countedAsPending) {
          releasePending();
          admission.countedAsPending = false;
        }
        releaseLimiter = await limiter.acquire(signal);
      } catch (error) {
        if (admission.countedAsPending) {
          releasePending();
          admission.countedAsPending = false;
        }
        if (admission.countedAsAuto) {
          releaseAuto();
          wakeStageGates();
        }
        throw error;
      }

      // Re-check automatic admission invariants after obtaining a limiter
      // permit in case retry backoff, access blocking, writeOnShortlist=false,
      // or an active Search/Apply cap took effect while waiting.
      if (admission.countedAsAuto) {
        if (autoAdmissionPaused(lifecycle, access, settingsState)) {
          releaseAuto();
          releaseLimiter();
          wakeStageGates();
          throw new GateDeferredError(
            "Deferred while automatic writing is paused.",
          );
        }
        const exceedsCap = autoAdmissionExceedsCapacity(isVerify, stageState, {
          createStageActivityLookup,
          effectiveVerifyAutoLimit,
          effectiveWriteAutoLimit,
          freeAutoWriteSlots,
        });
        if (shouldRetryAdmission(lifecycle, settingsState, exceedsCap)) {
          releaseAuto();
          releaseLimiter();
          wakeStageGates();
          continue;
        }
      }

      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (admission.countedAsAuto) releaseAuto();
        releaseLimiter?.();
        wakeStageGates();
      };
    }
  }

  return { acquireStagePermit };
}

function waitForAutoAdmission({
  jobId,
  signal,
  onPromoted,
  mode,
  admission,
  waiters,
  canStartAuto,
  takeAuto,
  takePending,
}: {
  jobId: number;
  signal: AbortSignal;
  onPromoted: (() => void) | undefined;
  mode: { immediate: boolean };
  admission: { countedAsAuto: boolean; countedAsPending: boolean };
  waiters: StageWaiter[];
  canStartAuto: (activity: StageActivityLookup) => boolean;
  takeAuto: () => void;
  takePending: () => void;
}) {
  return new Promise<void>((resolve, reject) => {
    const entry: StageWaiter = {
      jobId,
      tryTake: (activity) => {
        if (!canStartAuto(activity)) return false;
        takeAuto();
        admission.countedAsAuto = true;
        takePending();
        admission.countedAsPending = true;
        signal.removeEventListener("abort", onAbort);
        resolve();
        return true;
      },
      promoteImmediate: () => {
        mode.immediate = true;
        onPromoted?.();
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
      defer: () => {
        signal.removeEventListener("abort", onAbort);
        reject(
          new GateDeferredError("Deferred while automatic writing is paused."),
        );
      },
    };
    const onAbort = () => {
      const idx = waiters.indexOf(entry);
      if (idx >= 0) waiters.splice(idx, 1);
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new DOMException("Aborted", "AbortError"),
      );
    };
    waiters.push(entry);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function autoAdmissionExceedsCapacity(
  isVerify: boolean,
  stageState: ReturnType<typeof createResumeStageState>,
  {
    createStageActivityLookup,
    effectiveVerifyAutoLimit,
    effectiveWriteAutoLimit,
    freeAutoWriteSlots,
  }: Pick<
    ResumePipelineActions,
    | "createStageActivityLookup"
    | "effectiveVerifyAutoLimit"
    | "effectiveWriteAutoLimit"
    | "freeAutoWriteSlots"
  >,
) {
  const recheckActivity = createStageActivityLookup();
  return isVerify
    ? stageState.activeAutoVerifiers >
        effectiveVerifyAutoLimit(recheckActivity) ||
        stageState.verifiedAwaitingWriter + stageState.activeAutoVerifiers >
          freeAutoWriteSlots(recheckActivity) + WRITER_BUFFER_SIZE
    : stageState.activeAutoWriters > effectiveWriteAutoLimit(recheckActivity);
}

function shouldRetryAdmission(
  lifecycle: ReturnType<typeof createResumeLifecycle>,
  settingsState: ReturnType<typeof createResumeSettingsState>,
  exceedsCap: boolean,
) {
  return (
    settingsState.writeOnShortlist !== true ||
    lifecycle.retryTimer !== null ||
    exceedsCap
  );
}

function autoAdmissionPaused(
  lifecycle: ReturnType<typeof createResumeLifecycle>,
  access: AiAccessWatch,
  settingsState: ReturnType<typeof createResumeSettingsState>,
) {
  return (
    lifecycle.stopped ||
    access.status() === "blocked" ||
    settingsState.writeOnShortlist === false
  );
}
