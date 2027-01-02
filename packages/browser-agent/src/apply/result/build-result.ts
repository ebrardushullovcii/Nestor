import { timingSnapshot } from "../timing/apply-clock";
import {
  traceEvent,
  redactVerificationText,
  sanitizeDurableMailboxEvidence,
} from "@nestor/core/run-trace";
import type { AgentLoopResult } from "@nestor/agent-runtime";
import { resolveFinalAttachmentReceipt } from "../attachments/attachment-receipt";
import { sanitizeSiteQuotaReached } from "../attachments/post-verification-attachments";
import type { ApplyAgentResult } from "../types";
import type { ApplyRun } from "../run/apply-run";
import { isPrivateReviewValue } from "../sends/send-outcome-state";
import { parseHttpUrl } from "../tabs/helper-tabs";
import { currentScreenResets } from "../attachments/run-attachments";
import { sendOutcomeBuckets } from "../sends/send-facts";
import {
  traceVerificationHandoff,
  decideRunOutcome,
  decideCompanionContinuation,
  refreshUploadReceipt,
  chooseResultForm,
} from "./run-outcome";
import { finalReviewAttachments, finalReviewFilled } from "./review-values";

/** What the run hands back to Job Finder. */
export async function buildApplyResult(
  run: ApplyRun,
  loop: AgentLoopResult,
): Promise<ApplyAgentResult> {
  const waitingEntry =
    run.sendOutcome === "waiting"
      ? [...run.sendDecisions]
          .reverse()
          .find(([, decision]) => decision === "waiting")
      : undefined;
  const waitingForVerification = Boolean(waitingEntry);
  if (
    waitingEntry &&
    run.pauses.some(({ blocker }) => blocker?.code === "multi_factor_required")
  ) {
    traceVerificationHandoff(run, waitingEntry);
  }
  const outcome = decideRunOutcome(run, loop);
  const outcomeBuckets = sendOutcomeBuckets(run);
  traceEvent("apply_outcome", {
    outcome,
    pauseCount: run.pauses.length,
    confirmedCount: outcomeBuckets.confirmedIds.length,
    failedCount: outcomeBuckets.failedIds.length,
    uncertainCount: outcomeBuckets.uncertainIds.length,
    waitingCount: outcomeBuckets.waitingIds.length,
    uploadResetCount: currentScreenResets(run).length,
    pauses: run.pauses,
    notes: run.notes,
  });
  const ownBrowserHandoff = run.pauses.some(
    (pause) => pause.blocker?.code === "browser_blocked",
  );
  const browserAccessHandoff =
    ownBrowserHandoff ||
    run.pauses.some((pause) => pause.blocker?.code === "security_challenge");
  const companionContinuation = decideCompanionContinuation(
    run,
    outcomeBuckets,
    browserAccessHandoff,
  );
  await refreshUploadReceipt(run, ownBrowserHandoff, outcome);
  const form = chooseResultForm(run);
  const {
    useAuxiliaryHandoff,
    submittedAuxiliarySnapshot,
    submittedPrimarySnapshot,
  } = form;
  const sanitizedAlreadyApplied = run.alreadyApplied
    ? {
        ...run.alreadyApplied,
        evidence: sanitizeDurableMailboxEvidence(run.alreadyApplied.evidence),
      }
    : undefined;
  const latestPrimaryObservation = run.primaryObservation;
  const safePrimaryObservation = parseHttpUrl(latestPrimaryObservation?.url)
    ? latestPrimaryObservation
    : run.lastSafePrimaryObservation;
  const sanitizedSiteQuotaReached = sanitizeSiteQuotaReached({
    quota: run.siteQuotaReached,
    primaryOrigin:
      safePrimaryObservation?.origin ?? latestPrimaryObservation?.origin,
    startingUrl: run.config.application.startingUrl,
    sanitizeText: sanitizeDurableMailboxEvidence,
  });
  const sanitizedPauses = run.pauses.map((pause) => ({
    ...pause,
    summary: sanitizeDurableMailboxEvidence(pause.summary),
    ...(pause.blocker
      ? {
          blocker: {
            ...pause.blocker,
            detail: sanitizeDurableMailboxEvidence(pause.blocker.detail),
          },
        }
      : {}),
  }));
  const sanitizedReason = sanitizeDurableMailboxEvidence(
    loop.finish?.reason ?? loop.reason,
  );
  const sanitizedNotes = [...run.notes, ...loop.turnNotes].map((entry) =>
    sanitizeDurableMailboxEvidence(entry),
  );
  const sanitizedTimeline = run.timeline.map((entry) => ({
    ...entry,
    text: sanitizeDurableMailboxEvidence(entry.text),
  }));
  const resolvedReviewFilled = finalReviewFilled(run, form, ownBrowserHandoff);
  const resolvedReviewAttachments = finalReviewAttachments(
    run,
    form,
    ownBrowserHandoff,
  );
  const resolvedAttachmentReceipt = resolveFinalAttachmentReceipt({
    submittedAuxiliarySnapshot,
    submittedPrimarySnapshot,
    useAuxiliaryHandoff,
    handoffAuxiliaryTabSnapshot: run.handoffAuxiliaryTabSnapshot,
    auxiliaryTabForms: run.auxiliaryTabForms,
    latestPrimaryObservation,
    primaryUploadTracker: run.primaryUploadTracker,
    resolvedReviewAttachments,
    resolvedReviewFilled,
    isPrivateValue: (...args) => isPrivateReviewValue(run, ...args),
    redactText: redactVerificationText,
  });
  return {
    outcome,
    ...(run.employerPageLocation
      ? { employerPageLocation: run.employerPageLocation }
      : {}),
    ...(run.eligibilityConflictConfirmation
      ? {
          eligibilityConflictConfirmation: run.eligibilityConflictConfirmation,
        }
      : {}),
    ...(sanitizedSiteQuotaReached
      ? { siteQuotaReached: sanitizedSiteQuotaReached }
      : {}),
    ...(waitingForVerification ? { verificationPending: true } : {}),
    ...(run.applicationClosed ? { applicationClosed: true } : {}),
    ...(run.duplicateOfApplication
      ? { duplicateOfApplication: run.duplicateOfApplication }
      : {}),
    ...(sanitizedAlreadyApplied
      ? { alreadyApplied: sanitizedAlreadyApplied }
      : {}),
    ...(run.settledQuestionIds
      ? { settledQuestionIds: run.settledQuestionIds }
      : {}),
    reason: sanitizedReason,
    steps: loop.steps,
    finalUrl: useAuxiliaryHandoff
      ? run.handoffAuxiliaryTabSnapshot!.finalUrl
      : submittedAuxiliarySnapshot
        ? submittedAuxiliarySnapshot.finalUrl
        : submittedPrimarySnapshot?.finalUrl !== undefined &&
            submittedPrimarySnapshot.finalUrl !== null
          ? submittedPrimarySnapshot.finalUrl
          : (safePrimaryObservation?.url ??
            latestPrimaryObservation?.url ??
            null),
    ...(companionContinuation ? { companionContinuation } : {}),
    ...((browserAccessHandoff ||
      (useAuxiliaryHandoff && run.pauses.length > 0)) &&
    run.sendOutcome !== "submitted"
      ? {
          handoffEntryUrl: useAuxiliaryHandoff
            ? run.handoffAuxiliaryTabSnapshot!.entryUrl
            : run.primaryEntryUrl,
        }
      : {}),
    filled: useAuxiliaryHandoff
      ? run.handoffAuxiliaryTabSnapshot!.filled
      : submittedAuxiliarySnapshot
        ? submittedAuxiliarySnapshot.filled
        : run.filled,
    attachments: run.attachments,
    reviewFilled: resolvedReviewFilled,
    reviewObservedFieldKeys: useAuxiliaryHandoff
      ? run.handoffAuxiliaryTabSnapshot!.observedFieldKeys
      : submittedAuxiliarySnapshot
        ? submittedAuxiliarySnapshot.observedFieldKeys
        : submittedPrimarySnapshot
          ? submittedPrimarySnapshot.observedFieldKeys
          : [...run.observedFields],
    reviewAttachments: resolvedReviewAttachments,
    ...(resolvedAttachmentReceipt
      ? { attachmentReceipt: resolvedAttachmentReceipt }
      : {}),
    ...((
      useAuxiliaryHandoff
        ? run.handoffAuxiliaryTabSnapshot!.postSendClearedFieldKeys.length
        : run.postSendClearedFieldKeys.size
    )
      ? {
          postSendClearedFieldKeys: useAuxiliaryHandoff
            ? run.handoffAuxiliaryTabSnapshot!.postSendClearedFieldKeys
            : [...run.postSendClearedFieldKeys],
        }
      : {}),
    ...((
      useAuxiliaryHandoff
        ? run.handoffAuxiliaryTabSnapshot!.postSendClearedLabels.length
        : run.postSendClearedLabels.size
    )
      ? {
          postSendClearedLabels: useAuxiliaryHandoff
            ? run.handoffAuxiliaryTabSnapshot!.postSendClearedLabels
            : [...run.postSendClearedLabels],
        }
      : {}),
    pauses: sanitizedPauses,
    notes: sanitizedNotes,
    timeline: sanitizedTimeline,
    modelTurns: timingSnapshot(run.timingRecord).modelTurns,
    timing: timingSnapshot(run.timingRecord),
    readyToSend:
      outcome === "skipped" ||
      outcome === "declined" ||
      Boolean(run.eligibilityConflictConfirmation)
        ? null
        : run.readyToSend,
    questionContexts: run.occurrences.snapshot(),
    pickerAttempts: [],
    formPath: [],
    stepReceipts: run.receipts.finish(
      useAuxiliaryHandoff
        ? run.handoffAuxiliaryTabSnapshot!.observation
        : run.primaryObservation,
      run.now().toISOString(),
    ),
  };
}
