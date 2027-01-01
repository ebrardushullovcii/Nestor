import {
  isWaitingSendOutcome,
  selectPreferredSendOutcome,
} from "../receipts/uncertain-send-settlement";
import type {
  ApplicationRow,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";
import type { createApplicationWorkers } from "../queue/application-workers";
import type { createSendState } from "../attempts/application-attempt-state";

export function trackApplicationPresses(state: {
  sendState: ReturnType<typeof createSendState>;
  activeRunState: ReturnType<typeof createApplicationWorkers>["activeRunState"];
  row: ApplicationRow;
  deps: ApplicationServiceDeps;
  onError: (error: unknown) => void;
}) {
  const { activeRunState, row, deps, onError } = state;

  const preparationSends = new Map<string, SubmissionOutcomeRecord>();
  const retainSend = (receipt: SubmissionOutcomeRecord) => {
    preparationSends.set(receipt.idempotencyKey, receipt);
    state.sendState.sentDuringPreparation = selectPreferredSendOutcome([
      ...preparationSends.values(),
    ]);
  };
  // Guarded sends whose press has not returned a receipt yet. One still
  // open when the run ends is stopped and recorded uncertain, so the row
  // follows the ledger instead of saying Failed with Apply again.
  const openPresses = new Map<string, AbortController>();
  const scheduledCheckSendIds = new Set<string>();
  const activeTracker = activeRunState.get(row.id);
  if (activeTracker && activeTracker.attempt === row.attempt) {
    activeTracker.hasOpenPress = () => openPresses.size > 0;
    activeTracker.hasUnconfirmedSend = () =>
      [...preparationSends.values()].some(
        (send) =>
          send.outcome === "outcome_uncertain" && !isWaitingSendOutcome(send),
      );
  }
  const settleOpenPresses = async () => {
    for (const [idempotencyKey, press] of openPresses) {
      press.abort();
      const recovered = await deps.authorityRepository
        .recoverArmedSubmissionAttempts({
          now: new Date().toISOString(),
          idempotencyKey,
        })
        .catch((error: unknown) => (onError(error), []));
      for (const receipt of recovered) retainSend(receipt);
    }
    openPresses.clear();
  };
  return {
    preparationSends,
    retainSend,
    openPresses,
    scheduledCheckSendIds,
    settleOpenPresses,
  };
}
