import { UPLOAD_REPAIR_QUESTION_ID } from "@nestor/browser-agent";
import { applicationIdentity } from "../application-identity";
import { saveApplicationLetterEdit } from "./application-letter-edit";
import { listUnsettledApplicationSends } from "../receipts/uncertain-send-settlement";
import {
  AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
  type ApplicationApplyMode,
  type ApplicationResumeArtifact,
  type ApplicationRow,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import { traceEvent } from "@nestor/core/run-trace";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";

type CreateApplicationReviewCommandsInput = {
  applications: ApplicationStore;
  jobs: JobStore;
  matchesCurrentApprovedAggressive: (
    jobId: number,
    candidate: Pick<
      ApplicationResumeArtifact,
      "level" | "approvedAt" | "sha256" | "filePath" | "exportArtifactId"
    > | null,
  ) => boolean;
  closeAllPages: (id: number, maxAttempt: number) => Promise<void>;
  onError: (error: unknown) => void;
  personSends: Map<number, Set<AbortController>>;
  notifyActivityChange: () => void;
  runClaimed: (
    row: ApplicationRow,
    controller: AbortController,
  ) => Promise<void>;
  watchClosely: (
    id: number,
  ) => Map<number, { next: number; closeUntil: number }>;
  wake: () => void;
  reportSendByPerson: (id: number, sent: boolean) => Promise<boolean>;
  deps: ApplicationServiceDeps;
  isResumeApplyReady: (jobId: number) => boolean;
};

export function createApplicationReviewCommands({
  applications,
  jobs,
  matchesCurrentApprovedAggressive,
  closeAllPages,
  onError,
  personSends,
  notifyActivityChange,
  runClaimed,
  watchClosely,
  wake,
  reportSendByPerson,
  deps,
  isResumeApplyReady,
}: CreateApplicationReviewCommandsInput) {
  /**
   * The person pressed Send on a Ready form, or the sidebar sent one with
   * its call ID. The in-app model sends it: it reads the page as it is now
   * (the form they reviewed, or a reloaded or reopened one, which it
   * restores from the recorded answers first) and presses the form's own
   * send control through the send ledger. A second press, or the same
   * call ID again, starts nothing.
   */
  async function sendPrepared(id: number, callId?: string): Promise<boolean> {
    const row = applications.getApplication(id);
    const work = row ? applications.getWork(id) : null;
    if (!row || row.state === "running" || !work || !jobs.getJob(row.jobId))
      return false;
    const existingArtifact =
      work.resumeArtifact ?? applications.getResumeArtifact(id);
    if (!matchesCurrentApprovedAggressive(row.jobId, existingArtifact)) {
      if (applications.stop(row.id, AGGRESSIVE_APPROVAL_REQUIRED_ERROR)) {
        await closeAllPages(row.id, row.attempt).catch(onError);
      }
      return false;
    }
    const claimed = applications.claimPersonSend(
      id,
      row.attempt,
      callId ?? null,
    );
    // The press is the person's own action, recorded in the run trace
    // under both attempts: the form they reviewed and the run that sends it.
    traceEvent("operator_action", {
      source: callId ? "person (sidebar)" : "person",
      action: "send_application",
      applicationKeys: [
        applicationIdentity(id, row.attempt).resultId,
        ...(claimed ? [applicationIdentity(id, claimed.attempt).resultId] : []),
      ],
      detail: claimed
        ? `Send pressed on the ${row.state} application (attempt ${row.attempt}); attempt ${claimed.attempt} sends it`
        : `Send pressed on the ${row.state} application (attempt ${row.attempt}); it started no new send`,
      outcome: claimed ? "ok" : "no new send",
      ...(callId ? { callId } : {}),
    });
    if (!claimed) return false;
    const controller = new AbortController();
    const controllers = personSends.get(id) ?? new Set<AbortController>();
    controllers.add(controller);
    personSends.set(id, controllers);
    notifyActivityChange();
    try {
      await runClaimed(claimed, controller);
      return applications.getApplication(id)?.state === "submitted";
    } finally {
      controllers.delete(controller);
      if (!controllers.size) personSends.delete(id);
      notifyActivityChange();
    }
  }
  function checkAccess(taskId: number): Promise<boolean> {
    return Promise.resolve().then(() => {
      if (!applications.needsYou.details(taskId)) return false;
      let retrying = false;
      for (const app of applications.needsYou.applicationsToCheckForAccess(
        taskId,
      )) {
        watchClosely(app.id);
        // An account session may carry across pages. Each application
        // observes its own tab and falls back to its own posting if lost.
        if (applications.retryAccessForPerson(app.id, app.attempt))
          retrying = true;
      }
      if (retrying) wake();
      return applications.needsYou.details(taskId) === null;
    });
  }
  function retryPreparation(id: number, mode?: ApplicationApplyMode): boolean {
    const row = applications.getApplication(id);
    if (!row || !isResumeApplyReady(row.jobId)) return false;
    const queued = applications.retryPreparation(
      id,
      row.attempt,
      mode ? { mode } : undefined,
    );
    if (queued) wake();
    return queued;
  }
  function refillForReview(id: number, attempt: number): boolean {
    const row = applications.getApplication(id);
    const work = applications.getWork(id);
    // A failed restart can leave the last recorded review one or more
    // attempts behind. The open question must still belong to that review.
    if (
      !row ||
      row.attempt !== attempt ||
      !work?.reviewCard ||
      !(
        (row.state === "needs_you" && work.attempt === attempt) ||
        applications.hasFailedQuestionReview(id, attempt)
      ) ||
      applications.getSubmissionReceipt(id) ||
      applications.isPersonSend(id) ||
      applications.needsYou.accessForApplication(id).length ||
      applications.waitsOnFile(id, UPLOAD_REPAIR_QUESTION_ID) ||
      !isResumeApplyReady(row.jobId)
    )
      return false;
    const queued = applications.reprepareForReview(id, attempt);
    if (queued) wake();
    return queued;
  }
  async function resolveUncertainByPerson(
    id: number,
    sent: boolean,
  ): Promise<boolean> {
    const row = applications.getApplication(id);
    if (!row || row.state === "submitted" || row.submittedAt !== null)
      return false;
    if (row.state !== "uncertain") {
      const receipt = applications.getSubmissionReceipt(id);
      const unsettled =
        receipt?.outcome === "outcome_uncertain"
          ? [receipt]
          : await listUnsettledApplicationSends(deps.authorityRepository, {
              jobId: String(row.jobId),
              applicationRecordId: applicationIdentity(id, row.attempt)
                .applicationRecordId,
            });
      if (unsettled.length === 0) return false;
    }
    return reportSendByPerson(id, sent);
  }
  return {
    sendPrepared,
    checkAccess,
    saveLetterEdit: saveLetterEdit.bind(undefined, {
      applications,
      jobs,
      deps,
    }),
    retryPreparation,
    refillForReview,
    resolveUncertainByPerson,
  };
}

/** The person's correction to an unsent letter; the next fill or send uses it. */
function saveLetterEdit(
  {
    applications,
    jobs,
    deps,
  }: Pick<
    CreateApplicationReviewCommandsInput,
    "applications" | "jobs" | "deps"
  >,
  id: number,
  text: string,
) {
  const row = applications.getApplication(id);
  return saveApplicationLetterEdit({
    row,
    job: row ? jobs.getJob(row.jobId) : null,
    receipt: row ? applications.getSubmissionReceipt(id) : null,
    text,
    save: deps.documentManager.saveApprovedApplicationLetter?.bind(
      deps.documentManager,
    ),
  });
}
