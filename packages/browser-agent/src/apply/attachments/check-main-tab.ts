import type { ApplicationUploadInvalidation } from "@nestor/contracts";
import { questionPrompt } from "../form-state/question-text";
import {
  confirmAttached,
  holdsOtherFile,
  primaryField,
  primaryLifecycle,
  stepHasChanged,
  wasConfirmed,
  type UploadCheck,
} from "./upload-check";
import {
  uploadedFrom,
  type LiveUploadStatus,
  type TrackedAttemptedAttachment,
} from "./tracked-attachment";
import {
  clearInvalidation,
  isRejectedInObservationUploads,
  recordInvalidation,
} from "./upload-invalidations";
import { keepsEarlierFile } from "./replaced-uploads";
import { isSameAuxiliaryApplicationRoute } from "../tabs/tab-upload-state";
import { isFileNameVisiblyPresentOnForm } from "./files-on-page";
import type { ObservedAttachmentLifecycle } from "./upload-state";
import type { ApplyFormControl } from "../../page/page-types";

/** One upload of the main tab, and where it stands on the page right now. */
interface MainTabUpload {
  key: string;
  attempt: TrackedAttemptedAttachment;
  field: ApplyFormControl | undefined;
  /** The page still shows the step the file was uploaded on. */
  onUploadStep: boolean;
  /** A send is under way, so a file that disappears may only have been sent. */
  held: boolean;
}

/** Checks one upload made in the main tab against what the page shows now. */
export function checkMainTabUpload(
  check: UploadCheck,
  shownByChip: ReadonlySet<string>,
  key: string,
  attempt: TrackedAttemptedAttachment,
): void {
  const { observation, sendingFormActive } = check.input;
  if (attempt.origin !== observation.origin) return;
  const field = primaryField(check, key, attempt);
  const onUploadStep =
    attempt.screen === check.screen && !stepHasChanged(check, attempt, field);
  const upload: MainTabUpload = {
    key,
    attempt,
    field,
    onUploadStep,
    held:
      sendingFormActive ||
      Boolean(check.input.preservedVerificationFieldKeys?.has(key)),
  };
  if (attempt.observedWithoutControl && !field) {
    checkWithoutFileField(check, upload);
    return;
  }
  const uploadedAt = attempt.routeUrl ?? uploadedFrom(attempt).pageUrl;
  const sameApplication =
    !uploadedAt ||
    !observation.url ||
    isSameAuxiliaryApplicationRoute(uploadedAt, observation.url);
  const lifecycle = primaryLifecycle(check, attempt, field);
  const chipVisible = (onUploadStep || sameApplication) && shownByChip.has(key);
  if (!field && lifecycle.state === "rejected") {
    noteRejected(check, upload, lifecycle);
    return;
  }
  if (!field && onUploadStep) {
    if (isSettledWithoutField(check, upload, lifecycle, chipVisible)) return;
  }
  const keptByChip =
    chipVisible &&
    lifecycle.state !== "rejected" &&
    lifecycle.uploadStatus !== "pending" &&
    !holdsOtherFile(field, attempt.entry.fileName);
  if (keptByChip) attempt.sawVisibleEvidence = true;
  const attached = lifecycle.state === "retained" || keptByChip;
  if (field && !attached) {
    noteNotAttached(check, upload, field, lifecycle);
    return;
  }
  // A multi-step wizard upload that was still in-flight when leaving Step 1
  // (or confirmed via a newly mounted file control, accepted network receipt,
  // or uniquely matched filename chip on a later step of the same posting)
  // promotes once verified — never synthesizing unverified uploads or
  // crossing into a different posting on the same ATS origin.
  const confirmedAcrossStep =
    sameApplication &&
    !attempt.observedWithoutControl &&
    !sendingFormActive &&
    (Boolean(field) || keptByChip || !check.input.reviewAttachments.has(key));
  if (!attached || (!onUploadStep && !confirmedAcrossStep)) return;
  if ((field || keptByChip) && check.headings) {
    attempt.stepHeadingSignature = check.headings;
  }
  confirmAttached(check, key, attempt, field);
  attempt.sameNameReplacementBaseline = undefined;
  dropReplacedUploads(check, upload);
  attempt.deferredPostSendInvalidation = undefined;
  clearInvalidation(
    check.input.invalidatedUploads,
    uploadedFrom(attempt).origin,
    attempt.entry.fileName,
  );
}

