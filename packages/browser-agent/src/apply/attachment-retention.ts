import { normalizeFormQuestionPrompt } from "@nestor/contracts";
import {
  isFileNameVisiblyPresentOnForm,
  observedAttachmentLifecycle,
} from "./form-facts";
import { screenKey } from "./form-replay";
import { questionPrompt } from "./policy-executor";
import type {
  ApplyAgentResult,
  ApplyDocument,
  ApplyFormControl,
  ApplyFormObservation,
  PriorUploadReceipt,
} from "./types";

export interface TrackedAttemptedAttachment {
  entry: ApplyAgentResult["attachments"][number];
  screen: string;
  origin: string | null;
  frame: string;
  controlKey: string | undefined;
  ref: string;
  observedWithoutControl?: true;
}

export interface LiveUploadStatus {
  field: string;
  fileName: string;
  status: "pending" | "rejected" | "unconfirmed";
  error?: string;
}

export interface RetainedAttachmentSeen {
  screen: string;
  field: string;
  fileName: string;
}

function isRejectedInObservationUploads(
  observation: ApplyFormObservation,
  fileName: string,
): boolean {
  const lower = fileName.toLowerCase();
  return (
    observation.uploads
      ?.filter((upload) => upload.fileName.toLowerCase() === lower)
      .at(-1)?.network === "rejected"
  );
}

/**
 * Match persisted cross-attempt upload receipts on the same origin when the
 * exact uploaded filename is visibly present on the form (even when the site
 * hides or unmounts its file input once a resume is already stored).
 */
export function seedPriorUploadReceipts(input: {
  observation: ApplyFormObservation;
  fileControls: readonly ApplyFormControl[];
  fieldKeyFor: (
    observation: ApplyFormObservation,
    control: ApplyFormControl,
  ) => string;
  priorUploadReceipts: Set<PriorUploadReceipt>;
  attemptedAttachments: Map<string, TrackedAttemptedAttachment>;
  nowIso: () => string;
}): void {
  const {
    observation,
    fileControls,
    fieldKeyFor,
    priorUploadReceipts,
    attemptedAttachments,
    nowIso,
  } = input;
  if (!priorUploadReceipts.size || !observation.origin) return;
  const screen = screenKey(observation);
  for (const receipt of priorUploadReceipts) {
    if (receipt.origin && receipt.origin !== observation.origin) continue;
    const exact = fileControls.find(
      (control) => fieldKeyFor(observation, control) === receipt.fieldKey,
    );
    const named = fileControls.filter(
      (control) =>
        normalizeFormQuestionPrompt(questionPrompt(control)) ===
        normalizeFormQuestionPrompt(receipt.field),
    );
    const control = exact ?? (named.length === 1 ? named[0] : undefined);
    if (control) {
      const lifecycle = observedAttachmentLifecycle(
        observation,
        receipt.fileName,
        control,
      );
      if (lifecycle.state !== "retained") continue;
      priorUploadReceipts.delete(receipt);
      const fieldKey = fieldKeyFor(observation, control);
      if (attemptedAttachments.has(fieldKey)) continue;
      attemptedAttachments.set(fieldKey, {
        entry: {
          fieldKey,
          fileName: receipt.fileName,
          label: receipt.label,
          controlLabel: receipt.field,
          at: nowIso(),
          retained: true,
          ...(receipt.documentId ? { documentId: receipt.documentId } : {}),
          ...(receipt.savedSha256 ? { savedSha256: receipt.savedSha256 } : {}),
        },
        screen,
        origin: observation.origin,
        frame: JSON.stringify(control.frame),
        controlKey: control.fileControlKey,
        ref: control.ref,
      });
      continue;
    }
    if (!isFileNameVisiblyPresentOnForm(observation, receipt.fileName)) {
      continue;
    }
    if (isRejectedInObservationUploads(observation, receipt.fileName)) {
      continue;
    }
    const alreadyTracked = [...attemptedAttachments.values()].some(
      (attempt) =>
        attempt.origin === observation.origin &&
        (attempt.entry.fileName.toLowerCase() ===
          receipt.fileName.toLowerCase() ||
          normalizeFormQuestionPrompt(attempt.entry.controlLabel) ===
            normalizeFormQuestionPrompt(receipt.field)),
    );
    priorUploadReceipts.delete(receipt);
    if (alreadyTracked) continue;
    const fieldKey =
      receipt.fieldKey ??
      `${screen}|prior-upload:${normalizeFormQuestionPrompt(receipt.field) || receipt.fileName.toLowerCase()}`;
    if (attemptedAttachments.has(fieldKey)) continue;
    attemptedAttachments.set(fieldKey, {
      entry: {
        fieldKey,
        fileName: receipt.fileName,
        label: receipt.label,
        controlLabel: receipt.field,
        at: nowIso(),
        retained: true,
        ...(receipt.documentId ? { documentId: receipt.documentId } : {}),
        ...(receipt.savedSha256 ? { savedSha256: receipt.savedSha256 } : {}),
      },
      screen,
      origin: observation.origin,
      frame: "undefined",
      controlKey: undefined,
      ref: "",
      observedWithoutControl: true,
    });
  }
}

