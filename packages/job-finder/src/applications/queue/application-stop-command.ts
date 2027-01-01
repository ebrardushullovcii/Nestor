import type { ApplicationRow, ApplicationStopCause } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";
import { recordedSend } from "../send-records/application-send-recovery";

type CreateApplicationStopCommandInput = {
  applications: ApplicationStore;
  uncertainCheckControllers: Map<number, AbortController>;
  scheduleReceiptCheckWake: (nextCheckAt: number | null) => void;
  active: Map<number, AbortController>;
  deps: ApplicationServiceDeps;
  onError: (error: unknown) => void;
  closeAllPages: (id: number, maxAttempt: number) => Promise<void>;
  pendingAccessReturns: Set<string>;
  continueAccess: (row: ApplicationRow) => void;
  wake: () => void;
};

export function createApplicationStopCommand({
  applications,
  uncertainCheckControllers,
  scheduleReceiptCheckWake,
  active,
  deps,
  onError,
  closeAllPages,
  pendingAccessReturns,
  continueAccess,
  wake,
}: CreateApplicationStopCommandInput) {
  /**
   * Stops one application. The caller says who stopped it, and the row
   * keeps that as its reason; without a cause the row records none.
   */
  async function stopApplication(
    id: number,
    cause?: ApplicationStopCause,
  ): Promise<boolean> {
    const row = applications.getApplication(id);
    if (row?.receiptCheckPending) {
      uncertainCheckControllers.get(id)?.abort();
      const stoppedCheck = applications.finishReceiptCheck(
        id,
        row.attempt,
        "stopped",
      );
      scheduleReceiptCheckWake(applications.nextPendingReceiptCheckAt());
      return stoppedCheck;
    }
    if (
      !row ||
      !(cause ? applications.stopByCause(id, cause) : applications.stop(id))
    )
      return false;
    active.get(id)?.abort();
    const sent =
      row.attempt > 0
        ? await recordedSend(deps.authorityRepository, row).catch(
            (ledgerError: unknown) => (onError(ledgerError), null),
          )
        : null;
    if (
      sent &&
      (sent.outcome === "submitted" ||
        (row.state === "running" && sent.outcome === "outcome_uncertain"))
    ) {
      applications.followSendLedger(row.id, row.attempt, sent);
    }
    await closeAllPages(id, row.attempt);
    return true;
  }
  function continueBindings(
    owners: readonly string[],
    source?: "companion",
  ): void {
    for (const owner of owners) {
      const match = /^application_(\d+)_attempt_(\d+)$/u.exec(owner);
      if (!match) continue;
      const row = applications.getApplication(Number(match[1]));
      if (!row || row.attempt !== Number(match[2])) continue;
      if (source === "companion") {
        if (active.has(row.id)) pendingAccessReturns.add(owner);
        else continueAccess(row);
      } else if (row.state === "running") {
        applications.continuePreparation(row.id, row.attempt);
      }
    }
    wake();
  }
  return { stopApplication, continueBindings };
}
