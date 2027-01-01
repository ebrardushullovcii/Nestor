import {
  createResumeWriteHandoff,
  needsListingVerification,
  prepareListingPermit,
  needsWritingPermit,
} from "./resume-write-handoff";
import type {
  ResumeWriteFailure,
  ResumePipelineActions,
} from "./resume-pipeline-actions";
import {
  type WriteExecutionDeps,
  createResumeWriteControls,
  type WriteLeaseResult,
} from "./resume-write-controls";
import {
  type ResumeWriterInputs,
  resolveProfileResumeLevel,
  writeResume,
} from "../write-resume";
import { requireJob, pendingNoteForLevel } from "./resume-write-job";
import type { ResumeStore, ResumeWriteLease } from "@nestor/db/job-store";
import type { ResumeWriteRun } from "./resume-pipeline-actions";
import type { ResumeServiceDeps } from "../resume-service-deps";
import { GateDeferredError } from "./resume-writer-state";

export function createResumeWriteRun(context: WriteExecutionDeps) {
  const controls = createResumeWriteControls(context);
  const handoff = createResumeWriteHandoff(context);
  const execution = { ...context, ...controls, ...handoff };
  return {
    write: (jobId: number, controller: AbortController, immediate: boolean) =>
      runResumeWrite(jobId, controller, immediate, execution),
  };
}

async function runResumeWrite(
  jobId: number,
  controller: AbortController,
  immediate: boolean,
  context: WriteExecutionDeps &
    ReturnType<typeof createResumeWriteControls> &
    ReturnType<typeof createResumeWriteHandoff>,
) {
  const {
    deps,
    store,
    resumes,
    lifecycle,
    settingsState,
    bookkeeping,
    accessState,
    acquireStagePermit,
    updateWriteSettings,
    waitForWriteProfile,
    canReuseListing,
    verifyListingForLease,
    isWriteStopped,
    shouldAbandonAfterRead,
    shouldAbandonAfterReentry,
    deferAfterInputError,
    exceedsVerifyAfterInputs,
    exceedsWriteAfterInputs,
    releaseListingStage,
    writeLeftShortlist,
    releaseWriterBuffer,
    cannotContinueWrite,
    releaseWriteLease,
    finishWriteRun,
  } = context;
  const { signal } = controller;
  const usesBrowserVerification = Boolean(deps.browserRuntime);
  const { startAtWriteStage, run, takePermit } = beginWriteRun(
    resumes,
    acquireStagePermit,
    { jobId, signal, immediate, usesBrowserVerification },
  );
  try {
    if (isWriteStopped(signal)) return;
    if (!startAtWriteStage) {
      run.releaseVerify = await takePermit("verify");
    } else {
      run.releaseWrite = await takePermit("write");
    }
    if (isWriteStopped(signal)) return;

    const readAtRevision = settingsState.profileRevision;
    let inputs: ResumeWriterInputs;
    try {
      inputs = await deps.readInputs();
    } catch {
      deferAfterInputError(jobId, signal, run);
      return;
    }
    if (isWriteStopped(signal)) return;
    updateWriteSettings(inputs);
    if (shouldAbandonAfterRead(jobId, signal, run)) return;

    // Re-check after readInputs: if Search or Apply started mid-read and
    // lowered the active-stage limit, release and re-enter the stage gate
    // before starting paid work so active limits stay strictly respected.
    if (!run.immediate) {
      if (exceedsVerifyAfterInputs(run)) {
        run.releaseVerify!();
        run.releaseVerify = null;
        run.releaseVerify = await takePermit("verify");
      } else if (exceedsWriteAfterInputs(run)) {
        run.releaseWrite!();
        run.releaseWrite = null;
        run.releaseWrite = await takePermit("write");
      }
      if (shouldAbandonAfterReentry(jobId, signal, run)) return;
    }

    if (waitForWriteProfile({ jobId, inputs, readAtRevision, run })) return;
    const { currentDraft, rewriteNote, lease } = openWriteLease(
      resumes,
      bookkeeping,
      jobId,
      inputs,
    );
    if (!lease) return;
    bookkeeping.runningLeases.set(jobId, lease);
    const recoveryAtStart = accessState.accessRecovery;
    const result = {
      listingVerified: Boolean(lease.listingVerified),
      settled: false,
    };
    try {
      let job = requireJob(store, jobId);
      const canReuseVerifiedListing = canReuseListing(
        job,
        result.listingVerified,
      );
      if (needsListingVerification(lease, canReuseVerifiedListing)) {
        run.activeStage = "verify";
        if (prepareListingPermit(run, usesBrowserVerification)) {
          run.releaseVerify = await takePermit("verify");
        }
        job = await verifyListingForLease(jobId, signal, lease);
        recordListingVerification(context, {
          jobId,
          lease,
          result,
          usesBrowserVerification,
        });
      }
      releaseListingStage({ jobId, signal, lease, run });
      if (writeLeftShortlist(jobId, signal)) return;

      run.activeStage = "write";
      if (needsWritingPermit(lease, run)) {
        try {
          run.releaseWrite = await takePermit("write");
        } finally {
          releaseWriterBuffer(run);
        }
        if (cannotContinueWrite(jobId, signal, run)) return;
      }

      const draft = await generateResume(deps, {
        inputs,
        job,
        lease,
        signal,
        run,
        rewriteNote,
        currentDraft,
      });
      settleSuccessfulWrite(context, { jobId, signal, draft, lease, result });
    } catch (error) {
      settleFailedWrite(context, error, {
        jobId,
        signal,
        lease,
        run,
        recoveryAtStart,
        result,
      });
    } finally {
      releaseWriteLease(jobId, lease, result.settled);
    }
  } catch (error) {
    // Aborted or deferred while waiting at a stage gate before starting a lease.
    rethrowUnexpectedWriteError(lifecycle, error, signal);
  } finally {
    finishWriteRun(jobId, controller, run);
  }
}

