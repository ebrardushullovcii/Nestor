import type { ResumeServiceDeps } from "../resume-service-deps";
import type { JobStore, ResumeStore } from "@nestor/db/job-store";
import {
  type createResumeBookkeeping,
  type createResumeStageState,
  type createResumeLifecycle,
  type createResumeSettingsState,
  type createResumeAccessState,
  SEARCH_RECHECK_MS,
} from "./resume-writer-state";
import type {
  ResumePipelineActions,
  ResumeWriteRun,
} from "./resume-pipeline-actions";

export type WriteExecutionDeps = {
  deps: ResumeServiceDeps;
  store: JobStore;
  resumes: ResumeStore;
  bookkeeping: ReturnType<typeof createResumeBookkeeping>;
  stageState: ReturnType<typeof createResumeStageState>;
  lifecycle: ReturnType<typeof createResumeLifecycle>;
  settingsState: ReturnType<typeof createResumeSettingsState>;
  accessState: ReturnType<typeof createResumeAccessState>;
} & Pick<
  ResumePipelineActions,
  | "effectiveVerifyAutoLimit"
  | "effectiveWriteAutoLimit"
  | "scheduleQueueRecheck"
  | "wakeStageGates"
  | "acquireStagePermit"
  | "updateWriteSettings"
  | "waitForWriteProfile"
  | "canReuseListing"
  | "verifyListingForLease"
  | "settleWriterError"
  | "pump"
>;

export type WriteLeaseResult = { listingVerified: boolean; settled: boolean };

export function createResumeWriteControls({
  store,
  bookkeeping,
  stageState,
  lifecycle,
  settingsState,
  effectiveVerifyAutoLimit,
  effectiveWriteAutoLimit,
  scheduleQueueRecheck,
}: Pick<
  WriteExecutionDeps,
  | "store"
  | "bookkeeping"
  | "stageState"
  | "lifecycle"
  | "settingsState"
  | "effectiveVerifyAutoLimit"
  | "effectiveWriteAutoLimit"
  | "scheduleQueueRecheck"
>) {
  function isWriteStopped(signal: AbortSignal) {
    return lifecycle.stopped || signal.aborted;
  }

  function shouldAbandonAfterRead(
    jobId: number,
    signal: AbortSignal,
    run: ResumeWriteRun,
  ) {
    return (
      lifecycle.stopped ||
      signal.aborted ||
      (!run.immediate && !settingsState.writeOnShortlist) ||
      store.getJob(jobId)?.stage !== "shortlisted"
    );
  }

  function shouldAbandonAfterReentry(
    jobId: number,
    signal: AbortSignal,
    run: ResumeWriteRun,
  ) {
    return (
      lifecycle.stopped ||
      signal.aborted ||
      (!run.immediate && !settingsState.writeOnShortlist) ||
      store.getJob(jobId)?.stage !== "shortlisted"
    );
  }

  function deferAfterInputError(
    jobId: number,
    signal: AbortSignal,
    run: ResumeWriteRun,
  ) {
    // No lease exists yet. Automatic jobs re-enter via the ordinary
    // shortlist delay. A manual request needs its own wake-up.
    if (!lifecycle.stopped && !signal.aborted && run.immediate) {
      bookkeeping.deferredManual.set(jobId, Date.now() + SEARCH_RECHECK_MS);
      scheduleQueueRecheck();
    }
  }

  function exceedsVerifyAfterInputs(run: ResumeWriteRun) {
    return (
      run.releaseVerify !== null &&
      stageState.activeAutoVerifiers > effectiveVerifyAutoLimit()
    );
  }

  function exceedsWriteAfterInputs(run: ResumeWriteRun) {
    return (
      run.releaseWrite !== null &&
      stageState.activeAutoWriters > effectiveWriteAutoLimit()
    );
  }

  function writeLeftShortlist(jobId: number, signal: AbortSignal) {
    return (
      lifecycle.stopped ||
      signal.aborted ||
      store.getJob(jobId)?.stage !== "shortlisted"
    );
  }

  function cannotContinueWrite(
    jobId: number,
    signal: AbortSignal,
    run: ResumeWriteRun,
  ) {
    return (
      lifecycle.stopped ||
      signal.aborted ||
      (!run.immediate && settingsState.writeOnShortlist !== true) ||
      store.getJob(jobId)?.stage !== "shortlisted"
    );
  }

  return {
    isWriteStopped,
    shouldAbandonAfterRead,
    shouldAbandonAfterReentry,
    deferAfterInputError,
    exceedsVerifyAfterInputs,
    exceedsWriteAfterInputs,
    writeLeftShortlist,
    cannotContinueWrite,
  };
}
