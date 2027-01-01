import {
  resumeDocumentReference,
  type ApplicationUploadInvalidation,
} from "@nestor/contracts";
import type {
  ApplyAgentResult,
  ApplyDocument,
  PriorUploadReceipt,
} from "../types";
import {
  type PendingReplacedUpload,
  type TrackedAttemptedAttachment,
  type RetainedAttachmentSeen,
  sameNonEmptyPrompt,
  pageUrlFromFieldKey,
  uploadedFrom,
} from "./tracked-attachment";
import { isRejectedInObservationUploads } from "./upload-invalidations";
import { textShowsFileNamePositively } from "../../page/file-names-in-text";
import { isFileNameVisiblyPresentOnForm } from "./files-on-page";
import {
  observedAttachmentLifecycle,
  type SameNameReplacementBaseline,
} from "./upload-state";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";

export function buildSameNameReplacementBaseline(input: {
  before: ApplyFormObservation;
  control: ApplyFormControl | undefined;
  fieldKey: string;
  entry: ApplyAgentResult["attachments"][number];
  isAuxiliary: boolean;
  attemptedAttachments: ReadonlyMap<string, TrackedAttemptedAttachment>;
  reviewAttachments: ReadonlyMap<
    string,
    ApplyAgentResult["attachments"][number]
  >;
  retainedAttachmentsSeen: ReadonlyMap<string, RetainedAttachmentSeen>;
}): SameNameReplacementBaseline | undefined {
  const {
    before,
    control,
    fieldKey,
    entry,
    isAuxiliary,
    attemptedAttachments,
    reviewAttachments,
    retainedAttachmentsSeen,
  } = input;
  if (isAuxiliary) return undefined;
  const priorOnField = attemptedAttachments.get(fieldKey);
  const lower = entry.fileName.toLowerCase();
  const uiText = control?.upload
    ? `${control.upload.described}\n${control.upload.nearby}`
    : "";
  if (
    priorOnField &&
    (reviewAttachments.has(fieldKey) || retainedAttachmentsSeen.has(fieldKey))
  ) {
    if (priorOnField.entry.fileName.toLowerCase() !== lower) return undefined;
    if (
      priorOnField.entry.documentId === entry.documentId &&
      priorOnField.entry.savedSha256 === entry.savedSha256
    )
      return undefined;
  } else if (
    control?.upload?.selectedFileName?.toLowerCase() !== lower &&
    !textShowsFileNamePositively(uiText, entry.fileName, {
      allowTruncated: true,
      allowServerRenamed: true,
      excludeInProgress: true,
    })
  ) {
    return undefined;
  }
  // A saved site attachment can predate the first run. Its unchanged
  // filename cannot identify the bytes of this replacement.
  return {
    uiText,
    inputFileSizes: (control?.upload?.inputFiles ?? [])
      .filter((file) => file.name.toLowerCase() === lower)
      .map((file) => file.size),
    acceptedUploadCount:
      before.uploads?.filter(
        (file) =>
          file.fileName.toLowerCase() === lower && file.network === "accepted",
      ).length ?? 0,
    controlRequestCount: control?.upload?.requests?.length ?? 0,
  };
}

/** Whether the page still holds the earlier file after turning down its replacement. */
export function keepsEarlierFile(
  observation: ApplyFormObservation,
  prevFileName: string,
  field: ApplyFormControl | undefined,
): boolean {
  if (isRejectedInObservationUploads(observation, prevFileName)) return false;
  if (field) {
    if (
      observedAttachmentLifecycle(observation, prevFileName, field).state ===
      "retained"
    ) {
      return true;
    }
    const lower = prevFileName.toLowerCase();
    const upload = field.upload;
    if (
      upload?.fileName?.toLowerCase() === lower ||
      upload?.inputFiles?.some((file) => file.name.toLowerCase() === lower)
    ) {
      return true;
    }
  }
  return isFileNameVisiblyPresentOnForm(observation, prevFileName, {
    allowServerRenamed: true,
  });
}

/**
 * Prepare superseded attachment cleanup when a new upload targets a slot.
 * Durable `"replaced"` invalidations and removal of different-filename prior
 * receipts are deferred until `reconcileTrackedAttachments` confirms the
 * replacement upload was retained/accepted.
 */
export function clearSupersededAttachmentsOnUpload(
  input: NewUpload,
): PendingReplacedUpload | undefined {
  const pending: PendingReplacedUpload = {
    invalidations: [],
    supersededAttemptKeys: [],
    supersededPriorReceipts: [],
    ...replaceInSameField(input),
  };
  const previous = pending.previousControlAttempt;
  if (previous) noteReplaced(pending, input.entry, previous);
  replaceEarlierUploads(input, pending);
  if (!input.auxiliaryTabId) replaceEarlierReceipts(input, pending);
  const replacedNothing =
    !pending.invalidations.length &&
    !pending.supersededAttemptKeys.length &&
    !pending.supersededPriorReceipts.length &&
    !previous;
  return replacedNothing ? undefined : pending;
}