function beginWriteRun(
  resumes: ResumeStore,
  acquireStagePermit: ResumePipelineActions["acquireStagePermit"],
  {
    jobId,
    signal,
    immediate,
    usesBrowserVerification,
  }: {
    jobId: number;
    immediate: boolean;
    signal: AbortSignal;
    usesBrowserVerification: boolean;
  },
) {
  const startAtWriteStage =
    !usesBrowserVerification || resumes.isListingVerified(jobId);
  const run: ResumeWriteRun = {
    immediate,
    releaseVerify: null,
    releaseWrite: null,
    inWriterBuffer: false,
    activeStage: startAtWriteStage ? "write" : "verify",
  };

  const markImmediate = () => {
    run.immediate = true;
  };
  const takePermit = (stage: "verify" | "write") =>
    acquireStagePermit({
      jobId,
      stage,
      signal,
      immediate: run.immediate,
      onPromoted: markImmediate,
    });
  return { startAtWriteStage, run, takePermit };
}

function openWriteLease(
  resumes: ResumeStore,
  bookkeeping: WriteExecutionDeps["bookkeeping"],
  jobId: number,
  inputs: ResumeWriterInputs,
) {
  const current = resumes.get(jobId);
  const currentDraft = current?.draft;
  const rewriteNote =
    bookkeeping.pendingRewriteNotes.get(jobId) ?? pendingNoteForLevel(current);
  const lease = resumes.startWritingLease(
    jobId,
    resolveProfileResumeLevel(inputs),
  );

  return { currentDraft, rewriteNote, lease };
}

function recordListingVerification(
  { resumes, stageState }: Pick<WriteExecutionDeps, "resumes" | "stageState">,
  {
    jobId,
    lease,
    result,
    usesBrowserVerification,
  }: {
    jobId: number;
    lease: ResumeWriteLease;
    result: WriteLeaseResult;
    usesBrowserVerification: boolean;
  },
) {
  resumes.markListingVerified(jobId, lease);
  result.listingVerified = true;
  if (usesBrowserVerification) stageState.verifiers.recordSuccess();
}

function generateResume(
  deps: ResumeServiceDeps,
  {
    inputs,
    job,
    lease,
    signal,
    run,
    rewriteNote,
    currentDraft,
  }: {
    inputs: ResumeWriterInputs;
    job: ReturnType<typeof requireJob>;
    lease: ResumeWriteLease;
    signal: AbortSignal;
    run: ResumeWriteRun;
    rewriteNote: ReturnType<typeof openWriteLease>["rewriteNote"];
    currentDraft: ReturnType<typeof openWriteLease>["currentDraft"];
  },
) {
  return writeResume(deps, {
    ...inputs,
    job,
    level: lease.level,
    signal,
    ...(run.immediate ? { bypassPrefixWarm: true } : {}),
    ...(rewriteNote ? { rewriteNote, currentDraft } : {}),
  });
}

function settleSuccessfulWrite(
  {
    lifecycle,
    store,
    resumes,
    bookkeeping,
    stageState,
  }: Pick<
    WriteExecutionDeps,
    "lifecycle" | "store" | "resumes" | "bookkeeping" | "stageState"
  >,
  {
    jobId,
    signal,
    draft,
    lease,
    result,
  }: {
    jobId: number;
    signal: AbortSignal;
    draft: Awaited<ReturnType<typeof writeResume>>;
    lease: ResumeWriteLease;
    result: WriteLeaseResult;
  },
) {
  if (
    lifecycle.stopped ||
    signal.aborted ||
    store.getJob(jobId)?.stage !== "shortlisted"
  )
    return;
  if (resumes.finishWriting(jobId, draft, lease)) {
    result.settled = true;
    bookkeeping.pendingRewriteNotes.delete(jobId);
    stageState.writers.recordSuccess();
  }
}

function settleFailedWrite(
  {
    lifecycle,
    settleWriterError,
  }: Pick<WriteExecutionDeps, "lifecycle" | "settleWriterError">,
  error: unknown,
  {
    result,
    ...failure
  }: Omit<ResumeWriteFailure, "listingVerified"> & { result: WriteLeaseResult },
) {
  // A write the app's shutdown stopped is picked up at the next start.
  if (lifecycle.stopped) return;
  result.settled = settleWriterError(error, {
    ...failure,
    listingVerified: result.listingVerified,
  });
}

function rethrowUnexpectedWriteError(
  lifecycle: WriteExecutionDeps["lifecycle"],
  error: unknown,
  signal: AbortSignal,
) {
  if (
    !lifecycle.stopped &&
    !signal.aborted &&
    !(error instanceof GateDeferredError)
  )
    throw error;
}
