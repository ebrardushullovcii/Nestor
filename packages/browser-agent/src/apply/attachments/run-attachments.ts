import { reconcileTrackedAttachments } from "./reconcile-attachments";
import { safePageUrl } from "../sends/send-evidence";
import { screenKey } from "../form-state/form-replay";
import { sanitizeUploadPageUrl } from "./attachment-facts";
import {
  collectPreservedVerificationFieldKeys,
  scopeConflictsWithPress,
} from "./post-verification-attachments";
import { questionPrompt } from "../form-state/question-text";
import type { ApplyFormObservation } from "../types";
import type { UploadAttemptRecord } from "../run/run-records";
import type { ApplyRun } from "../run/apply-run";
import { fieldKeyFor } from "../form-state/field-keys";
import { auxiliaryTab, isPrivateAuxTab } from "../tabs/helper-tabs";
import {
  verificationControl,
  observedVerificationForm,
} from "../sends/verification-form";
import { serializeApplicationData } from "../facts/application-facts";
import { isCoverLetterControl } from "../documents/cover-letter";
import { headingSignatureOf } from "./tracked-attachment";
import { seedPriorUploadReceipts } from "./prior-uploads";
import { recordAuxiliaryPostSendAttachmentInvalidation } from "../tabs/tab-form";

export function seedRetainedAttachments(
  run: ApplyRun,
  observation: ApplyFormObservation,
) {
  if (!run.earlierAttachments.size && !run.priorUploadReceipts.size) return;
  const screen = screenKey(observation);
  run.retainedScreen ??= screen;
  const controls = observation.controls.filter(
    (control) => control.kind === "file",
  );
  for (const earlier of run.earlierAttachments) {
    const earlierKey = earlier.fieldKey?.split("|") ?? [];
    const earlierScreen =
      earlierKey.length >= 4
        ? earlierKey.slice(0, 2).join("|")
        : run.retainedScreen;
    if (earlierScreen !== screen) continue;
    const exact = controls.find(
      (control) => fieldKeyFor(run, observation, control) === earlier.fieldKey,
    );
    const named = controls.filter(
      (control) => questionPrompt(control) === earlier.field,
    );
    const control = exact ?? (named.length === 1 ? named[0] : undefined);
    if (!control) continue;
    run.earlierAttachments.delete(earlier);
    const fieldKey = fieldKeyFor(run, observation, control);
    if (run.attemptedAttachments.has(fieldKey)) continue;
    const stepHeadingSignature = headingSignatureOf(observation.headings);
    run.attemptedAttachments.set(fieldKey, {
      entry: {
        fieldKey,
        fileName: earlier.fileName,
        label: earlier.label,
        controlLabel: earlier.field,
        at: run.now().toISOString(),
        retained: true,
        ...(earlier.documentId ? { documentId: earlier.documentId } : {}),
        ...(earlier.savedSha256 ? { savedSha256: earlier.savedSha256 } : {}),
        ...(observation.origin ? { origin: observation.origin } : {}),
      },
      screen,
      ...(stepHeadingSignature ? { stepHeadingSignature } : {}),
      origin: observation.origin,
      ...(sanitizeUploadPageUrl(observation.url)
        ? { pageUrl: sanitizeUploadPageUrl(observation.url) }
        : {}),
      frame: JSON.stringify(control.frame),
      controlKey: control.fileControlKey,
      ref: control.ref,
    });
  }
  seedPriorUploadReceipts({
    observation,
    fileControls: controls,
    fieldKeyFor: (...args) => fieldKeyFor(run, ...args),
    priorUploadReceipts: run.priorUploadReceipts,
    attemptedAttachments: run.attemptedAttachments,
    nowIso: () => run.now().toISOString(),
  });
}

