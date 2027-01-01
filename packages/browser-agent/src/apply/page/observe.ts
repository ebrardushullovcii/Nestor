import { setObservationChars, setTimedPage } from "../timing/apply-clock";
import { noteChallengeObservation } from "../attempts/note-challenge";
import { noteStallObservation } from "../attempts/note-stall-input";
import { safePageUrl } from "../sends/send-evidence";
import {
  setAuxiliaryVerificationTraceOmitted,
  rememberPrivateMailboxText,
  isVerificationMailboxUrl,
  setVerificationPagePrivate,
  sanitizeRecordedUrl,
} from "@nestor/core/run-trace";
import { normalizeObservationRoute } from "../attachments/attachment-receipt";
import { evictClosedAuxiliaryTabAttachments } from "../tabs/tab-attachments";
import type { ApplyFormObservation } from "../types";
import type { ApplyRun } from "../run/apply-run";
import {
  isPrivateReviewValue,
  reconcileReview,
} from "../form-state/review-answers";
import {
  reviewLabel,
  missingChoiceQuestion,
  fieldKeyFor,
} from "../form-state/field-keys";
import {
  getOrCreateAuxTabForm,
  auxiliaryTab,
  isPrivateAuxTab,
  tabScreenKey,
  isTrackedFormPage,
  parseHttpUrl,
} from "../tabs/helper-tabs";
import {
  seedRetainedAttachments,
  reconcileAttachments,
} from "../attachments/run-attachments";
import {
  verificationFormIdentity,
  isSameForm,
  verificationControl,
  bindVerificationForm,
  restoreVerificationPress,
} from "../sends/verification-form";
import { saveOpenSendPages } from "../sends/after-press";
import { updateSendOutcome } from "../sends/update-outcome";
import { saveProgress } from "./save-progress";
import {
  collectObservedEmployerUrls,
  isSessionSubStepUrl,
} from "../tabs/employer-tabs";
import { reconcileReviewFormBucket } from "../tabs/read-review-form";
import { resetAuxiliaryTabFormForRouteChange } from "../tabs/tab-form";
import { isSameAuxiliaryApplicationRoute } from "../tabs/tab-upload-state";
import { describeObservation } from "./page-changes";

