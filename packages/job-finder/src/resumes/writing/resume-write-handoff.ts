import type { ResumeWriteLease } from "@nestor/db/job-store";
import type { ResumeWriteRun } from "./resume-pipeline-actions";
import type { WriteExecutionDeps } from "./resume-write-controls";
import { resumeWriterWaitingForProfileStores as waitingForProfile } from "./resume-writer-profile-wait";

export function createResumeWriteHandoff({
  store,
  resumes,
  bookkeeping,
  stageState,
  lifecycle,
  wakeStageGates,
  pump,
}: Pick<
  WriteExecutionDeps,
  | "store"
  | "resumes"
  | "bookkeeping"
  | "stageState"
  | "lifecycle"
  | "wakeStageGates"
  | "pump"
>) {
  function releaseListingStage({
    jobId,
    signal,
    lease,
    run,
  }: {
    jobId: number;
    signal: AbortSignal;
    lease: ResumeWriteLease;
    run: ResumeWriteRun;
  }) {
    const readyForStage2 =
      !lifecycle.stopped &&
      !signal.aborted &&
      store.getJob(jobId)?.stage === "shortlisted" &&
      lease.level !== "original" &&
      !run.releaseWrite;
    // Count the verified job in the handoff buffer BEFORE releasing Stage 1
    // so wakeStageGates() cannot admit extra verifiers past WRITER_BUFFER_SIZE.
    if (readyForStage2 && !run.immediate) {
      stageState.verifiedAwaitingWriter += 1;
      run.inWriterBuffer = true;
    }
    // Release Stage 1 browser-verification slot immediately so the next
    // shortlisted job can verify in the browser while this job writes.
    if (run.releaseVerify) {
      run.releaseVerify();
      run.releaseVerify = null;
    }
  }

  function releaseWriterBuffer(run: ResumeWriteRun) {
    if (run.inWriterBuffer) {
      stageState.verifiedAwaitingWriter -= 1;
      run.inWriterBuffer = false;
      wakeStageGates();
    }
  }

  function releaseWriteLease(
    jobId: number,
    lease: ResumeWriteLease,
    settled: boolean,
  ) {
    if (bookkeeping.runningLeases.get(jobId) === lease)
      bookkeeping.runningLeases.delete(jobId);
    if (lifecycle.stopped) {
      resumes.releaseWriteLease(jobId, lease);
    } else if (!settled) {
      resumes.requeue(jobId, lease);
    }
  }

  function finishWriteRun(
    jobId: number,
    controller: AbortController,
    run: ResumeWriteRun,
  ) {
    if (run.inWriterBuffer) {
      stageState.verifiedAwaitingWriter -= 1;
      run.inWriterBuffer = false;
    }
    if (run.releaseVerify) {
      run.releaseVerify();
      run.releaseVerify = null;
    }
    if (run.releaseWrite) {
      run.releaseWrite();
      run.releaseWrite = null;
    }
    if (bookkeeping.running.get(jobId) === controller)
      bookkeeping.running.delete(jobId);
    const rerunImmediate =
      !lifecycle.stopped && bookkeeping.pendingImmediate.delete(jobId);
    if (rerunImmediate) {
      pump(jobId);
    } else if (!lifecycle.retryTimer && !waitingForProfile.has(store)) {
      wakeStageGates();
      pump();
    }
  }

  return {
    releaseListingStage,
    releaseWriterBuffer,
    releaseWriteLease,
    finishWriteRun,
  };
}
export function needsListingVerification(
  lease: ResumeWriteLease,
  canReuseVerifiedListing: boolean,
) {
  return lease.level !== "original" && !canReuseVerifiedListing;
}

export function prepareListingPermit(
  run: ResumeWriteRun,
  usesBrowserVerification: boolean,
) {
  if (usesBrowserVerification && !run.releaseVerify) {
    if (run.releaseWrite) {
      run.releaseWrite();
      run.releaseWrite = null;
    }
    return true;
  }
  return false;
}

export function needsWritingPermit(
  lease: ResumeWriteLease,
  run: ResumeWriteRun,
) {
  return lease.level !== "original" && !run.releaseWrite;
}
