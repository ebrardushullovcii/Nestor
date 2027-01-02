import {
  traceEvent,
  traceSafe,
  isVerificationMailboxUrl,
} from "@nestor/core/run-trace";
import type { AgentLoopToolOutcome } from "@nestor/agent-runtime";
import { describeBrowserError } from "@nestor/contracts";
import { captureOwnBrowserAuxiliaryHandoff } from "../tabs/own-browser-handoff";
import type { EmployerAuxiliaryPrePressResult } from "../sends/employer-auxiliary-send";
import type { PrimaryOutOfBandPrePress } from "../sends/pre-action-snapshots";
import { executeApplyProposal } from "../actions/execute-proposal";
import type { ApplyProposal } from "../types";
import type { ApplyRun } from "../run/apply-run";
import { isSafeReviewEntry } from "../form-state/review-answers";
import {
  isPrivateAuxTab,
  isPromotableEmployerAuxTab,
} from "../tabs/helper-tabs";
import { ledgerIdFor } from "../sends/open-send";
import {
  resolveOutOfBandAuxSnapshot,
  resolveOutOfBandPrimarySnapshot,
} from "../sends/pre-press-snapshots";
import { reportFinishedSend } from "../sends/report-finished-send";
import { saveProgress } from "../observing/save-progress";
import { readHandedOptions } from "./handed-controls";
import { finish } from "./finish-run";
import { storeContextPart } from "../run/run-records";
import { readPage } from "../observing/observe";
import type { ApplyFormObservation } from "../../page/page-types";
import { auxiliaryTab } from "../../page/page-view";