/** A file seen on the page with no file field of its own, such as one the site kept from before. */
function checkWithoutFileField(check: UploadCheck, upload: MainTabUpload) {
  const { observation, reviewAttachments, retainedAttachmentsSeen } =
    check.input;
  const { key, attempt } = upload;
  if (isRejectedInObservationUploads(observation, attempt.entry.fileName)) {
    if (attempt.screen === check.screen) noteStatus(check, upload, "rejected");
    if (upload.held) {
      deferInvalidation(upload, "rejected");
      return;
    }
    forget(check, key);
    invalidate(check, upload, "rejected");
    return;
  }
  if (!upload.onUploadStep) return;
  if (
    !isFileNameVisiblyPresentOnForm(observation, attempt.entry.fileName, {
      allowTruncated: true,
      allowServerRenamed: true,
    })
  ) {
    noteRemoved(check, upload);
    return;
  }
  attempt.deferredPostSendInvalidation = undefined;
  reviewAttachments.set(key, attempt.entry);
  retainedAttachmentsSeen.set(key, {
    screen: check.screen,
    field: attempt.entry.controlLabel,
    fileName: attempt.entry.fileName,
  });
  clearInvalidation(
    check.input.invalidatedUploads,
    uploadedFrom(attempt).origin,
    attempt.entry.fileName,
  );
}

/** The site turned the file down and its field is gone. */
function noteRejected(
  check: UploadCheck,
  upload: MainTabUpload,
  lifecycle: ObservedAttachmentLifecycle,
): void {
  if (upload.held) {
    deferInvalidation(upload, "rejected");
    return;
  }
  if (upload.onUploadStep) {
    noteStatus(check, upload, "rejected", lifecycle.error);
  }
  forget(check, upload.key);
  invalidate(check, upload, "rejected");
  restoreEarlierFile(check, upload);
}

/** The upload's own step with its file field gone: true when there is nothing more to decide. */
function isSettledWithoutField(
  check: UploadCheck,
  upload: MainTabUpload,
  lifecycle: ObservedAttachmentLifecycle,
  chipVisible: boolean,
): boolean {
  const { observation, reviewAttachments } = check.input;
  const { key, attempt, held } = upload;
  const lower = attempt.entry.fileName.toLowerCase();
  const network = observation.uploads
    ?.filter((file) => file.fileName.toLowerCase() === lower)
    .at(-1)?.network;
  if (network === "pending") {
    noteStatus(check, upload, "pending");
    if (!held) reviewAttachments.delete(key);
    return true;
  }
  if (chipVisible) {
    attempt.sawVisibleEvidence = true;
    return false;
  }
  if (attempt.sawVisibleEvidence) {
    noteRemoved(check, upload);
    return true;
  }
  if (lifecycle.state === "retained") return false;
  if (!held && !reviewAttachments.has(key)) {
    noteStatus(check, upload, "unconfirmed");
  }
  return true;
}

/** The file field is there and does not hold the file. */
function noteNotAttached(
  check: UploadCheck,
  upload: MainTabUpload,
  field: ApplyFormControl,
  lifecycle: ObservedAttachmentLifecycle,
): void {
  const { key, attempt } = upload;
  const rejected = lifecycle.state === "rejected";
  const label = attempt.preserveControlLabel
    ? attempt.entry.controlLabel
    : attempt.entry.controlLabel || questionPrompt(field);
  if (lifecycle.uploadStatus) {
    noteStatus(check, upload, lifecycle.uploadStatus, lifecycle.error, label);
  }
  // While a main-tab send is active or waiting on verification, a form
  // that clears its file inputs on submit must not erase pre-send receipts
  // or record bogus post-submit invalidations. If the send later fails,
  // clearing `sendingForm` flushes any deferred invalidation immediately
  // before re-reconciling the current screen.
  if (upload.held) {
    deferInvalidation(upload, rejected ? "rejected" : "removed", label);
    return;
  }
  const keepInControl =
    wasConfirmed(check, key, attempt) &&
    !rejected &&
    lifecycle.presentInControl;
  let restored = false;
  if (
    !lifecycle.presentInControl &&
    check.input.retainedAttachmentsSeen.has(key)
  ) {
    if (rejected) attempt.pendingReplaced = undefined;
    noteReset(check, upload, rejected ? "rejected" : "removed", label);
  } else if (rejected) {
    invalidate(check, upload, "rejected", label);
    restored = restoreEarlierFile(check, upload, field);
  }
  if (!keepInControl && !restored) check.input.reviewAttachments.delete(key);
}

