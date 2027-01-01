import {
  normalizeFormQuestionPrompt,
  normalizedPostingScopeSegments,
} from "@nestor/contracts";
import { screenKey } from "../form-state/form-replay";
import { questionPrompt } from "../form-state/question-text";
import type { PriorUploadReceipt } from "../types";
import {
  type TrackedAttemptedAttachment,
  headingSignatureOf,
  sameNonEmptyPrompt,
  pageUrlFromFieldKey,
} from "./tracked-attachment";
import { isRejectedInObservationUploads } from "./upload-invalidations";
import { sanitizeUploadPageUrl } from "../tabs/tab-upload-state";
import { isFileNameVisiblyPresentOnForm } from "./files-on-page";
import { observedAttachmentLifecycle } from "./upload-state";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";

/**
 * True when a cross-attempt receipt belongs to the same origin AND, whenever a
 * non-root upload path was recorded, to the same posting/application path (or
 * a child step under it). Fails closed when `receipt.origin` is missing.
 */
function matchesPriorUploadScope(
  receipt: Pick<PriorUploadReceipt, "origin" | "pageUrl" | "fieldKey">,
  observation: Pick<ApplyFormObservation, "origin" | "url">,
): boolean {
  if (!observation.origin || !receipt.origin) return false;
  if (receipt.origin !== observation.origin) return false;
  const receiptUrl = receipt.pageUrl ?? pageUrlFromFieldKey(receipt.fieldKey);
  if (!receiptUrl) return true;
  let receiptParsed: URL;
  let observationParsed: URL;
  try {
    receiptParsed = new URL(receiptUrl);
    if (!observation.url) return false;
    observationParsed = new URL(observation.url);
  } catch {
    return false;
  }
  if (receiptParsed.origin !== observationParsed.origin) return false;
  const receiptRawSegments = receiptParsed.pathname
    .toLowerCase()
    .split("/")
    .filter(Boolean);
  if (receiptRawSegments.length === 0) return true;
  const receiptScope = normalizedPostingScopeSegments(receiptParsed.pathname);
  const observationScope = normalizedPostingScopeSegments(
    observationParsed.pathname,
  );
  if (observationScope.length === 0) return false;
  const shorter =
    receiptScope.length <= observationScope.length
      ? receiptScope
      : observationScope;
  const longer =
    receiptScope.length <= observationScope.length
      ? observationScope
      : receiptScope;
  if (shorter.length === 1) {
    return (
      receiptScope.length === observationScope.length &&
      receiptScope[0] === observationScope[0]
    );
  }
  return shorter.every((segment, index) => longer[index] === segment);
}

/**
 * Match persisted cross-attempt upload receipts on the same origin and posting
 * scope when the exact uploaded filename is visibly present on the form (even
 * when the site hides or unmounts its file input once a resume is stored).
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
  const { observation, fileControls, fieldKeyFor } = input;
  const { priorUploadReceipts, attemptedAttachments } = input;
  if (!priorUploadReceipts.size || !observation.origin) return;
  for (const receipt of priorUploadReceipts) {
    if (!matchesPriorUploadScope(receipt, observation)) continue;
    const exact = fileControls.find(
      (control) => fieldKeyFor(observation, control) === receipt.fieldKey,
    );
    const named = fileControls.filter((control) =>
      sameNonEmptyPrompt(questionPrompt(control), receipt.field),
    );
    const control = exact ?? (named.length === 1 ? named[0] : undefined);
    if (control) {
      const { state } = observedAttachmentLifecycle(
        observation,
        receipt.fileName,
        control,
      );
      if (state !== "retained") continue;
    } else if (
      !isFileNameVisiblyPresentOnForm(observation, receipt.fileName, {
        allowServerRenamed: true,
      }) ||
      isRejectedInObservationUploads(observation, receipt.fileName)
    ) {
      continue;
    }
    priorUploadReceipts.delete(receipt);
    if (!control && isTrackedAlready(input, receipt)) continue;
    const fieldKey = control
      ? fieldKeyFor(observation, control)
      : keyWithoutField(observation, receipt);
    if (attemptedAttachments.has(fieldKey)) continue;
    attemptedAttachments.set(
      fieldKey,
      attachmentFromReceipt(input, receipt, fieldKey, control),
    );
  }
}

function isTrackedAlready(
  input: Parameters<typeof seedPriorUploadReceipts>[0],
  receipt: PriorUploadReceipt,
): boolean {
  return [...input.attemptedAttachments.values()].some(
    ({ origin, entry }) =>
      origin === input.observation.origin &&
      (entry.fileName.toLowerCase() === receipt.fileName.toLowerCase() ||
        sameNonEmptyPrompt(entry.controlLabel, receipt.field)),
  );
}

function keyWithoutField(
  observation: ApplyFormObservation,
  receipt: PriorUploadReceipt,
): string {
  if (receipt.fieldKey && receipt.fieldKey.split("|").length >= 4) {
    return receipt.fieldKey;
  }
  const slug =
    normalizeFormQuestionPrompt(receipt.field) ||
    receipt.fileName.toLowerCase();
  return `${screenKey(observation)}|prior-upload:${slug}|${receipt.field}`;
}

function attachmentFromReceipt(
  input: Parameters<typeof seedPriorUploadReceipts>[0],
  receipt: PriorUploadReceipt,
  fieldKey: string,
  control: ApplyFormControl | undefined,
): TrackedAttemptedAttachment {
  const { observation } = input;
  const stepHeadingSignature = headingSignatureOf(observation.headings);
  const origin = receipt.origin || observation.origin;
  const pageUrl =
    receipt.pageUrl ??
    pageUrlFromFieldKey(receipt.fieldKey) ??
    sanitizeUploadPageUrl(observation.url);
  return {
    entry: {
      fieldKey,
      fileName: receipt.fileName,
      label: receipt.label,
      controlLabel: receipt.field,
      at: receipt.uploadedAt ?? input.nowIso(),
      retained: true,
      ...(receipt.documentId ? { documentId: receipt.documentId } : {}),
      ...(receipt.savedSha256 ? { savedSha256: receipt.savedSha256 } : {}),
      ...(origin ? { origin } : {}),
    },
    screen: screenKey(observation),
    ...(stepHeadingSignature ? { stepHeadingSignature } : {}),
    origin: observation.origin,
    ...(pageUrl ? { pageUrl } : {}),
    frame: control ? JSON.stringify(control.frame) : "undefined",
    controlKey: control?.fileControlKey,
    ref: control?.ref ?? "",
    ...(control ? {} : { observedWithoutControl: true as const }),
  };
}
