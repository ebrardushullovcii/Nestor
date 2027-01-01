import type { JobStore, ResumeStore } from "@nestor/db/job-store";
import type { AiAccessWatch } from "../../shared/ai-access-watch";
import type {
  createResumeBookkeeping,
  createResumeStageState,
  createResumeLifecycle,
  createResumeSettingsState,
  createResumeAccessState,
} from "./resume-writer-state";
import { GateDeferredError, BUSY_RETRY_MS } from "./resume-writer-state";
import type {
  ResumePipelineActions,
  ResumeWriteFailure,
} from "./resume-pipeline-actions";
import {
  resolveResumeAiAccessError,
  describeWriterFailure,
} from "./resume-writer-errors";
import {
  getRejectedModelRequest,
  isAiProviderRateLimited,
  isAiServiceBusy,
} from "@nestor/ai-providers";
import { NESTOR_REQUEST_REJECTED_MESSAGE } from "@nestor/contracts";
import {
  PostingClosedError,
  PostingIneligibleError,
  PostingMismatchError,
  PostingAccessBlockedError,
  PostingUnreadableError,
  isRecoverablePostingReadError,
} from "../read-resume-listing";

export function createResumeWriteFailure({
  store,
  resumes,
  access,
  bookkeeping,
  stageState,
  lifecycle,
  settingsState,
  accessState,
  wakeStageGates,
  pump,
}: {
  store: JobStore;
  resumes: ResumeStore;
  access: AiAccessWatch;
  bookkeeping: ReturnType<typeof createResumeBookkeeping>;
  stageState: ReturnType<typeof createResumeStageState>;
  lifecycle: ReturnType<typeof createResumeLifecycle>;
  settingsState: ReturnType<typeof createResumeSettingsState>;
  accessState: ReturnType<typeof createResumeAccessState>;
} & Pick<ResumePipelineActions, "wakeStageGates" | "pump">) {
  function settleWriterError(error: unknown, write: ResumeWriteFailure) {
    const { jobId, signal, run } = write;
    const aiAccess = resolveResumeAiAccessError(error);
    if (aiAccess && access.status() === "unknown") {
      accessState.unknownAccessProbeDone = true;
    }
    if (run.immediate && !signal.aborted && aiAccess) {
      bookkeeping.deferredManual.set(jobId, 0);
    }

    if (requeueInterruptedWrite(error, write, aiAccess)) return true;
    recordWriteFailure(error, write, aiAccess);
    return true;
  }

  function requeueInterruptedWrite(
    error: unknown,
    { jobId, signal, lease, run, recoveryAtStart }: ResumeWriteFailure,
    aiAccess: ReturnType<typeof resolveResumeAiAccessError>,
  ) {
    // Recovery can reach the account listeners before a refused
    // request unwinds. The failed-row sweep then missed this lease.
    if (
      signal.aborted ||
      error instanceof GateDeferredError ||
      (recoveryAtStart !== accessState.accessRecovery &&
        access.status() === "available" &&
        (run.immediate || settingsState.writeOnShortlist === true) &&
        Boolean(aiAccess))
    ) {
      resumes.requeue(jobId, lease);
      return true;
    } else if (getRejectedModelRequest(error)) {
      bookkeeping.rejectedRequests.add(jobId);
      resumes.parkWriting(jobId, NESTOR_REQUEST_REJECTED_MESSAGE, lease);
      return true;
    } else if (
      !aiAccess &&
      (isAiProviderRateLimited(error) || isAiServiceBusy(error))
    ) {
      if (run.immediate) bookkeeping.deferredManual.set(jobId, 0);
      if (run.activeStage === "verify") stageState.verifiers.recordOverload();
      else stageState.writers.recordOverload();
      if (lifecycle.searchRecheckTimer) {
        clearTimeout(lifecycle.searchRecheckTimer);
        lifecycle.searchRecheckTimer = null;
      }
      lifecycle.retryTimer ??= setTimeout(() => {
        lifecycle.retryTimer = null;
        wakeStageGates();
        pump();
      }, BUSY_RETRY_MS);
      resumes.requeue(jobId, lease);
      return true;
    }
    return false;
  }

  function recordWriteFailure(
    error: unknown,
    { jobId, lease, run, listingVerified }: ResumeWriteFailure,
    aiAccess: ReturnType<typeof resolveResumeAiAccessError>,
  ) {
    if (error instanceof PostingClosedError) {
      resumes.failWriting(jobId, error.message, lease, {
        postingResult: error.postingResult,
      });
      retireClosedResumeJob(store, jobId);
    } else if (
      error instanceof PostingIneligibleError ||
      error instanceof PostingMismatchError
    ) {
      resumes.failWriting(jobId, error.message, lease, {
        postingResult: error.postingResult,
      });
    } else if (aiAccess) {
      resumes.failWriting(jobId, aiAccess.message, lease, {
        failure: {
          stage: run.activeStage,
          kind: "ai_access",
          ...(aiAccess.reason ? { accessReason: aiAccess.reason } : {}),
          ...(listingVerified ? { verifiedListing: true } : {}),
        },
      });
    } else if (error instanceof PostingAccessBlockedError) {
      resumes.failWriting(jobId, error.message, lease, {
        recoverableRead: true,
        failure: {
          stage: "verify",
          kind: error.accessBlockerReason,
        },
      });
    } else if (error instanceof PostingUnreadableError) {
      resumes.failWriting(jobId, error.message, lease, {
        recoverableRead: true,
        failure: {
          stage: "verify",
          kind: "unreadable",
        },
      });
    } else if (isRecoverablePostingReadError(error)) {
      resumes.failWriting(jobId, error.message, lease, {
        recoverableRead: true,
        failure: {
          stage: "verify",
          kind: "discovery",
        },
      });
    } else {
      resumes.failWriting(jobId, describeWriterFailure(error), lease, {
        failure: {
          stage: run.activeStage,
          kind: run.activeStage === "write" ? "generation" : "discovery",
          ...(listingVerified ? { verifiedListing: true } : {}),
        },
      });
    }
  }

  return { settleWriterError };
}

function retireClosedResumeJob(store: JobStore, jobId: number) {
  store.transaction(() => {
    const retired = store
      .sql(
        `UPDATE jobs
                 SET closed_from_stage = 'shortlisted',
                     stage = 'hidden',
                     hide_owner = 'closed_listing',
                     stage_at = ?,
                     stage_note = 'Closed: this vacancy is no longer accepting applications.'
                 WHERE id = ? AND stage = 'shortlisted'`,
      )
      .run(Date.now(), jobId);
    if (Number(retired.changes) > 0) {
      store.notify({
        cause: "stage",
        stages: ["shortlisted", "hidden"],
        ids: [jobId],
        searchId: null,
      });
    }
  });
}