interface NewUpload {
  fieldKey: string;
  entry: ApplyAgentResult["attachments"][number];
  screen: string;
  origin: string | null;
  receiptOrigin?: string | undefined;
  auxiliaryTabId?: string | undefined;
  frame: string;
  documentCatalog: readonly ApplyDocument[];
  attemptedAttachments: Map<string, TrackedAttemptedAttachment>;
  reviewAttachments: Map<string, ApplyAgentResult["attachments"][number]>;
  retainedAttachmentsSeen: Map<string, RetainedAttachmentSeen>;
  priorUploadReceipts: Set<PriorUploadReceipt>;
}

const sameFileName = (a: { fileName: string }, b: { fileName: string }) =>
  a.fileName.toLowerCase() === b.fileName.toLowerCase();

function replacedInvalidation(
  origin: string,
  pageUrl: string | undefined,
  label: string,
  fileName: string,
): ApplicationUploadInvalidation {
  const field = label.trim();
  return {
    origin,
    ...(pageUrl ? { pageUrl } : {}),
    ...(field ? { field } : {}),
    fileName,
    reason: "replaced",
  };
}

/** A file with another name leaves the record once its replacement is confirmed. */
function noteReplaced(
  pending: PendingReplacedUpload,
  entry: NewUpload["entry"],
  previous: TrackedAttemptedAttachment,
): void {
  const { origin, pageUrl } = uploadedFrom(previous);
  if (!origin || sameFileName(previous.entry, entry)) return;
  pending.invalidations.push(
    replacedInvalidation(
      origin,
      pageUrl,
      previous.entry.controlLabel,
      previous.entry.fileName,
    ),
  );
}

/** What the same field held before, when it was a different file. */
function replaceInSameField(
  input: NewUpload,
): Pick<
  PendingReplacedUpload,
  "previousControlAttempt" | "previousControlWasRetained"
> {
  const { fieldKey, entry, reviewAttachments, retainedAttachmentsSeen } = input;
  const existing = input.attemptedAttachments.get(fieldKey);
  if (
    !existing ||
    (sameFileName(existing.entry, entry) &&
      existing.entry.documentId === entry.documentId &&
      existing.entry.savedSha256 === entry.savedSha256)
  ) {
    return {};
  }
  const previousControlWasRetained =
    reviewAttachments.has(fieldKey) || retainedAttachmentsSeen.has(fieldKey);
  reviewAttachments.delete(fieldKey);
  retainedAttachmentsSeen.delete(fieldKey);
  return { previousControlAttempt: existing, previousControlWasRetained };
}

/** Whether the new file takes the place of an earlier one: same name, same question, or both the resume. */
function takesPlaceOf(
  { entry, documentCatalog }: NewUpload,
  prior: {
    fileName: string;
    controlLabel?: string | undefined;
    field?: string | undefined;
    documentId?: string | undefined;
  },
): boolean {
  const isResume = (documentId: string | undefined) =>
    documentCatalog.find((doc) => doc.id === documentId)?.kind === "resume";
  return (
    sameFileName(prior, entry) ||
    sameNonEmptyPrompt(prior.controlLabel ?? prior.field, entry.controlLabel) ||
    (isResume(entry.documentId) &&
      (Boolean(resumeDocumentReference(prior.documentId)) ||
        prior.documentId === entry.documentId ||
        isResume(prior.documentId)))
  );
}

function replaceEarlierUploads(
  input: NewUpload,
  pending: PendingReplacedUpload,
): void {
  const { entry, screen, origin, frame, auxiliaryTabId } = input;
  const { attemptedAttachments, reviewAttachments, retainedAttachmentsSeen } =
    input;
  for (const [key, previous] of attemptedAttachments) {
    if (previous.auxiliaryTabId !== auxiliaryTabId) continue;
    // On the next step a site can swap the PDF control for a Word control.
    // Keep the previous receipt until observation verifies the replacement.
    // Separate controls visible together can still request both files.
    const replacedResumeOnAnotherStep =
      previous.screen !== screen &&
      previous.frame === frame &&
      resumeDocumentReference(entry.documentId) &&
      resumeDocumentReference(previous.entry.documentId);
    if (
      (previous.observedWithoutControl || replacedResumeOnAnotherStep) &&
      origin &&
      previous.origin === origin &&
      takesPlaceOf(input, previous.entry)
    ) {
      if (sameFileName(previous.entry, entry)) {
        attemptedAttachments.delete(key);
        reviewAttachments.delete(key);
        retainedAttachmentsSeen.delete(key);
      } else {
        pending.supersededAttemptKeys.push(key);
        noteReplaced(pending, entry, previous);
      }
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
}

/** Files an earlier run uploaded to this same application. */
function replaceEarlierReceipts(
  input: NewUpload,
  pending: PendingReplacedUpload,
): void {
  const { entry, priorUploadReceipts } = input;
  const origin = input.receiptOrigin ?? input.origin;
  for (const receipt of priorUploadReceipts) {
    if (!origin || receipt.origin !== origin || !takesPlaceOf(input, receipt)) {
      continue;
    }
    if (sameFileName(receipt, entry)) {
      priorUploadReceipts.delete(receipt);
      continue;
    }
    pending.supersededPriorReceipts.push(receipt);
    pending.invalidations.push(
      replacedInvalidation(
        receipt.origin,
        receipt.pageUrl ?? pageUrlFromFieldKey(receipt.fieldKey),
        receipt.field,
        receipt.fileName,
      ),
    );
  }
}
