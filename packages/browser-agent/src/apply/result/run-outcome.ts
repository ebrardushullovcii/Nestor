import {
  traceEvent,
  traceApplyLifecycle,
  traceSafe,
} from "@nestor/core/run-trace";
import type { AgentLoopResult } from "@nestor/agent-runtime";
import { describeBrowserError } from "@nestor/contracts";
import type { ApplyAgentResult } from "../types";
import type { ApplyRun } from "../run/apply-run";
import { auxiliaryTab } from "../tabs/helper-tabs";
import { readPage } from "../page/read-page";

/** The mailed code is now the person's step. */
export function traceVerificationHandoff(
  run: ApplyRun,
  waitingEntry: [string, "submitted" | "failed" | "uncertain" | "waiting"],
) {
  const [sendCallId] = waitingEntry;
  const press = run.pressedSends.get(sendCallId);
  traceApplyLifecycle({
    event: "verification_wait",
    url: press?.verificationForm?.url ?? press?.url ?? null,
    sendCallId,
    outcome: "handed_off",
  });
}

/** How the run ended. */
export function decideRunOutcome(run: ApplyRun, loop: AgentLoopResult) {
  // A step the model handed to the person outranks a send the site did not
  // confirm: the ledger keeps that send, and the run waits on the person.
  const outcome: ApplyAgentResult["outcome"] =
    loop.ending === "aborted"
      ? "interrupted"
      : ((run.sendOutcome === "waiting" ||
        (run.pauses.length > 0 && run.sendOutcome !== "submitted")
          ? null
          : run.sendOutcome) ??
        (run.alreadyApplied || run.duplicateOfApplication
          ? "skipped"
          : run.applicationClosed
            ? "closed"
            : run.readyToSend && !run.eligibilityConflictConfirmation
              ? "ready_to_send"
              : run.pauses.length || run.eligibilityConflictConfirmation
                ? "paused"
                : run.declined
                  ? "declined"
                  : loop.finish?.stuck || loop.ending !== "finished"
                    ? "stuck"
                    : run.input.authority.mode === "confirm_before_submit"
                      ? "awaiting_your_review"
                      : "prepared"));
  return outcome;
}

/** Whether the person's own browser carries on, and from where. */
export function decideCompanionContinuation(
  run: ApplyRun,
  outcomeBuckets: {
    confirmedIds: string[];
    failedIds: string[];
    uncertainIds: string[];
    waitingIds: string[];
  },
  browserAccessHandoff: boolean,
) {
  const companionContinuation =
    run.input.companion?.state !== "available"
      ? undefined
      : [...run.pressedSends.keys()].some((id) => !run.recordedSends.has(id)) ||
          [...run.priorUncertainIds].some((id) => !run.sendDecisions.has(id)) ||
          (run.input.priorWaitingSend &&
            !run.sendDecisions.has(run.input.priorWaitingSend.sendCallId)) ||
          outcomeBuckets.confirmedIds.length ||
          outcomeBuckets.waitingIds.length ||
          outcomeBuckets.uncertainIds.length
        ? ("keep_page" as const)
        : run.continueInCompanion && browserAccessHandoff
          ? { failedSendIds: outcomeBuckets.failedIds }
          : undefined;
  return companionContinuation;
}

/** One last read of the form for a file that was still uploading. */
export async function refreshUploadReceipt(
  run: ApplyRun,
  ownBrowserHandoff: boolean,
  outcome: ApplyAgentResult["outcome"],
) {
  // A multipart upload can settle while the model writes its final answer.
  // Refresh the live form once at handoff, including finishWhenReady. This
  // records evidence only and never changes the model's finish decision.
  if (
    !ownBrowserHandoff &&
    !run.sendOutcome &&
    (outcome === "paused" ||
      outcome === "awaiting_your_review" ||
      outcome === "prepared" ||
      outcome === "ready_to_send") &&
    run.page &&
    !auxiliaryTab(run, run.page) &&
    [...run.attemptedAttachments.values()].some(
      ({ entry, auxiliaryTabId }) =>
        !auxiliaryTabId && run.awaitingConfirmation.has(entry),
    )
  ) {
    try {
      await readPage(run);
    } catch (error) {
      run.signal.throwIfAborted();
      traceEvent("apply_finish_read_failed", {
        stage: "upload_receipt",
        error: traceSafe(
          describeBrowserError(error, "Could not refresh upload evidence."),
        ),
      });
    }
  }
}

/** Which form the result describes: the one handed off in another tab, the one that was sent, or the current one. */
export function chooseResultForm(run: ApplyRun) {
  const useAuxiliaryHandoff = Boolean(
    run.handoffAuxiliaryTabSnapshot && run.sendOutcome !== "submitted",
  );
  const selectedSendId =
    !useAuxiliaryHandoff &&
    (run.sendOutcome === "submitted" || run.sendOutcome === "uncertain")
      ? [...run.sendDecisions.entries()]
          .reverse()
          .find(([, decision]) => decision === run.sendOutcome)?.[0]
      : undefined;
  const submittedAuxiliarySnapshot =
    selectedSendId !== undefined
      ? (run.employerAuxiliarySendSnapshots.get(selectedSendId) ?? null)
      : null;
  const submittedPrimarySnapshot =
    selectedSendId !== undefined && !submittedAuxiliarySnapshot
      ? (run.primarySendSnapshots.get(selectedSendId) ?? null)
      : null;
  return {
    useAuxiliaryHandoff,
    submittedAuxiliarySnapshot,
    submittedPrimarySnapshot,
  };
}
