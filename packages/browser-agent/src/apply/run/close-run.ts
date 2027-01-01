import { traceEvent, traceSafe } from "@nestor/core/run-trace";
import { ModelTurnTimeoutError, runModelTurn } from "@nestor/agent-runtime";
import { describeBrowserError } from "@nestor/contracts";
import type { ApplyRun } from "./apply-run";
import { currentScreenResets } from "../attachments/run-attachments";
import { saveLateSendRequestsSafely } from "../sends/late-requests";
import { sendOutcomeBuckets } from "../sends/send-facts";
import { APPLY_MODEL_IDLE_TIMEOUT_MS } from "./run-config";

/** A stopped run still leaves its outcome in the trace. */
export function traceInterruptedRun(run: ApplyRun) {
  const outcomeBuckets = sendOutcomeBuckets(run);
  traceEvent("apply_outcome", {
    outcome: "interrupted",
    pauseCount: run.pauses.length,
    confirmedCount: outcomeBuckets.confirmedIds.length,
    failedCount: outcomeBuckets.failedIds.length,
    uncertainCount: outcomeBuckets.uncertainIds.length,
    waitingCount: outcomeBuckets.waitingIds.length,
    uploadResetCount: currentScreenResets(run).length,
    pauses: run.pauses,
    notes: run.notes,
  });
}

/** Save late answers from the site and close helper tabs. A wedged browser must not keep the result from Job Finder:
 * cleanup that goes silent is given up like any silent step, and traced. */
export async function closeRunPages(run: ApplyRun) {
  // A wedged browser must not keep the result from Job Finder: cleanup
  // that goes silent is given up like any silent step, and traced.
  await runModelTurn(
    async () => {
      for (const [sendCallId, watch] of run.sendWatches)
        await saveLateSendRequestsSafely(run, sendCallId, watch);
      try {
        await run.input.hands.closeAuxiliaryTabs?.(run.retainedPopupId);
      } catch (error) {
        traceEvent("apply_cleanup_close_aux_failed", {
          error: traceSafe(
            describeBrowserError(error, "Closing auxiliary tabs failed."),
          ),
        });
      }
    },
    { idleTimeoutMs: APPLY_MODEL_IDLE_TIMEOUT_MS },
  ).catch((error: unknown) => {
    if (!(error instanceof ModelTurnTimeoutError)) throw error;
    traceEvent("apply_cleanup_idle", {
      idleMs: APPLY_MODEL_IDLE_TIMEOUT_MS,
    });
  });
}