/**
 * Reconcile attempted attachments against the latest page observation.
 *
 * Confirmed attachments stay in `reviewAttachments` while still present in the
 * control during transient in-flight network states (such as Workday's
 * `Save and Continue` re-posting resume attachments) and across later wizard
 * steps where the file input unmounts. They are removed on explicit rejection,
 * replacement by another file, or confirmed removal/reset.
 */
export function reconcileTrackedAttachments(input: {
  observation: ApplyFormObservation;
  sendingFormActive: boolean;
  fieldKeyFor: (
    observation: ApplyFormObservation,
    control: ApplyFormControl,
  ) => string;
  attemptedAttachments: Map<string, TrackedAttemptedAttachment>;
  reviewAttachments: Map<string, ApplyAgentResult["attachments"][number]>;
  retainedAttachmentsSeen: Map<string, RetainedAttachmentSeen>;
  screenUploadStatuses: Map<string, LiveUploadStatus[]>;
  uploadResets: RetainedAttachmentSeen[];
}): void {
  const {
    observation,
    sendingFormActive,
    fieldKeyFor,
    attemptedAttachments,
    reviewAttachments,
    retainedAttachmentsSeen,
    screenUploadStatuses,
    uploadResets,
  } = input;
  const current = screenKey(observation);
  const fileControls = observation.controls.filter(
    (control) => control.kind === "file",
  );
  const fields = new Map(
    fileControls.map((control) => [fieldKeyFor(observation, control), control]),
  );
  const liveStatuses: LiveUploadStatus[] = [];

  for (const [key, attempt] of attemptedAttachments) {
    if (
      attempt.origin !== observation.origin ||
      (sendingFormActive &&
        !reviewAttachments.has(key) &&
        !retainedAttachmentsSeen.has(key))
    ) {
      continue;
    }
    const currentScreen = attempt.screen === current;
    const sameRef = currentScreen
      ? fileControls.find(
          (control) =>
            control.ref === attempt.ref &&
            JSON.stringify(control.frame) === attempt.frame,
        )
      : undefined;
    const sameSlot = attempt.controlKey
      ? fileControls.filter(
          (control) => control.fileControlKey === attempt.controlKey,
        )
      : [];
    const sameNamed = attempt.observedWithoutControl
      ? fileControls.filter(
          (control) =>
            normalizeFormQuestionPrompt(questionPrompt(control)) ===
            normalizeFormQuestionPrompt(attempt.entry.controlLabel),
        )
      : [];
    const field =
      sameRef ??
      fields.get(key) ??
      (sameSlot.length === 1 ? sameSlot[0] : undefined) ??
      (sameNamed.length === 1 ? sameNamed[0] : undefined);

    if (attempt.observedWithoutControl && !field) {
      if (isRejectedInObservationUploads(observation, attempt.entry.fileName)) {
        retainedAttachmentsSeen.delete(key);
        reviewAttachments.delete(key);
        continue;
      }
      if (!currentScreen) continue;
      if (isFileNameVisiblyPresentOnForm(observation, attempt.entry.fileName)) {
        reviewAttachments.set(key, attempt.entry);
        retainedAttachmentsSeen.set(key, {
          screen: current,
          field: attempt.entry.controlLabel,
          fileName: attempt.entry.fileName,
        });
      } else {
        if (retainedAttachmentsSeen.has(key)) {
          const removed = retainedAttachmentsSeen.get(key)!;
          uploadResets.push({
            screen: current,
            field: removed.field || attempt.entry.controlLabel,
            fileName: removed.fileName,
          });
          retainedAttachmentsSeen.delete(key);
        }
        reviewAttachments.delete(key);
      }
      continue;
    }

    const lifecycle = observedAttachmentLifecycle(
      observation,
      attempt.entry.fileName,
      field,
    );
    if (field && lifecycle.state !== "retained") {
      const fieldLabel = attempt.entry.controlLabel || questionPrompt(field);
      if (lifecycle.uploadStatus) {
        liveStatuses.push({
          field: fieldLabel,
          fileName: attempt.entry.fileName,
          status: lifecycle.uploadStatus,
          ...(lifecycle.error ? { error: lifecycle.error } : {}),
        });
      }
      const confirmedBefore =
        reviewAttachments.get(key)?.fileName.toLowerCase() ===
        attempt.entry.fileName.toLowerCase();
      const keepConfirmedInControl =
        confirmedBefore &&
        lifecycle.state !== "rejected" &&
        lifecycle.presentInControl;
      if (!lifecycle.presentInControl && retainedAttachmentsSeen.has(key)) {
        const removed = retainedAttachmentsSeen.get(key)!;
        uploadResets.push({
          screen: current,
          field: removed.field || fieldLabel,
          fileName: removed.fileName,
        });
        retainedAttachmentsSeen.delete(key);
      }
      if (!keepConfirmedInControl) {
        reviewAttachments.delete(key);
      }
      continue;
    }
    if (!currentScreen || lifecycle.state !== "retained") continue;
    const label = field && questionPrompt(field);
    const controlLabel =
      label && label.toLowerCase() !== attempt.entry.fileName.toLowerCase()
        ? label
        : undefined;
    reviewAttachments.set(key, {
      ...attempt.entry,
      ...(controlLabel ? { controlLabel } : {}),
    });
    retainedAttachmentsSeen.set(key, {
      screen: current,
      field:
        controlLabel ?? attempt.entry.controlLabel ?? attempt.entry.fileName,
      fileName: attempt.entry.fileName,
    });
  }

  if (liveStatuses.length) screenUploadStatuses.set(current, liveStatuses);
  else screenUploadStatuses.delete(current);
}