export function observe(
  run: ApplyRun,
  next: ApplyFormObservation,
  afterSend?: string,
) {
  const activeAuxiliary = auxiliaryTab(run, next);
  run.verificationLookup.observe(activeAuxiliary);
  if (!activeAuxiliary) setAuxiliaryVerificationTraceOmitted(false);
  else if (
    isVerificationMailboxUrl(next.url) ||
    run.privateAuxiliaryTabs.has(activeAuxiliary.id)
  ) {
    run.privateAuxiliaryTabs.add(activeAuxiliary.id);
    run.employerBoundAuxiliaryTabs.delete(activeAuxiliary.id);
    run.auxiliaryTabForms.delete(activeAuxiliary.id);
    run.lastAuxPreActionSnapshots.delete(activeAuxiliary.id);
    if (
      run.lastClosedAuxPreActionSnapshot?.sendSnapshot.tabId ===
      activeAuxiliary.id
    ) {
      run.lastClosedAuxPreActionSnapshot = null;
    }
    setAuxiliaryVerificationTraceOmitted(true);
    rememberPrivateMailboxText(
      [
        next.title,
        ...next.headings.map((h) => h.text),
        next.bodyTextForQuestions ?? next.bodyTextExcerpt,
      ]
        .filter(Boolean)
        .join("\n"),
    );
  } else setAuxiliaryVerificationTraceOmitted(false);
  evictClosedAuxiliaryTabAttachments({
    tabs: next.tabs,
    liveSendTabIds: new Set(
      [...run.pressedSends.entries()]
        .filter(
          ([id, press]) =>
            press.tabId && run.sendDecisions.get(id) !== "failed",
        )
        .map(([, press]) => press.tabId!),
    ),
    privateAuxiliaryTabs: run.privateAuxiliaryTabs,
    attemptedAttachments: run.attemptedAttachments,
    reviewAttachments: run.reviewAttachments,
    retainedAttachmentsSeen: run.retainedAttachmentsSeen,
  });
  if (next.tabs) {
    const openAuxIds = new Set(
      next.tabs.filter((tab) => !tab.primary).map((tab) => tab.id),
    );
    for (const tabId of [...run.auxiliaryTabForms.keys()]) {
      if (!openAuxIds.has(tabId)) {
        const preAction = run.lastAuxPreActionSnapshots.get(tabId);
        if (preAction && !run.privateAuxiliaryTabs.has(tabId)) {
          run.lastClosedAuxPreActionSnapshot = preAction;
        }
        run.lastAuxPreActionSnapshots.delete(tabId);
        run.auxiliaryTabForms.delete(tabId);
      }
    }
    for (const tabId of [...run.employerBoundAuxiliaryTabs]) {
      if (!openAuxIds.has(tabId)) run.employerBoundAuxiliaryTabs.delete(tabId);
    }
    for (const tabId of [...run.knownAuxTabIds]) {
      if (!openAuxIds.has(tabId)) run.knownAuxTabIds.delete(tabId);
    }
  }
  const codeControl = verificationControl(run, next);
  setVerificationPagePrivate(codeControl !== undefined);
  run.page = next;
  run.pageObservationFresh = true;
  if (isTrackedFormPage(run, next)) {
    noteChallengeObservation(
      run.challengeAttempts,
      tabScreenKey(run, next),
      next,
    );
    noteStallObservation(run.interactionLoops, tabScreenKey(run, next), next);
  }
  if (activeAuxiliary) {
    if (run.sendingAuxiliaryTab?.tabId !== activeAuxiliary.id) {
      reconcileAttachments(run, next, {
        suppressAuxPostSendInvalidation: Boolean(afterSend),
      });
    }
    if (!isPrivateAuxTab(run, next, activeAuxiliary.id)) {
      const visited = sanitizeRecordedUrl(next.url);
      if (run.input.siteProfile && visited && !codeControl)
        run.visitedProfilePages.add(visited);
      if (!run.knownAuxTabIds.has(activeAuxiliary.id)) {
        run.knownAuxTabIds.add(activeAuxiliary.id);
        run.employerBoundAuxiliaryTabs.add(activeAuxiliary.id);
      }
      if (run.employerBoundAuxiliaryTabs.has(activeAuxiliary.id)) {
        collectObservedEmployerUrls(run.observedEmployerUrls, {
          observation: next,
        });
      }
      // Track non-private auxiliary form state strictly in memory so an
      // employer ATS opened via open_tab after a board paywall retains its
      // URL, filled answers, and native upload labels if promoted on submit,
      // without persisting unbound custom webmail drafts.
      const tabState = getOrCreateAuxTabForm(run, activeAuxiliary.id);
      resetAuxiliaryTabFormForRouteChange(
        tabState,
        next,
        run.sendingAuxiliaryTab?.tabId === activeAuxiliary.id,
      );
      if (next.controls.some((control) => control.kind === "file")) {
        tabState.fileInputObserved = true;
        (tabState.fileInputRoutes ??= new Set()).add(
          normalizeObservationRoute(next.url),
        );
      }
      reconcileReviewFormBucket({
        bucket: tabState,
        next,
        fieldKeyFor: (...args) => fieldKeyFor(run, ...args),
        reviewLabel: (...args) => reviewLabel(run, ...args),
        missingChoiceQuestion: (...args) => missingChoiceQuestion(run, ...args),
        isPrivateReviewValue: (...args) => isPrivateReviewValue(run, ...args),
        safePageUrl,
        nowIso: () => run.now().toISOString(),
      });
    }
    // A confirmation can open in a tab of its own.
    if (!afterSend) saveOpenSendPages(run, next);
    return;
  }
  run.formObservationSeq += 1;
  seedRetainedAttachments(run, next);
  run.primaryObservation = next;
  if (parseHttpUrl(run, next.url) && !isVerificationMailboxUrl(next.url)) {
    run.lastSafePrimaryObservation = next;
  }
  run.primaryUploadTracker.observe(next);
  collectObservedEmployerUrls(run.observedEmployerUrls, { observation: next });
  const sanitizedPrimaryUrl = sanitizeRecordedUrl(next.url);
  if (run.input.siteProfile && sanitizedPrimaryUrl && !codeControl)
    run.visitedProfilePages.add(sanitizedPrimaryUrl);
  if (
    run.primaryEntryUrl &&
    sanitizedPrimaryUrl &&
    !isSameAuxiliaryApplicationRoute(run.primaryEntryUrl, sanitizedPrimaryUrl)
  ) {
    run.primaryEntryUrl = null;
  }
  if (
    !run.primaryEntryUrl &&
    sanitizedPrimaryUrl &&
    !isSessionSubStepUrl(sanitizedPrimaryUrl)
  ) {
    run.primaryEntryUrl = sanitizedPrimaryUrl;
  }
  const prior = run.receiptOnly ? undefined : run.input.priorWaitingSend;
  const formIdentity = prior?.verificationForm
    ? verificationFormIdentity(run, next.url)
    : undefined;
  if (
    codeControl &&
    prior &&
    !run.pressedSends.has(prior.sendCallId) &&
    (prior.verificationForm
      ? formIdentity?.origin === prior.verificationForm.origin &&
        formIdentity.pathDigest === prior.verificationForm.pathDigest
      : safePageUrl(next.url) === prior.pageUrl) &&
    next.origin
  ) {
    restoreVerificationPress(
      run,
      prior.sendCallId,
      prior.pressedAt,
      next,
      codeControl,
    );
    run.recordedSends.add(prior.sendCallId);
    updateSendOutcome(run, prior.sendCallId, "waiting");
  }
  if (afterSend) {
    bindVerificationForm(run, afterSend, next, codeControl);
  } else if (codeControl) {
    // A verification field can appear after the first read. Bind a later
    // read on the original form, or a redirected form seen just after Send.
    const latestPress = [...run.pressedSends]
      .reverse()
      .find(([, press]) => !press.tabId);
    if (latestPress) {
      const [id, press] = latestPress;
      const outcome = run.sendDecisions.get(id);
      if (
        (outcome === "waiting" || outcome === "uncertain") &&
        safePageUrl(next.url) === safePageUrl(press.url) &&
        isSameForm(run, codeControl, press.control)
      )
        bindVerificationForm(run, id, next, codeControl);
    }
  }
  run.occurrences.observe(next);
  run.receipts.observe(next);
  reconcileReview(run, next);
  setObservationChars(run.timingRecord, describeObservation(next).length);
  setTimedPage(run.timingRecord, next);
  // The press itself records the read right after it (afterSend).
  if (!afterSend) saveOpenSendPages(run, next);
}

export async function readPage(run: ApplyRun, afterSend?: string) {
  const next = await run.config.hands.observe();
  observe(run, next, afterSend);
  saveProgress(run, next);
  return next;
}