export function reconcileAttachments(
  run: ApplyRun,
  observation: ApplyFormObservation,
  options?: {
    forNewSend?: boolean;
    suppressAuxPostSendInvalidation?: boolean;
  },
) {
  const activeTabId = auxiliaryTab(run, observation)?.id;
  const isNonPrivateActiveAux = Boolean(
    activeTabId && !isPrivateAuxTab(run, observation, activeTabId),
  );
  const observedCode =
    !activeTabId || isNonPrivateActiveAux
      ? verificationControl(run, observation)
      : undefined;
  const matchingWaitingSendId =
    (!activeTabId || isNonPrivateActiveAux) && !options?.forNewSend
      ? [...run.pressedSends.entries()]
          .reverse()
          .find(
            ([id, press]) =>
              run.sendDecisions.get(id) === "waiting" &&
              (press.tabId ?? undefined) === activeTabId &&
              (observedVerificationForm(run, observation, press) !==
                undefined ||
                (Boolean(observedCode) &&
                  !press.verificationForm &&
                  safePageUrl(observation.url) === safePageUrl(press.url) &&
                  !scopeConflictsWithPress(observedCode!, press.control))),
          )?.[0]
      : undefined;
  const auxVerificationPressControl =
    activeTabId && isNonPrivateActiveAux && observedCode && !options?.forNewSend
      ? [...run.pressedSends.values()]
          .reverse()
          .find(
            (press) =>
              press.tabId === activeTabId &&
              safePageUrl(press.url) === safePageUrl(observation.url) &&
              !scopeConflictsWithPress(observedCode, press.control),
          )?.control
      : undefined;
  const preservedVerificationFieldKeys = collectPreservedVerificationFieldKeys({
    observation,
    observedCode,
    ...(activeTabId ? { activeTabId } : {}),
    forNewSend: Boolean(options?.forNewSend),
    matchingWaitingSendId,
    sendingFormControl: activeTabId
      ? ((run.sendingAuxiliaryTab?.tabId === activeTabId
          ? run.pressedSends.get(run.sendingAuxiliaryTab.sendCallId)?.control
          : undefined) ?? auxVerificationPressControl)
      : (run.sendingForm ?? undefined),
    sendAttachmentSnapshots: run.sendAttachmentSnapshots,
    reviewAttachments: run.reviewAttachments,
    attemptedAttachments: run.attemptedAttachments,
  });
  reconcileTrackedAttachments({
    observation,
    sendingFormActive: activeTabId
      ? run.sendingAuxiliaryTab?.tabId === activeTabId
      : Boolean(run.sendingForm),
    ...(preservedVerificationFieldKeys.size
      ? { preservedVerificationFieldKeys }
      : {}),
    ...(activeTabId ? { activeTabId } : {}),
    fieldKeyFor: (...args) => fieldKeyFor(run, ...args),
    attemptedAttachments: run.attemptedAttachments,
    reviewAttachments: run.reviewAttachments,
    retainedAttachmentsSeen: run.retainedAttachmentsSeen,
    screenUploadStatuses: run.screenUploadStatuses,
    uploadResets: run.uploadResets,
    priorUploadReceipts: run.priorUploadReceipts,
    invalidatedUploads: run.invalidatedUploads,
    ...(!options?.suppressAuxPostSendInvalidation
      ? {
          onAuxiliaryAttachmentInvalidated: (tabId, key, attempt) => {
            const tabState = run.auxiliaryTabForms.get(tabId);
            if (!tabState) return;
            recordAuxiliaryPostSendAttachmentInvalidation(tabState, {
              fieldKey: key,
              controlLabel:
                attempt.nativeControlLabel ?? attempt.entry.controlLabel,
              documentId: attempt.entry.documentId,
            });
          },
        }
      : {}),
  });
  for (const [key, { entry }] of run.attemptedAttachments) {
    const confirm = run.awaitingConfirmation.get(entry);
    const retained = run.reviewAttachments.get(key);
    if (
      confirm &&
      retained &&
      retained.documentId === entry.documentId &&
      retained.savedSha256 === entry.savedSha256
    ) {
      confirm();
      run.awaitingConfirmation.delete(entry);
    }
  }
}

export function isPendingUpload(
  run: ApplyRun,
  attempt: UploadAttemptRecord | null,
) {
  return attempt?.pending === true;
}

export function isObservedUploadRejection(
  run: ApplyRun,
  attempt: UploadAttemptRecord | null,
): boolean {
  return Boolean(
    attempt &&
    (attempt.network === "rejected" ||
      (attempt.network !== "accepted" &&
        attempt.requests?.some(
          (req) =>
            (req.status !== null &&
              req.status !== undefined &&
              req.status >= 400) ||
            req.blocked ||
            Boolean(req.guardRefusal),
        ))),
  );
}

export function currentScreenResets(run: ApplyRun) {
  const currentScreen =
    run.page && !auxiliaryTab(run, run.page) ? screenKey(run.page) : null;
  return currentScreen
    ? run.uploadResets.filter((reset) => reset.screen === currentScreen)
    : run.uploadResets;
}

export function describeDocuments(run: ApplyRun) {
  return serializeApplicationData(
    run.documentCatalog.map(({ id, label, fileName, mimeType, kind }) => ({
      id,
      label,
      fileName,
      mimeType,
      kind,
    })),
  );
}

export function isApplicationLetterOrStatement(
  run: ApplyRun,
  control: ApplyFormObservation["controls"][number],
) {
  return isCoverLetterControl(control);
}
