import { isAiProviderAccessMessage } from "@nestor/ai-providers";
import { applicationIdentity } from "../application-identity";
import type { ApplicationRow } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { traceEvent } from "@nestor/core/run-trace";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";
import { recordedSend } from "../send-records/application-send-recovery";
import type {
  createApplicationWorkers,
  createLifecycleState,
} from "../queue/application-workers";

type CreateApplicationNetworkRecoveryInput = {
  deps: ApplicationServiceDeps;
  activeRunState: ReturnType<typeof createApplicationWorkers>["activeRunState"];
  applications: ApplicationStore;
  uncertainCheckControllers: Map<number, AbortController>;
  onError: (error: unknown) => void;
  wake: () => void;
  lifecycleState: ReturnType<typeof createLifecycleState>;
};

export function createApplicationNetworkRecovery({
  deps,
  activeRunState,
  applications,
  uncertainCheckControllers,
  onError,
  wake,
  lifecycleState,
}: CreateApplicationNetworkRecoveryInput) {
  /** The platform reports no network at all; without the signal, never. */
  const offline = (): boolean => deps.connectivity?.isOnline() === false;
  /** Running attempts during which the platform reported no network. */
  const lostNetwork = new Set<number>();
  /** Reads the platform's network state; while it is down, every running attempt saw it. */
  const noteConnectivity = (): boolean => {
    const down = offline();
    if (down) {
      for (const [id, run] of activeRunState) {
        lostNetwork.add(id);
        // During the press the ledger can already be armed while the row
        // still says Running. A quit now must not lose the need to check it.
        if (run.hasOpenPress() || run.hasUnconfirmedSend())
          applications.scheduleReceiptCheck(id, run.attempt);
      }
      // A second loss during automatic verification interrupts the read.
      // Keep the same work queued even if the network returns before the
      // browser finishes unwinding the failed request.
      for (const [id, controller] of uncertainCheckControllers) {
        if (
          !controller.signal.aborted &&
          applications.getApplication(id)?.receiptCheckPending
        )
          controller.abort();
      }
    }
    return down;
  };
  /**
   * An attempt that ended Failed while the computer had no network goes back
   * in the queue, through the same path as Try again, and the queue claims it
   * once the platform reports the network back. Only an attempt the ledger
   * shows no confirmed or possible send for: a send that may have reached the
   * employer is never prepared again by our code (ADR 0079 mechanic 4). A
   * Stop, a pause that stops current work, or another attempt keeps it.
   */
  async function requeueAfterNetworkLoss(
    row: ApplicationRow,
    signal: AbortSignal,
  ): Promise<boolean> {
    noteConnectivity();
    if (lifecycleState.stopped || signal.aborted || !lostNetwork.has(row.id))
      return false;
    // An AI-account refusal keeps its own recovery (retryRefusedApplications).
    const failed = () => {
      const latest = applications.getApplication(row.id);
      return (
        latest?.attempt === row.attempt &&
        latest.state === "failed" &&
        !isAiProviderAccessMessage(latest.error)
      );
    };
    if (!failed()) return false;
    const sent = await recordedSend(deps.authorityRepository, row).then(
      (receipt) => receipt !== null,
      (ledgerError: unknown) => (onError(ledgerError), true),
    );
    if (sent || lifecycleState.stopped || signal.aborted || !failed())
      return false;
    if (
      !applications.retryPreparation(row.id, row.attempt, { automatic: true })
    )
      return false;
    traceEvent("apply_requeued_after_network_loss", {
      applicationKey: applicationIdentity(row.id, row.attempt).resultId,
    });
    wake();
    return true;
  }
  return { offline, lostNetwork, noteConnectivity, requeueAfterNetworkLoss };
}
