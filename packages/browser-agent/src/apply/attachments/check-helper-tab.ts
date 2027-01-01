import {
  isSameAuxiliaryApplicationRoute,
  observedAuxiliaryAttachmentLifecycle,
  sanitizeUploadPageUrl,
} from "../auxiliary-tab-attachments";
import {
  confirmAttached,
  sameFileField,
  stepHasChanged,
  wasConfirmed,
  type UploadCheck,
} from "./upload-check";
import type { TrackedAttemptedAttachment } from "./tracked-attachment";

/** Checks one upload made in a helper tab against what that tab shows now. */
export function checkHelperTabUpload(
  check: UploadCheck,
  tabId: string,
  key: string,
  attempt: TrackedAttemptedAttachment,
): void {
  const { observation, sendingFormActive } = check.input;
  const { attemptedAttachments, reviewAttachments, retainedAttachmentsSeen } =
    check.input;
  const sameApplication =
    attempt.origin === observation.origin &&
    (attempt.privateMailbox ||
      isSameAuxiliaryApplicationRoute(
        attempt.tabRouteUrl ?? attempt.tabPageUrl,
        observation.url,
      ));
  if (!sameApplication) {
    if (!sendingFormActive) {
      attemptedAttachments.delete(key);
      reviewAttachments.delete(key);
      retainedAttachmentsSeen.delete(key);
    }
    return;
  }
  const sameUrl = attempt.tabPageUrl
    ? attempt.tabPageUrl === sanitizeUploadPageUrl(observation.url)
    : attempt.screen === check.screen;
  const field = sameFileField(check, key, attempt);
  const lifecycle = observedAuxiliaryAttachmentLifecycle(
    observation,
    attempt,
    field,
    fieldsOfOtherUploads(check, tabId, key),
  );
  if (lifecycle.state === "retained") {
    if (check.headings) attempt.stepHeadingSignature = check.headings;
    confirmAttached(check, key, attempt, field);
    attempt.pendingReplaced = undefined;
    return;
  }
  const confirmedBefore = wasConfirmed(check, key, attempt);
  const rejected = lifecycle.state === "rejected";
  const keepInControl =
    confirmedBefore && !rejected && lifecycle.presentInControl;
  // A multi-step employer ATS in a non-private auxiliary tab unmounts its
  // file input on later wizard steps (either SPA step-label/heading change
  // on the same URL or a step route under the same posting); retain
  // confirmed uploads across steps under the same posting unless rejected.
  const keepAcrossSteps =
    confirmedBefore &&
    !rejected &&
    !attempt.privateMailbox &&
    !field &&
    (attempt.screen !== check.screen ||
      !sameUrl ||
      stepHasChanged(check, attempt, field) ||
      check.input.preservedVerificationFieldKeys?.has(key));
  if (keepInControl || keepAcrossSteps) return;
  reviewAttachments.delete(key);
  retainedAttachmentsSeen.delete(key);
  if (confirmedBefore && !sendingFormActive) {
    check.input.onAuxiliaryAttachmentInvalidated?.(tabId, key, attempt);
  }
  if (
    rejected ||
    (!lifecycle.presentInControl && (attempt.sawVisibleEvidence || !sameUrl))
  ) {
    attemptedAttachments.delete(key);
  }
}

function fieldsOfOtherUploads(
  check: UploadCheck,
  tabId: string,
  key: string,
): Set<string> {
  const controlKeys = new Set<string>();
  for (const [otherKey, other] of check.input.attemptedAttachments) {
    if (
      otherKey !== key &&
      other.auxiliaryTabId === tabId &&
      other.controlKey
    ) {
      controlKeys.add(other.controlKey);
    }
  }
  return controlKeys;
}