function noteStatus(
  check: UploadCheck,
  { attempt }: MainTabUpload,
  status: LiveUploadStatus["status"],
  error?: string,
  field = attempt.entry.controlLabel,
): void {
  check.liveStatuses.push({
    field,
    fileName: attempt.entry.fileName,
    status,
    ...(error ? { error } : {}),
  });
}

function forget(check: UploadCheck, key: string): void {
  check.input.retainedAttachmentsSeen.delete(key);
  check.input.reviewAttachments.delete(key);
}

type Reason = ApplicationUploadInvalidation["reason"];

function invalidate(
  check: UploadCheck,
  { attempt }: MainTabUpload,
  reason: Reason,
  field = attempt.entry.controlLabel,
  fileName = attempt.entry.fileName,
): void {
  recordInvalidation(check.input.invalidatedUploads, {
    ...uploadedFrom(attempt),
    field,
    fileName,
    reason,
  });
}

/** Kept back until the send is known to have failed. */
function deferInvalidation(
  { attempt }: MainTabUpload,
  reason: Reason,
  field = attempt.entry.controlLabel,
  fileName = attempt.entry.fileName,
): void {
  attempt.deferredPostSendInvalidation = {
    ...uploadedFrom(attempt),
    field,
    fileName,
    reason,
  };
}

/** A file that was attached is gone from the page. */
function noteRemoved(check: UploadCheck, upload: MainTabUpload): void {
  const { key, attempt } = upload;
  const seen = check.input.retainedAttachmentsSeen.get(key);
  if (upload.held) {
    if (!seen) return;
    const field = seen.field || attempt.entry.controlLabel;
    deferInvalidation(upload, "removed", field, seen.fileName);
    return;
  }
  noteReset(check, upload, "removed");
  check.input.reviewAttachments.delete(key);
}

/** Tells the model that a file it had attached is no longer there. */
function noteReset(
  check: UploadCheck,
  upload: MainTabUpload,
  reason: Reason,
  label = upload.attempt.entry.controlLabel,
): void {
  const { retainedAttachmentsSeen, uploadResets } = check.input;
  const seen = retainedAttachmentsSeen.get(upload.key);
  if (!seen) return;
  const field = seen.field || label;
  uploadResets.push({
    screen: check.screen,
    field,
    fileName: seen.fileName,
  });
  retainedAttachmentsSeen.delete(upload.key);
  invalidate(check, upload, reason, field, seen.fileName);
}

/** Goes back to the file that was there before, when the page still holds it. */
function restoreEarlierFile(
  check: UploadCheck,
  { key, attempt }: MainTabUpload,
  field?: ApplyFormControl,
): boolean {
  const pending = attempt.pendingReplaced;
  attempt.pendingReplaced = undefined;
  const earlier = pending?.previousControlAttempt;
  if (!earlier || !pending?.previousControlWasRetained) return false;
  const { fileName, controlLabel } = earlier.entry;
  if (!keepsEarlierFile(check.input.observation, fileName, field)) return false;
  check.input.attemptedAttachments.set(key, earlier);
  check.input.reviewAttachments.set(key, earlier.entry);
  check.input.retainedAttachmentsSeen.set(key, {
    screen: check.screen,
    field: controlLabel || fileName,
    fileName,
  });
  return true;
}

/** The new file is confirmed, so the ones it replaced are no longer attached. */
function dropReplacedUploads(
  check: UploadCheck,
  { key, attempt }: MainTabUpload,
): void {
  const pending = attempt.pendingReplaced;
  if (!pending) return;
  for (const replacedKey of pending.supersededAttemptKeys) {
    if (replacedKey === key) continue;
    check.input.attemptedAttachments.delete(replacedKey);
    forget(check, replacedKey);
  }
  for (const receipt of pending.supersededPriorReceipts) {
    check.input.priorUploadReceipts?.delete(receipt);
  }
  for (const invalidation of pending.invalidations) {
    recordInvalidation(check.input.invalidatedUploads, invalidation);
  }
  attempt.pendingReplaced = undefined;
}
