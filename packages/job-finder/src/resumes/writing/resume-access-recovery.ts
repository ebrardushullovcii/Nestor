import type { JobStore, ResumeStore } from "@nestor/db/job-store";
import type { AiAccessWatch } from "../../shared/ai-access-watch";
import type {
  createResumeBookkeeping,
  createResumeLifecycle,
  createResumeSettingsState,
  createResumeAccessState,
} from "./resume-writer-state";
import type { ResumePipelineActions } from "./resume-pipeline-actions";
import { resumeWriterWaitingForProfileStores as waitingForProfile } from "./resume-writer-profile-wait";
import { isAiAccessFailureRow } from "./resume-writer-errors";

export function createResumeAccessRecovery({
  store,
  resumes,
  access,
  bookkeeping,
  lifecycle,
  settingsState,
  accessState,
  syncWriteOnShortlist,
  launch,
  pump,
}: {
  store: JobStore;
  resumes: ResumeStore;
  access: AiAccessWatch;
  bookkeeping: ReturnType<typeof createResumeBookkeeping>;
  lifecycle: ReturnType<typeof createResumeLifecycle>;
  settingsState: ReturnType<typeof createResumeSettingsState>;
  accessState: ReturnType<typeof createResumeAccessState>;
} & Pick<ResumePipelineActions, "syncWriteOnShortlist" | "launch" | "pump">) {
  /**
   * Resumes the AI account refused go back in the queue once real provider
   * access is confirmed (`access.status() === "available"`). When automatic
   * shortlist writing is disabled, only explicit in-session requests are
   * recovered so other refused rows are never silently cleared to `queued`.
   */
  function retryRefusedWrites(): boolean {
    if (
      lifecycle.stopped ||
      waitingForProfile.has(store) ||
      settingsState.profileHasEvidence === false ||
      access.status() !== "available" ||
      settingsState.writeOnShortlist === null
    ) {
      return false;
    }
    let requeued = false;
    if (settingsState.writeOnShortlist === true) {
      for (const { jobId, error, failure } of resumes.listFailed()) {
        if (
          isAiAccessFailureRow({ error, failure }) &&
          resumes.requeueFailed(jobId)
        ) {
          requeued = true;
        }
      }
    } else {
      for (const jobId of bookkeeping.deferredManual.keys()) {
        if (bookkeeping.running.has(jobId)) continue;
        if (store.getJob(jobId)?.stage !== "shortlisted") continue;
        const current = resumes.get(jobId);
        if (
          current?.state === "failed" &&
          isAiAccessFailureRow(current) &&
          resumes.requeueFailed(jobId)
        ) {
          requeued = true;
        }
      }
    }
    if (requeued) pump();
    return requeued;
  }

  /**
   * Cold launch starts with `access.status() === "unknown"`. When automatic
   * shortlist writing is enabled and no unwritten job is queued or running to
   * exercise the provider, probe at most one oldest refused write once so
   * earlier refused work is not stranded after the user fixes their account or
   * model settings — without silently clearing or blanket-retrying the rest.
   */
  function probeOneRefusedWrite(): boolean {
    if (
      lifecycle.stopped ||
      lifecycle.retryTimer !== null ||
      waitingForProfile.has(store) ||
      settingsState.profileHasEvidence !== true ||
      settingsState.writeOnShortlist !== true ||
      access.status() !== "unknown" ||
      accessState.unknownAccessProbeDone ||
      bookkeeping.running.size > 0 ||
      bookkeeping.scheduled.size > 0 ||
      resumes.listUnwritten(1, bookkeeping.rejectedRequests).length > 0
    ) {
      return false;
    }
    const refused = resumes
      .listFailed()
      .find((row) => isAiAccessFailureRow(row));
    if (!refused) return false;
    accessState.unknownAccessProbeDone = true;
    if (!resumes.requeueFailed(refused.jobId)) return false;
    clearTimeout(bookkeeping.scheduled.get(refused.jobId));
    launch(refused.jobId, false);
    return bookkeeping.running.has(refused.jobId);
  }

  /** The check while the account refuses: one waiting write, started now. */
  function checkWithOneWrite(): boolean {
    if (
      lifecycle.stopped ||
      waitingForProfile.has(store) ||
      settingsState.profileHasEvidence === false ||
      bookkeeping.running.size > 0
    ) {
      return false;
    }
    if (settingsState.writeOnShortlist === null) {
      if (!settingsState.syncWriteOnShortlistInFlight) syncWriteOnShortlist();
      return false;
    }
    if (settingsState.writeOnShortlist === false)
      return checkWithOneManualWrite();
    const refused = resumes
      .listFailed()
      .find((row) => isAiAccessFailureRow(row));
    if (refused && !resumes.requeueFailed(refused.jobId)) return false;
    const jobId =
      refused?.jobId ??
      resumes.listUnwritten(1, bookkeeping.rejectedRequests)[0];
    if (jobId === undefined) return false;
    clearTimeout(bookkeeping.scheduled.get(jobId));
    launch(jobId, true);
    return bookkeeping.running.has(jobId);
  }

  function checkWithOneManualWrite() {
    for (const [id, retryAt] of bookkeeping.deferredManual) {
      if (retryAt > Date.now()) continue;
      if (store.getJob(id)?.stage !== "shortlisted") continue;
      const current = resumes.get(id);
      if (current?.state === "failed" && isAiAccessFailureRow(current)) {
        if (!resumes.requeueFailed(id)) continue;
        clearTimeout(bookkeeping.scheduled.get(id));
        launch(id, true);
        return bookkeeping.running.has(id);
      }
      if (!current || current.state === "queued") {
        clearTimeout(bookkeeping.scheduled.get(id));
        launch(id, true);
        return bookkeeping.running.has(id);
      }
    }
    return false;
  }

  return { retryRefusedWrites, probeOneRefusedWrite, checkWithOneWrite };
}
