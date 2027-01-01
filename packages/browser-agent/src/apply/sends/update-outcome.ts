import { safePageUrl } from "../send-page-evidence";
import { redactVerificationText } from "@nestor/core/run-trace";
import { aggregateSendOutcome } from "../send-outcome-state";
import {
  clearDeferredPostSendInvalidations,
  flushDeferredPostSendInvalidations,
} from "../attachment-retention";
import { evictAuxiliaryTabAttachments } from "../auxiliary-tab-attachments";
import type { ApplyRun } from "../run/apply-run";
import { reconcileReview } from "../form-state/reconcile-review";
import { auxiliaryTab } from "../tabs/helper-tabs";
import { reconcileAttachments } from "../attachments/run-attachments";
import {
  verificationControl,
  restoreVerificationPress,
} from "./verification-form";
import { saveProgress } from "../page/save-progress";

export function updateSendOutcome(
  run: ApplyRun,
  id: string,
  outcome: "confirmed" | "failed" | "uncertain" | "waiting",
  evidence?: string,
) {
  if (run.receiptOnly && outcome === "waiting") return;
  if (
    outcome === "confirmed" ||
    outcome === "failed" ||
    outcome === "waiting"
  ) {
    run.priorUncertainIds.delete(id);
  }
  if (
    !run.receiptOnly &&
    outcome === "waiting" &&
    run.primaryObservation &&
    !run.pressedSends.has(id)
  ) {
    const code = verificationControl(run, run.primaryObservation);
    if (code)
      restoreVerificationPress(
        run,
        id,
        run.now().toISOString(),
        run.primaryObservation,
        code,
      );
  }
  if (outcome === "confirmed") {
    run.failedSends.delete(id);
    run.challengeAttempts.clear();
    run.interactionLoops.clear();
    clearDeferredPostSendInvalidations({
      attemptedAttachments: run.attemptedAttachments,
    });
  }
  if (outcome === "failed" && evidence !== undefined)
    run.failedSends.set(id, {
      pageUrl: safePageUrl(
        run.pressedSends.get(id)?.url ?? run.primaryObservation?.url,
      ),
      evidence: redactVerificationText(evidence),
    });
  run.sendDecisions.set(id, outcome === "confirmed" ? "submitted" : outcome);
  if (outcome === "confirmed" || outcome === "failed")
    run.lateSendRequests.delete(id);
  run.sendOutcome = aggregateSendOutcome(run.sendDecisions.values());
  if (run.sendingForm?.sendCallId === id && outcome === "failed") {
    run.sendingForm = null;
    flushDeferredPostSendInvalidations({
      attemptedAttachments: run.attemptedAttachments,
      reviewAttachments: run.reviewAttachments,
      retainedAttachmentsSeen: run.retainedAttachmentsSeen,
      uploadResets: run.uploadResets,
      invalidatedUploads: run.invalidatedUploads,
    });
    if (run.primaryObservation) {
      reconcileReview(run, run.primaryObservation);
      saveProgress(run, run.primaryObservation);
    }
  }
  if (outcome === "failed") {
    run.interactionLoops.recordFailedSendOutcome({
      sendCallId: id,
      formUrl: run.pressedSends.get(id)?.url ?? run.primaryObservation?.url,
      currentUrl: run.primaryObservation?.url,
      evidence: evidence ?? run.failedSends.get(id)?.evidence,
    });
    run.sendAttachmentSnapshots.delete(id);
    run.employerAuxiliarySendSnapshots.delete(id);
    const failedAuxTabId =
      run.sendingAuxiliaryTab?.sendCallId === id
        ? run.sendingAuxiliaryTab.tabId
        : run.pressedSends.get(id)?.tabId;
    if (run.sendingAuxiliaryTab?.sendCallId === id)
      run.sendingAuxiliaryTab = null;
    if (failedAuxTabId && run.sendingAuxiliaryTab?.tabId !== failedAuxTabId) {
      const failedAuxIsOpenEmployerTab = Boolean(
        !run.privateAuxiliaryTabs.has(failedAuxTabId) &&
        run.auxiliaryTabForms.has(failedAuxTabId) &&
        run.page?.tabs?.some((tab) => tab.id === failedAuxTabId),
      );
      if (run.page && auxiliaryTab(run, run.page)?.id === failedAuxTabId) {
        reconcileAttachments(run, run.page, {
          suppressAuxPostSendInvalidation: true,
        });
      } else if (!failedAuxIsOpenEmployerTab) {
        evictAuxiliaryTabAttachments(
          failedAuxTabId,
          run.attemptedAttachments,
          run.reviewAttachments,
          run.retainedAttachmentsSeen,
        );
      }
      if (run.page) saveProgress(run, run.page);
    }
  }
}
