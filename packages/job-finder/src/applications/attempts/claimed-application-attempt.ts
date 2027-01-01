import { getRejectedModelRequest } from "@nestor/ai-providers";
import {
  applicationIdentity,
  applicationPostingKeys,
} from "../application-identity";
import { isWaitingSendOutcome } from "../receipts/uncertain-send-settlement";
import {
  AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
  type ApplicationRow,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import { expectedApplicationSiteTarget } from "../queue/site-queue-scheduling";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";
import { recordedSend } from "../send-records/application-send-recovery";
import { AggressiveApprovalInvalidatedError } from "../preparation/application-resume-approval";
import type {
  createApplicationWorkers,
  createLifecycleState,
} from "../queue/application-workers";

type CreateClaimedApplicationAttemptInput = {
  active: Map<number, AbortController>;
  jobs: JobStore;
  activeRunState: ReturnType<typeof createApplicationWorkers>["activeRunState"];
  applications: ApplicationStore;
  notifyActivityChange: () => void;
  deps: ApplicationServiceDeps;
  onError: (error: unknown) => void;
  closePage: (id: number, attempt: number) => Promise<void>;
  waiting: Map<number, number>;
  run: (row: ApplicationRow, signal: AbortSignal) => Promise<void>;
  settleFailedRun: (
    row: ApplicationRow,
    error: unknown,
    requestRejected: boolean,
    signal: AbortSignal,
  ) => Promise<void>;
  settleWithoutLedger: (row: ApplicationRow, error: unknown) => void;
  offline: () => boolean;
  pendingAccessReturns: Set<string>;
  continueAccess: (row: ApplicationRow) => void;
  lostNetwork: Set<number>;
  wake: () => void;
  lifecycleState: ReturnType<typeof createLifecycleState>;
};

export function createClaimedApplicationAttempt({
  active,
  jobs,
  activeRunState,
  applications,
  notifyActivityChange,
  deps,
  onError,
  closePage,
  waiting,
  run,
  settleFailedRun,
  settleWithoutLedger,
  offline,
  pendingAccessReturns,
  continueAccess,
  lostNetwork,
  wake,
  lifecycleState,
}: CreateClaimedApplicationAttemptInput) {
  /** Runs one claimed attempt, settling it if the run itself fails. */
  function runClaimed(
    row: ApplicationRow,
    controller: AbortController,
  ): Promise<void> {
    active.set(row.id, controller);
    trackClaimedApplication(row, { jobs, activeRunState, applications });
    notifyActivityChange();
    const settleAggressiveInvalidation = async () => {
      const sent = await recordedSend(deps.authorityRepository, row).catch(
        (ledgerError: unknown) => (onError(ledgerError), null),
      );
      if (sent) {
        const followed = applications.followSendLedger(
          row.id,
          row.attempt,
          sent,
        );
        const currentState = applications.getApplication(row.id)?.state;
        if (
          followed ||
          currentState === "submitted" ||
          currentState === "uncertain"
        ) {
          if (
            sent.outcome === "submitted" ||
            (sent.outcome === "outcome_uncertain" &&
              !isWaitingSendOutcome(sent))
          )
            await closePage(row.id, row.attempt).catch(onError);
          else waiting.delete(row.id);
          return;
        }
      }
      if (applications.getApplication(row.id)?.state === "submitting") {
        applications.submissionUnknown(row.id, row.attempt);
        waiting.delete(row.id);
        return;
      }
      applications.finishPreparation({
        id: row.id,
        attempt: row.attempt,
        state: "stopped",
        error: AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
      });
      await closePage(row.id, row.attempt).catch(onError);
    };
    return run(row, controller.signal)
      .then(async () => {
        if (
          !lifecycleState.stopped &&
          controller.signal.reason instanceof AggressiveApprovalInvalidatedError
        ) {
          await settleAggressiveInvalidation();
          return;
        }
        // A run that returned while its row still says it is working leaves
        // nothing behind to settle it: that is our failure to report.
        if (lifecycleState.stopped || controller.signal.aborted) return;
        const latest = applications.getApplication(row.id);
        if (
          latest?.attempt === row.attempt &&
          (latest.state === "running" || latest.state === "submitting")
        )
          throw new Error(
            "The application run ended without recording a result.",
          );
      })
      .catch(async (error) => {
        if (lifecycleState.stopped) return;
        if (
          error instanceof AggressiveApprovalInvalidatedError ||
          controller.signal.reason instanceof AggressiveApprovalInvalidatedError
        ) {
          await settleAggressiveInvalidation();
          return;
        }
        const requestRejected = getRejectedModelRequest(error) !== null;
        try {
          // A hold the row cannot take (it is already sending) falls
          // through to the ledger, like any other failed run.
          if (
            !requestRejected &&
            (await deps.isHoldingCurrent()) &&
            applications.continuePreparation(row.id, row.attempt)
          )
            return;
        } catch (holdError) {
          onError(holdError);
        }
        if (!controller.signal.aborted) onError(error);
        try {
          await settleFailedRun(row, error, requestRejected, controller.signal);
        } catch (settleError) {
          // Settling threw partway: the row still must not stay working with
          // nothing left to finish it.
          onError(settleError);
          settleWithoutLedger(row, error);
        }
      })
      .finally(() => {
        if (active.get(row.id) === controller) {
          // A recovered outage earlier in preparation is unrelated to a
          // subsequent online send. Only a loss at or after Send qualifies.
          if (
            !lifecycleState.stopped &&
            !controller.signal.aborted &&
            offline() &&
            applications.getApplication(row.id)?.state === "uncertain"
          ) {
            applications.scheduleReceiptCheck(row.id, row.attempt);
          }
          active.delete(row.id);
          const key = applicationIdentity(row.id, row.attempt).resultId;
          if (
            pendingAccessReturns.delete(key) &&
            !lifecycleState.stopped &&
            !controller.signal.aborted
          ) {
            const latest = applications.getApplication(row.id);
            if (latest?.attempt === row.attempt) continueAccess(latest);
          }
          activeRunState.delete(row.id);
          lostNetwork.delete(row.id);
        }
        wake();
        notifyActivityChange();
      });
  }
  return { runClaimed };
}

function trackClaimedApplication(
  row: ApplicationRow,
  {
    jobs,
    activeRunState,
    applications,
  }: Pick<
    CreateClaimedApplicationAttemptInput,
    "jobs" | "activeRunState" | "applications"
  >,
) {
  const job = jobs.getJob(row.jobId);
  activeRunState.set(row.id, {
    jobId: row.jobId,
    attempt: row.attempt,
    artifact: null,
    siteKey: expectedApplicationSiteTarget(row, job, applications).siteKey,
    postingKeys: job ? applicationPostingKeys(job) : [],
    hasOpenPress: () => false,
    hasUnconfirmedSend: () => false,
  });
}
