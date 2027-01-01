import {
  AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
  type ApplicationResumeArtifact,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { createResumeStore } from "@nestor/db/job-store";
import { approvedJobResumeIdentity } from "../../applying/documents/resume-file-identity";
import type { createApplicationWorkers } from "../queue/application-workers";

export class AggressiveApprovalInvalidatedError extends Error {
  constructor() {
    super(AGGRESSIVE_APPROVAL_REQUIRED_ERROR);
    this.name = "AggressiveApprovalInvalidatedError";
  }
}

type CreateApplicationResumeApprovalInput = {
  resumes: ReturnType<typeof createResumeStore>;
  active: Map<number, AbortController>;
  activeRunState: ReturnType<typeof createApplicationWorkers>["activeRunState"];
  applications: ApplicationStore;
  personSends: Map<number, Set<AbortController>>;
  onError: (error: unknown) => void;
  closeAllPages: (id: number, maxAttempt: number) => Promise<void>;
};

export function createApplicationResumeApproval({
  resumes,
  active,
  activeRunState,
  applications,
  personSends,
  onError,
  closeAllPages,
}: CreateApplicationResumeApprovalInput) {
  const matchesCurrentApprovedAggressive = (
    jobId: number,
    candidate: Pick<
      ApplicationResumeArtifact,
      "level" | "approvedAt" | "sha256" | "filePath" | "exportArtifactId"
    > | null,
  ): boolean => {
    const currentResume = resumes.get(jobId);
    const isAggressive =
      candidate?.level === "aggressive" ||
      currentResume?.level === "aggressive";
    if (!isAggressive) return true;
    if (
      !candidate ||
      currentResume?.level !== "aggressive" ||
      currentResume.state !== "ready" ||
      !currentResume.approvedAt ||
      candidate.approvedAt !== currentResume.approvedAt
    ) {
      return false;
    }
    if (currentResume.draft || currentResume.pdfPath) {
      if (!currentResume.pdfPath || !currentResume.pdfSha256) return false;
      if (
        candidate.exportArtifactId !== approvedJobResumeIdentity(currentResume)
      ) {
        return false;
      }
      if (
        candidate.filePath === currentResume.pdfPath &&
        candidate.sha256 &&
        candidate.sha256.toLowerCase() !== currentResume.pdfSha256.toLowerCase()
      ) {
        return false;
      }
    }
    return true;
  };
  const isResumeApplyReady = (jobId: number): boolean =>
    resumes.applyReadyIds([jobId]).has(jobId);

  const reconcileInvalidatedAggressiveApplications = (
    changedJobIds: readonly number[] | null,
  ): void => {
    const matchesChanged = (jobId: number) =>
      changedJobIds === null || changedJobIds.includes(jobId);

    for (const [id, controller] of active) {
      const state = activeRunState.get(id);
      if (!state || !matchesChanged(state.jobId)) continue;
      if (state.artifact === null) continue;
      if (matchesCurrentApprovedAggressive(state.jobId, state.artifact))
        continue;
      if (state.hasOpenPress()) continue;
      const latest = applications.getApplication(id);
      if (latest?.attempt === state.attempt && latest.state === "running") {
        controller.abort(new AggressiveApprovalInvalidatedError());
      }
    }

    // Unanswered questions survive edits, upgrades and restarts. Answering
    // can put the same form back in the queue. Its next attempt will pick up
    // the newly approved file, and claimNext waits for that approval.
    for (const id of applications.unstartedAwaitingApproval(changedJobIds)) {
      if (active.has(id) || personSends.has(id)) continue;
      applications.stop(id, AGGRESSIVE_APPROVAL_REQUIRED_ERROR);
    }
    for (const app of applications.preparedForResumeReview(changedJobIds)) {
      if (active.has(app.id) || personSends.has(app.id)) continue;
      let reason = AGGRESSIVE_APPROVAL_REQUIRED_ERROR;
      try {
        const attachment = applications.getResumeArtifact(app.id, app.attempt);
        if (
          attachment &&
          matchesCurrentApprovedAggressive(app.jobId, attachment)
        )
          continue;
      } catch {
        // Keep other applications recoverable without logging the contents
        // of a damaged file record.
        reason =
          "Could not read the resume attached to this form. Review the file in Shortlisted and try again.";
        onError(
          new Error(`Application ${app.id}, attempt ${app.attempt}: ${reason}`),
        );
      }
      if (applications.stop(app.id, reason))
        void closeAllPages(app.id, app.attempt).catch(onError);
    }
  };
  return {
    matchesCurrentApprovedAggressive,
    isResumeApplyReady,
    reconcileInvalidatedAggressiveApplications,
  };
}
