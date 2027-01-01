import type { ResumeServiceDeps } from "../resume-service-deps";
import type { JobStore } from "@nestor/db/job-store";
import type { AiAccessWatch } from "../../shared/ai-access-watch";
import type {
  createResumeStageState,
  createResumeLifecycle,
  createResumeSettingsState,
} from "./resume-writer-state";
import {
  type StageActivityLookup,
  RESUME_PIPELINE_LIMITS,
  WRITER_BUFFER_SIZE,
  SEARCH_RECHECK_MS,
  type StageWaiter,
} from "./resume-writer-state";
import type { ResumePipelineActions } from "./resume-pipeline-actions";
import { hasActiveApplyWork } from "../../job-search/fit-queue";
import type { ResumeWriterInputs } from "../write-resume";
import { resolveSpeedLimits } from "@nestor/contracts";

export function createResumeStageGates({
  deps,
  store,
  access,
  stageState,
  lifecycle,
  settingsState,
  pump,
}: {
  deps: ResumeServiceDeps;
  store: JobStore;
  access: AiAccessWatch;
  stageState: ReturnType<typeof createResumeStageState>;
  lifecycle: ReturnType<typeof createResumeLifecycle>;
  settingsState: ReturnType<typeof createResumeSettingsState>;
} & Pick<ResumePipelineActions, "pump">) {
  // A parked search keeps state='running' in the store with a non-null error
  // message while waiting for the person or account recovery; only an active
  // (non-parked) search should throttle background resume stages.
  const isSearchRunning = () => {
    if (deps.isSearchActive) return deps.isSearchActive();
    const latest = store.searches.latest();
    return latest?.state === "running" && !latest.error;
  };

  const isApplyRunning = () =>
    deps.isApplyActive ? deps.isApplyActive() : hasActiveApplyWork(store);

  const createStageActivityLookup = (): StageActivityLookup => {
    let search: boolean | null = null;
    let apply: boolean | null = null;
    return {
      searchRunning: () => (search ??= isSearchRunning()),
      applyRunning: () => (apply ??= isApplyRunning()),
    };
  };

  const effectiveVerifyAutoLimit = (activity?: StageActivityLookup): number => {
    const limits = RESUME_PIPELINE_LIMITS[stageState.currentSpeedLevel];
    let cap = stageState.verifiers.capacity();
    const searchRunning = activity
      ? activity.searchRunning()
      : isSearchRunning();
    const applyRunning = activity ? activity.applyRunning() : isApplyRunning();
    if (searchRunning) cap = Math.min(cap, limits.verifyDuringSearch);
    if (applyRunning) cap = Math.min(cap, limits.verifyDuringApply);
    return cap;
  };

  const effectiveWriteAutoLimit = (activity?: StageActivityLookup): number => {
    const limits = RESUME_PIPELINE_LIMITS[stageState.currentSpeedLevel];
    let cap = stageState.writers.capacity();
    const searchRunning = activity
      ? activity.searchRunning()
      : isSearchRunning();
    const applyRunning = activity ? activity.applyRunning() : isApplyRunning();
    if (searchRunning) cap = Math.min(cap, limits.writeDuringSearch);
    if (applyRunning) cap = Math.min(cap, limits.writeDuringApply);
    return cap;
  };

  const freeAutoWriteSlots = (activity?: StageActivityLookup): number =>
    Math.max(
      0,
      Math.min(
        effectiveWriteAutoLimit(activity) - stageState.activeAutoWriters,
        stageState.writers.capacity() -
          stageState.writers.active() -
          stageState.pendingWriteAcquires,
      ),
    );

  const canStartAutoVerify = (activity?: StageActivityLookup): boolean => {
    if (
      lifecycle.stopped ||
      lifecycle.retryTimer ||
      access.status() === "blocked" ||
      settingsState.writeOnShortlist !== true ||
      stageState.verifiers.active() + stageState.pendingVerifyAcquires >=
        stageState.verifiers.capacity()
    ) {
      return false;
    }
    const lookup = activity ?? createStageActivityLookup();
    return (
      stageState.activeAutoVerifiers < effectiveVerifyAutoLimit(lookup) &&
      stageState.verifiedAwaitingWriter + stageState.activeAutoVerifiers <
        freeAutoWriteSlots(lookup) + WRITER_BUFFER_SIZE
    );
  };

  const canStartAutoWrite = (activity?: StageActivityLookup): boolean => {
    if (
      lifecycle.stopped ||
      lifecycle.retryTimer ||
      access.status() === "blocked" ||
      settingsState.writeOnShortlist !== true ||
      stageState.writers.active() + stageState.pendingWriteAcquires >=
        stageState.writers.capacity()
    ) {
      return false;
    }
    return stageState.activeAutoWriters < effectiveWriteAutoLimit(activity);
  };

  const scheduleQueueRecheck = () => {
    if (
      lifecycle.stopped ||
      lifecycle.searchRecheckTimer ||
      lifecycle.retryTimer
    )
      return;
    lifecycle.searchRecheckTimer = setTimeout(() => {
      lifecycle.searchRecheckTimer = null;
      if (!lifecycle.retryTimer) {
        wakeStageGates();
        pump();
      }
    }, SEARCH_RECHECK_MS);
    lifecycle.searchRecheckTimer.unref();
  };

  const wakeStageGates = () => {
    if (
      lifecycle.stopped ||
      (stageState.writeWaiters.length === 0 &&
        stageState.verifyWaiters.length === 0)
    )
      return;
    const activity = createStageActivityLookup();
    drainWaiters(stageState.writeWaiters, activity);
    drainWaiters(stageState.verifyWaiters, activity);
    if (
      !lifecycle.retryTimer &&
      (stageState.verifyWaiters.length > 0 ||
        stageState.writeWaiters.length > 0) &&
      activity.searchRunning()
    ) {
      scheduleQueueRecheck();
    }
  };

  return {
    createStageActivityLookup,
    effectiveVerifyAutoLimit,
    effectiveWriteAutoLimit,
    freeAutoWriteSlots,
    canStartAutoVerify,
    canStartAutoWrite,
    scheduleQueueRecheck,
    wakeStageGates,
    syncSpeedLevel: (settings: ResumeWriterInputs["settings"]) =>
      syncSpeedLevel(settings, stageState, wakeStageGates),
    deferAllGateWaiters: () => deferAllGateWaiters(stageState),
    promoteParkedWaiter: (jobId: number) =>
      promoteParkedWaiter(stageState, jobId),
  };
}

