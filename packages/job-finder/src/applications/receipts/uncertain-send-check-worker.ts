import type { AiAccessWatch } from "../../shared/ai-access-watch";
import type { CheckUncertainSendResult } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { createActivityStore, type JobStore } from "@nestor/db/job-store";
import { expectedApplicationSiteTarget } from "../queue/site-queue-scheduling";
import type { createLifecycleState } from "../queue/application-workers";

type CreateUncertainSendCheckWorkerInput = {
  checkingUncertain: Map<number, Promise<CheckUncertainSendResult>>;
  applications: ApplicationStore;
  uncertainCheckControllers: Map<number, AbortController>;
  checkingUncertainSiteKeys: Map<number, string | null>;
  jobs: JobStore;
  runCheckUncertainSend: (
    id: number,
    signal: AbortSignal,
    options: {
      automatic: boolean;
      onScheduleReceiptCheck: (checkAt?: number | null) => void;
    },
  ) => Promise<CheckUncertainSendResult>;
  offline: () => boolean;
  access: () => AiAccessWatch;
  notifyActivityChange: () => void;
  wake: () => void;
  lifecycleState: ReturnType<typeof createLifecycleState>;
};

export function createUncertainSendCheckWorker({
  checkingUncertain,
  applications,
  uncertainCheckControllers,
  checkingUncertainSiteKeys,
  jobs,
  runCheckUncertainSend,
  offline,
  access,
  notifyActivityChange,
  wake,
  lifecycleState,
}: CreateUncertainSendCheckWorkerInput) {
  /** Manual checks and the scheduled/reconnect worker share one investigation per row. */
  function checkUncertainSend(id: number): Promise<CheckUncertainSendResult> {
    return startUncertainSendCheck(id, { automatic: false });
  }

  function startUncertainSendCheck(
    id: number,
    options: { automatic: boolean },
  ): Promise<CheckUncertainSendResult> {
    const existing = checkingUncertain.get(id);
    if (existing) return existing;
    const row = applications.getApplication(id);
    const controller = new AbortController();
    uncertainCheckControllers.set(id, controller);
    if (row) {
      checkingUncertainSiteKeys.set(
        id,
        expectedApplicationSiteTarget(row, jobs.getJob(row.jobId), applications)
          .siteKey,
      );
    }
    let checked = false;
    let rescheduledCheckAt: number | null = null;
    const persistFollowUp = () => {
      if (
        !row ||
        rescheduledCheckAt === null ||
        controller.signal.aborted ||
        lifecycleState.stopped
      )
        return false;
      const current = applications.getApplication(id);
      if (current?.attempt !== row.attempt || current.state !== "uncertain")
        return false;
      // A check that came due while the model was finishing is still owed.
      // The worker will pick it up once this investigation releases the row.
      if (
        current.receiptCheckAt !== new Date(rescheduledCheckAt).toISOString()
      ) {
        applications.scheduleReceiptCheck(id, row.attempt, {
          checkAt: rescheduledCheckAt,
          reschedule: true,
        });
      }
      return true;
    };
    const operation = runCheckUncertainSend(id, controller.signal, {
      automatic: options.automatic,
      onScheduleReceiptCheck: (checkAt = rescheduledCheckAt) => {
        if (!row || controller.signal.aborted || lifecycleState.stopped) return;
        if (checkAt === null && rescheduledCheckAt !== null)
          applications.finishReceiptCheck(id, row.attempt);
        rescheduledCheckAt = checkAt;
        // Persist before acknowledging the tool. A later receipt revision
        // can clear the pending row, so restore it on each uncertain report.
        persistFollowUp();
      },
    })
      .then((result) => {
        checked = result.checked;
        return result;
      })
      .catch((error: unknown): CheckUncertainSendResult => {
        if (!options.automatic || !controller.signal.aborted) throw error;
        // Shutdown, Stop and a second outage all cancel the read on purpose.
        return {
          checked: false,
          state: row?.state ?? null,
          outcome: null,
          summary: null,
        };
      })
      .finally(() => {
        try {
          if (
            !persistFollowUp() &&
            (row?.receiptCheckPending || row?.receiptCheckInterruption) &&
            !controller.signal.aborted &&
            !lifecycleState.stopped
          ) {
            if (checked) applications.finishReceiptCheck(id, row.attempt);
            else if (
              row.receiptCheckPending &&
              !offline() &&
              access().status() !== "blocked"
            )
              applications.finishReceiptCheck(id, row.attempt, "failed");
          }
        } finally {
          uncertainCheckControllers.delete(id);
          checkingUncertainSiteKeys.delete(id);
          checkingUncertain.delete(id);
          notifyActivityChange();
          wake();
        }
      });
    checkingUncertain.set(id, operation);
    if (options.automatic || row?.receiptCheckPending)
      createActivityStore(jobs).trackReceiptCheck(id, operation);
    notifyActivityChange();
    return operation;
  }
  return { checkUncertainSend, startUncertainSendCheck };
}