/**
 * Clear stale or replaced attachment records when a new upload targets a slot.
 */
export function clearSupersededAttachmentsOnUpload(input: {
  fieldKey: string;
  entry: ApplyAgentResult["attachments"][number];
  screen: string;
  origin: string | null;
  frame: string;
  documentCatalog: readonly ApplyDocument[];
  attemptedAttachments: Map<string, TrackedAttemptedAttachment>;
  reviewAttachments: Map<string, ApplyAgentResult["attachments"][number]>;
  retainedAttachmentsSeen: Map<string, RetainedAttachmentSeen>;
  priorUploadReceipts: Set<PriorUploadReceipt>;
}): void {
  const {
    fieldKey,
    entry,
    screen,
    origin,
    frame,
    documentCatalog,
    attemptedAttachments,
    reviewAttachments,
    retainedAttachmentsSeen,
    priorUploadReceipts,
  } = input;
  const existingOnField = attemptedAttachments.get(fieldKey);
  if (
    existingOnField &&
    (existingOnField.entry.fileName.toLowerCase() !==
      entry.fileName.toLowerCase() ||
      existingOnField.entry.documentId !== entry.documentId ||
      existingOnField.entry.savedSha256 !== entry.savedSha256)
  ) {
    reviewAttachments.delete(fieldKey);
    retainedAttachmentsSeen.delete(fieldKey);
  }
  const uploadedDoc = documentCatalog.find(
    (doc) => doc.id === entry.documentId,
  );
  const supersedesPrior = (prior: {
    fileName: string;
    controlLabel?: string | undefined;
    field?: string | undefined;
    documentId?: string | undefined;
  }) =>
    prior.fileName.toLowerCase() === entry.fileName.toLowerCase() ||
    normalizeFormQuestionPrompt(prior.controlLabel ?? prior.field ?? "") ===
      normalizeFormQuestionPrompt(entry.controlLabel) ||
    (uploadedDoc?.kind === "resume" &&
      (prior.documentId?.startsWith("document_resume_") ||
        prior.documentId === entry.documentId ||
        documentCatalog.some(
          (doc) => doc.id === prior.documentId && doc.kind === "resume",
        )));

  for (const [key, previous] of attemptedAttachments) {
    if (
      previous.observedWithoutControl &&
      previous.origin === origin &&
      supersedesPrior(previous.entry)
    ) {
      attemptedAttachments.delete(key);
      reviewAttachments.delete(key);
      retainedAttachmentsSeen.delete(key);
      continue;
    }
    if (
      previous.screen !== screen &&
      previous.origin === origin &&
      previous.frame === frame &&
      (previous.entry.documentId === undefined ||
        previous.entry.documentId === entry.documentId) &&
      previous.entry.fileName === entry.fileName
    ) {
      attemptedAttachments.delete(key);
      reviewAttachments.delete(key);
    }
  }
  for (const receipt of priorUploadReceipts) {
    if (
      (!receipt.origin || receipt.origin === origin) &&
      supersedesPrior(receipt)
    ) {
      priorUploadReceipts.delete(receipt);
    }
  }
}