/** The model says it is done: record what it reports, close helper tabs and end the run. */
export async function finishApplication(
  run: ApplyRun,
  input: {
    proposalSignal: AbortSignal;
    proposal: Extract<ApplyProposal, { tool: "finish" }>;
    callId: string;
    toolContext: { signal?: AbortSignal; onProgress?: () => void } | undefined;
  },
): Promise<AgentLoopToolOutcome> {
  const { proposalSignal, proposal, callId, toolContext } = input;
  let before: ApplyFormObservation | null = run.page;
  if (!before) {
    try {
      before = await readPage(run);
    } catch (error) {
      proposalSignal.throwIfAborted();
      traceEvent("apply_finish_read_failed", {
        stage: "initial",
        error: traceSafe(
          describeBrowserError(error, "The page could not be read."),
        ),
      });
    }
  }
  // If the model explicitly identifies the employer page URL in finish,
  // bind a matching open non-private auxiliary tab before handoff capture.
  if (before && proposal.employerPageLocation?.pageUrl) {
    const identifiedOrigin = URL.parse(
      proposal.employerPageLocation.pageUrl,
    )?.origin;
    if (identifiedOrigin) {
      const activeAux = auxiliaryTab(before);
      if (
        activeAux &&
        !isPrivateAuxTab(run, before, activeAux.id) &&
        before.origin === identifiedOrigin
      ) {
        run.employerBoundAuxiliaryTabs.add(activeAux.id);
      }
    }
  }
  // Keep field refs on the page that supplied them. Mailbox steps still
  // return to the bound application before resolving the handoff.
  const popup = auxiliaryTab(before);
  const handoffPopup =
    before &&
    popup &&
    run.input.companion &&
    !isPrivateAuxTab(run, before, popup.id) &&
    proposal.forPerson?.some(
      (item) =>
        typeof item === "string" ||
        !("onPage" in item) ||
        item.onPage !== "own_browser",
    )
      ? popup.id
      : undefined;
  const pendingAuxiliaryHandoff = before
    ? captureOwnBrowserAuxiliaryHandoff({
        activeHandoff: !!handoffPopup,
        // A job board often opens the employer's form in a new tab. The
        // filled form in that tab is the application, so its answers and
        // files are kept before the tab closes.
        finishedForm:
          !proposal.forPerson?.length &&
          !proposal.needsPerson &&
          !proposal.sendOutcome &&
          !run.sendOutcome,
        forPerson: proposal.forPerson,
        before,
        isPrivateTab: (...args) => isPrivateAuxTab(run, ...args),
        isEmployerBoundTab: (...args) =>
          isPromotableEmployerAuxTab(run, ...args),
        primaryHasFormWork:
          run.filled.length > 0 ||
          [...run.attemptedAttachments.values()].some(
            (attempt) => !attempt.auxiliaryTabId,
          ),
        auxiliaryTabForms: run.auxiliaryTabForms,
        reviewAttachments: run.reviewAttachments,
        attemptedAttachments: run.attemptedAttachments,
        isSafeValue: (entry) => isSafeReviewEntry(run, entry),
      })
    : null;
  if (pendingAuxiliaryHandoff) {
    run.handoffAuxiliaryTabSnapshot = pendingAuxiliaryHandoff;
  }
  const preCloseObservation = before;
  const preCloseActiveAux = preCloseObservation
    ? auxiliaryTab(preCloseObservation)
    : undefined;
  const preCloseSafePageUrl =
    preCloseObservation &&
    (!preCloseActiveAux ||
      isPromotableEmployerAuxTab(
        run,
        preCloseObservation,
        preCloseActiveAux.id,
      )) &&
    preCloseObservation.url &&
    !isVerificationMailboxUrl(preCloseObservation.url)
      ? preCloseObservation.url
      : null;
  let pendingOutOfBandAuxPrePress: EmployerAuxiliaryPrePressResult | null =
    null;
  let pendingOutOfBandPrimaryPrePress: PrimaryOutOfBandPrePress | null = null;
  // If confirming an out-of-band send on the active employer auxiliary tab
  // or main tab via finish.sendOutcome, capture its snapshot before closing
  // auxiliary tabs (never attaching it to an unrelated or prior send).
  if (
    before &&
    !pendingAuxiliaryHandoff &&
    proposal.sendOutcome?.outcome === "confirmed"
  ) {
    const targetSendId = proposal.sendOutcome.sendCallId
      ? ledgerIdFor(run, proposal.sendOutcome.sendCallId)
      : [...run.sendDecisions.keys()].at(-1);
    pendingOutOfBandAuxPrePress = resolveOutOfBandAuxSnapshot(
      run,
      before,
      targetSendId,
    );
    if (!pendingOutOfBandAuxPrePress) {
      pendingOutOfBandPrimaryPrePress = resolveOutOfBandPrimarySnapshot(
        run,
        before,
        targetSendId,
      );
    }
  }
  let reportedFinishSend = false;
  // Record a confirmed send (and its auxiliary-tab pre-press snapshot)
  // BEFORE closing auxiliary tabs or reading the primary page, so a Stop
  // or error during tab cleanup can never interrupt confirmation reporting.
  if (proposal.sendOutcome?.outcome === "confirmed") {
    const error = await reportFinishedSend(
      run,
      proposal.sendOutcome,
      callId,
      preCloseObservation,
      preCloseSafePageUrl,
      pendingOutOfBandAuxPrePress,
      pendingOutOfBandPrimaryPrePress,
    );
    if (error) {
      if (pendingAuxiliaryHandoff) {
        run.handoffAuxiliaryTabSnapshot = null;
        if (before) saveProgress(run, before);
      }
      return { kind: "ok", status: "failed", content: error };
    }
    reportedFinishSend = true;
  }
  // A mailbox is transient. Finish and any on-page handoff belong to the
  // still-bound application form, including when mailbox retrieval failed.
  // Never let a cleanup or primary-tab read error throw out of finish and
  // trap the model in a post-submit loop with a stale auxiliary-tab view.
  if (preCloseActiveAux && !handoffPopup) {
    try {
      await run.config.hands.closeAuxiliaryTabs?.();
    } catch (error) {
      proposalSignal.throwIfAborted();
      traceEvent("apply_finish_close_aux_failed", {
        error: traceSafe(
          describeBrowserError(error, "Closing auxiliary tabs failed."),
        ),
      });
    }
    try {
      before = await readPage(run);
    } catch (error) {
      proposalSignal.throwIfAborted();
      const primaryFallback =
        run.primaryObservation && !auxiliaryTab(run.primaryObservation)
          ? run.primaryObservation
          : null;
      run.page = primaryFallback;
      run.pageObservationFresh = false;
      before = primaryFallback;
      traceEvent("apply_finish_read_failed", {
        stage: "after_close_auxiliary_tabs",
        error: traceSafe(
          describeBrowserError(error, "The primary page could not be read."),
        ),
      });
    }
  }
  if (proposal.sendOutcome && !reportedFinishSend) {
    const error = await reportFinishedSend(
      run,
      proposal.sendOutcome,
      callId,
      preCloseObservation,
      preCloseSafePageUrl,
      pendingOutOfBandAuxPrePress,
      pendingOutOfBandPrimaryPrePress,
    );
    if (error) {
      if (pendingAuxiliaryHandoff) {
        run.handoffAuxiliaryTabSnapshot = null;
        if (before) saveProgress(run, before);
      }
      return { kind: "ok", status: "failed", content: error };
    }
  }
  const outcome = await executeApplyProposal(proposal, {
    config:
      proposalSignal === run.config.signal
        ? run.config
        : { ...run.config, signal: proposalSignal },
    now: run.now,
    guardState: run.guardState,
    storeContextPart: (...args) => storeContextPart(run, ...args),
    ...(before ? { seenObservation: before } : {}),
    ...(toolContext?.onProgress ? { onProgress: toolContext.onProgress } : {}),
  });
  if (outcome.kind === "finished") {
    await readHandedOptions(run, outcome.forPerson);
    const result = finish(
      run,
      outcome.reason,
      outcome.stuck,
      outcome.forPerson,
      Boolean(outcome.needsPerson && !proposal.eligibilityConflictConfirmation),
      proposal.settledQuestionIds,
    );
    if (result.kind === "finish") {
      if (run.handoffAuxiliaryTabSnapshot) {
        saveProgress(run, run.handoffAuxiliaryTabSnapshot.observation);
      }
      if (run.input.companion?.state === "active")
        run.retainedPopupId = handoffPopup;
      run.continueInCompanion = proposal.continueInCompanion === true;
      run.applicationClosed = outcome.applicationClosed === true;
      run.duplicateOfApplication = outcome.duplicateOfApplication;
      run.alreadyApplied = proposal.alreadyApplied;
      run.declined = proposal.outcome === "declined";
      run.settledQuestionIds = proposal.settledQuestionIds;
      run.employerPageLocation = proposal.employerPageLocation;
      run.eligibilityConflictConfirmation =
        proposal.eligibilityConflictConfirmation;
      run.siteQuotaReached = proposal.siteQuotaReached;
    } else if (pendingAuxiliaryHandoff) {
      run.handoffAuxiliaryTabSnapshot = null;
      if (before) saveProgress(run, before);
    }
    return result;
  }
  return {
    kind: "ok",
    status: "failed",
    content: "finish did not return a terminal outcome.",
  };
}