function deferAllGateWaiters(
  stageState: ReturnType<typeof createResumeStageState>,
) {
  for (const entry of stageState.verifyWaiters.splice(0)) entry.defer();
  for (const entry of stageState.writeWaiters.splice(0)) entry.defer();
}

function promoteParkedWaiter(
  stageState: ReturnType<typeof createResumeStageState>,
  jobId: number,
): boolean {
  for (const queue of [stageState.writeWaiters, stageState.verifyWaiters]) {
    const idx = queue.findIndex((entry) => entry.jobId === jobId);
    if (idx >= 0) {
      const [entry] = queue.splice(idx, 1);
      entry!.promoteImmediate();
      return true;
    }
  }
  return false;
}

function drainWaiters(queue: StageWaiter[], activity: StageActivityLookup) {
  let taken = 0;
  while (taken < queue.length && queue[taken]!.tryTake(activity)) {
    taken += 1;
  }
  if (taken > 0) queue.splice(0, taken);
}

function syncSpeedLevel(
  settings: ResumeWriterInputs["settings"],
  stageState: ReturnType<typeof createResumeStageState>,
  wakeStageGates: () => void,
) {
  const { level, searchPages } = resolveSpeedLimits(settings);
  const limits = RESUME_PIPELINE_LIMITS[level];
  // Posting reads use browser pages. Apply the exact page setting even
  // when the preset is unchanged, without throttling the AI writers.
  const verify = Math.min(searchPages, limits.verify);
  if (
    level === stageState.currentSpeedLevel &&
    verify === stageState.verifiers.max()
  )
    return;
  stageState.currentSpeedLevel = level;
  stageState.verifiers.setMax(verify);
  stageState.writers.setMax(limits.write);
  wakeStageGates();
}
