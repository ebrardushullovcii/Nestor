import {
  normalizeFormQuestionPrompt,
  type ApplicationAttemptProgress,
  type ApplicationUploadInvalidation,
} from "@nestor/contracts";
import {
  isFileNameVisiblyPresentOnForm,
  observedAttachmentLifecycle,
} from "./form-facts";
import {
  observedAuxiliaryAttachmentLifecycle,
  sanitizeUploadPageUrl,
  type AuxiliaryAttachmentReceiptMeta,
} from "./auxiliary-tab-attachments";
export { sanitizeUploadPageUrl } from "./auxiliary-tab-attachments";
import { screenKey } from "./form-replay";
import { questionPrompt } from "./policy-executor";
import type {
  ApplyAgentResult,
  ApplyDocument,
  ApplyFormControl,
  ApplyFormObservation,
  PriorUploadReceipt,
} from "./types";

export interface PendingReplacedUpload {
  invalidations: ApplicationUploadInvalidation[];
  supersededAttemptKeys: string[];
  supersededPriorReceipts: PriorUploadReceipt[];
  previousControlAttempt?: TrackedAttemptedAttachment | undefined;
  previousControlWasRetained?: boolean | undefined;
}

export interface TrackedAttemptedAttachment {
  entry: ApplyAgentResult["attachments"][number];
  screen: string;
  origin: string | null;
  pageUrl?: string | undefined;
  /** Durable receipt origin/pageUrl when distinct from the live tab (e.g. private mailbox). */
  receiptOrigin?: string | undefined;
  receiptPageUrl?: string | undefined;
  /** Keep the sanitized control label instead of reading DOM text on private auxiliary tabs. */
  preserveControlLabel?: true;
  /** Set when uploaded inside an auxiliary tab so tab reconciliation stays isolated. */
  auxiliaryTabId?: string | undefined;
  /** Positive non-editable filename mentions present before this auxiliary upload ran. */
  baselineChipCount?: number | undefined;
  /** True once live DOM or control evidence showed this file on the auxiliary tab. */
  sawVisibleEvidence?: boolean | undefined;
  frame: string;
  controlKey: string | undefined;
  ref: string;
  observedWithoutControl?: true;
  pendingReplaced?: PendingReplacedUpload | undefined;
}

export function buildTrackedAttemptedAttachment(input: {
  entry: ApplyAgentResult["attachments"][number];
  screen: string;
  origin: string | null;
  url: string | null | undefined;
  frame: string;
  controlKey: string | undefined;
  ref: string;
  auxiliaryTabId?: string | undefined;
  auxMeta?: AuxiliaryAttachmentReceiptMeta | undefined;
  baselineChipCount?: number | undefined;
  pendingReplaced?: PendingReplacedUpload | undefined;
}): TrackedAttemptedAttachment {
  const { auxMeta, auxiliaryTabId } = input;
  const pageUrl = sanitizeUploadPageUrl(input.url);
  return {
    entry: input.entry,
    screen: input.screen,
    origin: input.origin,
    ...(auxMeta && auxiliaryTabId
      ? {
          ...(auxMeta.receiptOrigin
            ? { receiptOrigin: auxMeta.receiptOrigin }
            : {}),
          ...(auxMeta.receiptPageUrl
            ? { receiptPageUrl: auxMeta.receiptPageUrl }
            : {}),
          ...(auxMeta.preserveControlLabel
            ? { preserveControlLabel: true as const }
            : {}),
          auxiliaryTabId,
          ...(input.baselineChipCount !== undefined
            ? { baselineChipCount: input.baselineChipCount }
            : {}),
        }
      : pageUrl
        ? { pageUrl }
        : {}),
    frame: input.frame,
    controlKey: input.controlKey,
    ref: input.ref,
    ...(input.pendingReplaced ? { pendingReplaced: input.pendingReplaced } : {}),
  };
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

const TRAILING_STEP_SEGMENTS = new Set([
  "apply",
  "application",
  "applymanually",
  "review",
  "submit",
  "form",
  "resume",
  "cv",
  "experience",
  "questions",
  "confirm",
]);

function sameNonEmptyPrompt(
  left: string | undefined,
  right: string | undefined,
): boolean {
  const a = normalizeFormQuestionPrompt(left ?? "");
  const b = normalizeFormQuestionPrompt(right ?? "");
  return a.length > 0 && a === b;
}

function pageUrlFromFieldKey(fieldKey: string | undefined): string | undefined {
  if (!fieldKey) return undefined;
  const first = fieldKey.split("|")[0];
  return sanitizeUploadPageUrl(first);
}

function normalizedPostingScopeSegments(pathname: string): string[] {
  const segments = pathname.toLowerCase().split("/").filter(Boolean);
  while (
    segments.length > 1 &&
    TRAILING_STEP_SEGMENTS.has(segments[segments.length - 1] ?? "")
  ) {
    segments.pop();
  }
  return segments;
}

/**
 * True when a cross-attempt receipt belongs to the same origin AND, whenever a
 * non-root upload path was recorded, to the same posting/application path (or
 * a child step under it). Fails closed when `receipt.origin` is missing.
 */
export function matchesPriorUploadScope(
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

function invalidationKey(origin: string, fileName: string): string {
  return `${origin}|${fileName.toLowerCase()}`;
}

function recordInvalidation(
  invalidatedUploads: Map<string, ApplicationUploadInvalidation> | undefined,
  entry: {
    origin: string | null | undefined;
    pageUrl?: string | undefined;
    field?: string | undefined;
    fileName: string;
    reason: ApplicationUploadInvalidation["reason"];
  },
): void {
  if (!invalidatedUploads || !entry.origin) return;
  const fileName = entry.fileName.trim();
  if (!fileName) return;
  const field = entry.field?.trim();
  invalidatedUploads.set(invalidationKey(entry.origin, fileName), {
    origin: entry.origin,
    ...(entry.pageUrl ? { pageUrl: entry.pageUrl } : {}),
    ...(field ? { field } : {}),
    fileName,
    reason: entry.reason,
  });
}

function clearInvalidation(
  invalidatedUploads: Map<string, ApplicationUploadInvalidation> | undefined,
  origin: string | null | undefined,
  fileName: string,
): void {
  if (!invalidatedUploads || !origin) return;
  invalidatedUploads.delete(invalidationKey(origin, fileName));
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

function isPriorFileStillKeptAfterReplacementRejection(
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
  return isFileNameVisiblyPresentOnForm(observation, prevFileName);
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
  const currentPageUrl = sanitizeUploadPageUrl(observation.url);
  for (const receipt of priorUploadReceipts) {
    if (!matchesPriorUploadScope(receipt, observation)) continue;
    const exact = fileControls.find(
      (control) => fieldKeyFor(observation, control) === receipt.fieldKey,
    );
    const named = fileControls.filter((control) =>
      sameNonEmptyPrompt(questionPrompt(control), receipt.field),
    );
    const control = exact ?? (named.length === 1 ? named[0] : undefined);
    const receiptPageUrl =
      receipt.pageUrl ??
      pageUrlFromFieldKey(receipt.fieldKey) ??
      currentPageUrl;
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
        ...(receiptPageUrl ? { pageUrl: receiptPageUrl } : {}),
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
          sameNonEmptyPrompt(attempt.entry.controlLabel, receipt.field)),
    );
    priorUploadReceipts.delete(receipt);
    if (alreadyTracked) continue;
    const slug =
      normalizeFormQuestionPrompt(receipt.field) ||
      receipt.fileName.toLowerCase();
    const fieldKey =
      receipt.fieldKey && receipt.fieldKey.split("|").length >= 4
        ? receipt.fieldKey
        : `${screen}|prior-upload:${slug}|${receipt.field}`;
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
      ...(receiptPageUrl ? { pageUrl: receiptPageUrl } : {}),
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
 * steps where the file input unmounts. They are removed on explicit rejection
 * (including post-unmount HTTP 4xx/5xx rejections), replacement by another
 * file, or confirmed removal/reset.
 */
export function reconcileTrackedAttachments(input: {
  observation: ApplyFormObservation;
  sendingFormActive: boolean;
  activeTabId?: string | undefined;
  fieldKeyFor: (
    observation: ApplyFormObservation,
    control: ApplyFormControl,
  ) => string;
  attemptedAttachments: Map<string, TrackedAttemptedAttachment>;
  reviewAttachments: Map<string, ApplyAgentResult["attachments"][number]>;
  retainedAttachmentsSeen: Map<string, RetainedAttachmentSeen>;
  screenUploadStatuses: Map<string, LiveUploadStatus[]>;
  uploadResets: RetainedAttachmentSeen[];
  priorUploadReceipts?: Set<PriorUploadReceipt>;
  invalidatedUploads?: Map<string, ApplicationUploadInvalidation>;
}): void {
  const {
    observation,
    sendingFormActive,
    activeTabId,
    fieldKeyFor,
    attemptedAttachments,
    reviewAttachments,
    retainedAttachmentsSeen,
    screenUploadStatuses,
    uploadResets,
    priorUploadReceipts,
    invalidatedUploads,
  } = input;
  const current = screenKey(observation);
  const fileControls = observation.controls.filter(
    (control) => control.kind === "file",
  );
  const fields = new Map(
    fileControls.map((control) => [fieldKeyFor(observation, control), control]),
  );
  const liveStatuses: LiveUploadStatus[] = [];

  for (const [key, attempt] of [...attemptedAttachments]) {
    if (
      (attempt.auxiliaryTabId ?? undefined) !== activeTabId ||
      (sendingFormActive &&
        !reviewAttachments.has(key) &&
        !retainedAttachmentsSeen.has(key))
    ) {
      continue;
    }
    if (activeTabId !== undefined) {
      if (attempt.origin !== observation.origin) {
        if (!sendingFormActive) {
          attemptedAttachments.delete(key);
          reviewAttachments.delete(key);
          retainedAttachmentsSeen.delete(key);
        }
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
      const field =
        sameRef ??
        fields.get(key) ??
        (sameSlot.length === 1 ? sameSlot[0] : undefined);
      const lifecycle = observedAuxiliaryAttachmentLifecycle(
        observation,
        attempt,
        field,
      );
      if (lifecycle.state !== "retained") {
        const confirmedBefore =
          reviewAttachments.get(key)?.fileName.toLowerCase() ===
          attempt.entry.fileName.toLowerCase();
        const keepConfirmedInControl =
          confirmedBefore &&
          lifecycle.state !== "rejected" &&
          lifecycle.presentInControl;
        if (!keepConfirmedInControl) {
          reviewAttachments.delete(key);
          retainedAttachmentsSeen.delete(key);
          if (
            lifecycle.state === "rejected" ||
            (!lifecycle.presentInControl &&
              (attempt.sawVisibleEvidence || !currentScreen))
          ) {
            attemptedAttachments.delete(key);
          }
        }
        continue;
      }
      const label =
        !attempt.preserveControlLabel && field && questionPrompt(field);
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
      attempt.pendingReplaced = undefined;
      continue;
    }
    if (attempt.origin !== observation.origin) {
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
            sameNonEmptyPrompt(
              questionPrompt(control),
              attempt.entry.controlLabel,
            ) && !attemptedAttachments.has(fieldKeyFor(observation, control)),
        )
      : [];
    const field =
      sameRef ??
      fields.get(key) ??
      (sameSlot.length === 1 ? sameSlot[0] : undefined) ??
      (sameNamed.length === 1 ? sameNamed[0] : undefined);
    const durableOrigin = attempt.preserveControlLabel
      ? attempt.receiptOrigin
      : (attempt.receiptOrigin ?? attempt.origin);
    const attemptPageUrl = attempt.preserveControlLabel
      ? attempt.receiptPageUrl
      : (attempt.receiptPageUrl ??
        attempt.pageUrl ??
        pageUrlFromFieldKey(attempt.entry.fieldKey));

    if (attempt.observedWithoutControl && !field) {
      if (isRejectedInObservationUploads(observation, attempt.entry.fileName)) {
        if (currentScreen) {
          liveStatuses.push({
            field: attempt.entry.controlLabel,
            fileName: attempt.entry.fileName,
            status: "rejected",
          });
        }
        retainedAttachmentsSeen.delete(key);
        reviewAttachments.delete(key);
        recordInvalidation(invalidatedUploads, {
          origin: durableOrigin,
          pageUrl: attemptPageUrl,
          field: attempt.entry.controlLabel,
          fileName: attempt.entry.fileName,
          reason: "rejected",
        });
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
        clearInvalidation(
          invalidatedUploads,
          durableOrigin,
          attempt.entry.fileName,
        );
      } else {
        if (retainedAttachmentsSeen.has(key)) {
          const removed = retainedAttachmentsSeen.get(key)!;
          uploadResets.push({
            screen: current,
            field: removed.field || attempt.entry.controlLabel,
            fileName: removed.fileName,
          });
          retainedAttachmentsSeen.delete(key);
          recordInvalidation(invalidatedUploads, {
            origin: durableOrigin,
            pageUrl: attemptPageUrl,
            field: removed.field || attempt.entry.controlLabel,
            fileName: removed.fileName,
            reason: "removed",
          });
        }
        reviewAttachments.delete(key);
      }
      continue;
    }

    const restorePreviousIfKept = (
      pending: PendingReplacedUpload | undefined,
      controlForCheck: ApplyFormControl | undefined,
    ): boolean => {
      const prev = pending?.previousControlAttempt;
      if (!prev || !pending?.previousControlWasRetained) return false;
      if (
        !isPriorFileStillKeptAfterReplacementRejection(
          observation,
          prev.entry.fileName,
          controlForCheck,
        )
      ) {
        return false;
      }
      attemptedAttachments.set(key, prev);
      reviewAttachments.set(key, prev.entry);
      retainedAttachmentsSeen.set(key, {
        screen: current,
        field: prev.entry.controlLabel || prev.entry.fileName,
        fileName: prev.entry.fileName,
      });
      return true;
    };

    const lifecycle = observedAttachmentLifecycle(
      observation,
      attempt.entry.fileName,
      field,
    );
    if (!field && lifecycle.state === "rejected") {
      if (currentScreen) {
        liveStatuses.push({
          field: attempt.entry.controlLabel,
          fileName: attempt.entry.fileName,
          status: "rejected",
          ...(lifecycle.error ? { error: lifecycle.error } : {}),
        });
      }
      const pending = attempt.pendingReplaced;
      attempt.pendingReplaced = undefined;
      retainedAttachmentsSeen.delete(key);
      reviewAttachments.delete(key);
      recordInvalidation(invalidatedUploads, {
        origin: durableOrigin,
        pageUrl: attemptPageUrl,
        field: attempt.entry.controlLabel,
        fileName: attempt.entry.fileName,
        reason: "rejected",
      });
      restorePreviousIfKept(pending, undefined);
      continue;
    }
    if (field && lifecycle.state !== "retained") {
      const fieldLabel = attempt.preserveControlLabel
        ? attempt.entry.controlLabel
        : attempt.entry.controlLabel || questionPrompt(field);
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
      let restoredPrevious = false;
      if (!lifecycle.presentInControl && retainedAttachmentsSeen.has(key)) {
        const removed = retainedAttachmentsSeen.get(key)!;
        uploadResets.push({
          screen: current,
          field: removed.field || fieldLabel,
          fileName: removed.fileName,
        });
        retainedAttachmentsSeen.delete(key);
        if (lifecycle.state === "rejected") {
          attempt.pendingReplaced = undefined;
        }
        recordInvalidation(invalidatedUploads, {
          origin: durableOrigin,
          pageUrl: attemptPageUrl,
          field: removed.field || fieldLabel,
          fileName: removed.fileName,
          reason: lifecycle.state === "rejected" ? "rejected" : "removed",
        });
      } else if (lifecycle.state === "rejected") {
        const pending = attempt.pendingReplaced;
        attempt.pendingReplaced = undefined;
        recordInvalidation(invalidatedUploads, {
          origin: durableOrigin,
          pageUrl: attemptPageUrl,
          field: fieldLabel,
          fileName: attempt.entry.fileName,
          reason: "rejected",
        });
        restoredPrevious = restorePreviousIfKept(pending, field);
      }
      if (!keepConfirmedInControl && !restoredPrevious) {
        reviewAttachments.delete(key);
      }
      continue;
    }
    if (!currentScreen || lifecycle.state !== "retained") continue;
    const label = !attempt.preserveControlLabel && field && questionPrompt(field);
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
    if (attempt.pendingReplaced) {
      for (const supersededKey of attempt.pendingReplaced
        .supersededAttemptKeys) {
        if (supersededKey === key) continue;
        attemptedAttachments.delete(supersededKey);
        reviewAttachments.delete(supersededKey);
        retainedAttachmentsSeen.delete(supersededKey);
      }
      if (priorUploadReceipts) {
        for (const supersededReceipt of attempt.pendingReplaced
          .supersededPriorReceipts) {
          priorUploadReceipts.delete(supersededReceipt);
        }
      }
      for (const inv of attempt.pendingReplaced.invalidations) {
        recordInvalidation(invalidatedUploads, inv);
      }
      attempt.pendingReplaced = undefined;
    }
    clearInvalidation(
      invalidatedUploads,
      durableOrigin,
      attempt.entry.fileName,
    );
  }

  if (!activeTabId) {
    if (liveStatuses.length) screenUploadStatuses.set(current, liveStatuses);
    else screenUploadStatuses.delete(current);
  }
}

/**
 * Prepare superseded attachment cleanup when a new upload targets a slot.
 * Durable `"replaced"` invalidations and removal of different-filename prior
 * receipts are deferred until `reconcileTrackedAttachments` confirms the
 * replacement upload was retained/accepted.
 */
export function clearSupersededAttachmentsOnUpload(input: {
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
}): PendingReplacedUpload | undefined {
  const {
    fieldKey,
    entry,
    screen,
    origin,
    receiptOrigin,
    auxiliaryTabId,
    frame,
    documentCatalog,
    attemptedAttachments,
    reviewAttachments,
    retainedAttachmentsSeen,
    priorUploadReceipts,
  } = input;
  const pendingInvalidations: ApplicationUploadInvalidation[] = [];
  const supersededAttemptKeys: string[] = [];
  const supersededPriorReceipts: PriorUploadReceipt[] = [];

  const existingOnField = attemptedAttachments.get(fieldKey);
  let previousControlAttempt: TrackedAttemptedAttachment | undefined;
  let previousControlWasRetained = false;
  if (
    existingOnField &&
    (existingOnField.entry.fileName.toLowerCase() !==
      entry.fileName.toLowerCase() ||
      existingOnField.entry.documentId !== entry.documentId ||
      existingOnField.entry.savedSha256 !== entry.savedSha256)
  ) {
    previousControlAttempt = existingOnField;
    previousControlWasRetained =
      reviewAttachments.has(fieldKey) || retainedAttachmentsSeen.has(fieldKey);
    reviewAttachments.delete(fieldKey);
    retainedAttachmentsSeen.delete(fieldKey);
    const existingOrigin = existingOnField.preserveControlLabel
      ? existingOnField.receiptOrigin
      : (existingOnField.receiptOrigin ?? existingOnField.origin);
    if (
      existingOrigin &&
      existingOnField.entry.fileName.toLowerCase() !==
        entry.fileName.toLowerCase()
    ) {
      const pageUrl = existingOnField.preserveControlLabel
        ? existingOnField.receiptPageUrl
        : (existingOnField.receiptPageUrl ??
          existingOnField.pageUrl ??
          pageUrlFromFieldKey(existingOnField.entry.fieldKey));
      const field = existingOnField.entry.controlLabel.trim();
      pendingInvalidations.push({
        origin: existingOrigin,
        ...(pageUrl ? { pageUrl } : {}),
        ...(field ? { field } : {}),
        fileName: existingOnField.entry.fileName,
        reason: "replaced",
      });
    }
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
    sameNonEmptyPrompt(prior.controlLabel ?? prior.field, entry.controlLabel) ||
    (uploadedDoc?.kind === "resume" &&
      (prior.documentId?.startsWith("document_resume_") ||
        prior.documentId === entry.documentId ||
        documentCatalog.some(
          (doc) => doc.id === prior.documentId && doc.kind === "resume",
        )));

  for (const [key, previous] of attemptedAttachments) {
    if ((previous.auxiliaryTabId ?? undefined) !== auxiliaryTabId) continue;
    if (
      previous.observedWithoutControl &&
      origin &&
      previous.origin === origin &&
      supersedesPrior(previous.entry)
    ) {
      if (
        previous.entry.fileName.toLowerCase() === entry.fileName.toLowerCase()
      ) {
        attemptedAttachments.delete(key);
        reviewAttachments.delete(key);
        retainedAttachmentsSeen.delete(key);
      } else {
        supersededAttemptKeys.push(key);
        const previousOrigin = previous.preserveControlLabel
          ? previous.receiptOrigin
          : (previous.receiptOrigin ?? previous.origin);
        if (previousOrigin) {
          const pageUrl = previous.preserveControlLabel
            ? previous.receiptPageUrl
            : (previous.receiptPageUrl ??
              previous.pageUrl ??
              pageUrlFromFieldKey(previous.entry.fieldKey));
          const field = previous.entry.controlLabel.trim();
          pendingInvalidations.push({
            origin: previousOrigin,
            ...(pageUrl ? { pageUrl } : {}),
            ...(field ? { field } : {}),
            fileName: previous.entry.fileName,
            reason: "replaced",
          });
        }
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
  if (!auxiliaryTabId) {
    const priorOrigin = receiptOrigin ?? origin;
    for (const receipt of priorUploadReceipts) {
      if (priorOrigin && receipt.origin === priorOrigin && supersedesPrior(receipt)) {
        if (receipt.fileName.toLowerCase() === entry.fileName.toLowerCase()) {
          priorUploadReceipts.delete(receipt);
        } else {
          supersededPriorReceipts.push(receipt);
          const pageUrl =
            receipt.pageUrl ?? pageUrlFromFieldKey(receipt.fieldKey);
          const field = receipt.field.trim();
          pendingInvalidations.push({
            origin: receipt.origin,
            ...(pageUrl ? { pageUrl } : {}),
            ...(field ? { field } : {}),
            fileName: receipt.fileName,
            reason: "replaced",
          });
        }
      }
    }
  }
  if (
    !pendingInvalidations.length &&
    !supersededAttemptKeys.length &&
    !supersededPriorReceipts.length &&
    !previousControlAttempt
  ) {
    return undefined;
  }
  return {
    invalidations: pendingInvalidations,
    supersededAttemptKeys,
    supersededPriorReceipts,
    ...(previousControlAttempt
      ? { previousControlAttempt, previousControlWasRetained }
      : {}),
  };
}

/**
 * Serialize `reviewAttachments` into `ApplicationAttemptProgress["uploadedFiles"]`,
 * preserving each upload's own verified origin/pageUrl whenever the primary
 * page has navigated away from where that file was uploaded.
 */
export function serializeProgressUploadedFiles(input: {
  reviewAttachments: ReadonlyMap<
    string,
    ApplyAgentResult["attachments"][number]
  >;
  attemptedAttachments: ReadonlyMap<string, TrackedAttemptedAttachment>;
  currentPageUrl: string;
}): ApplicationAttemptProgress["uploadedFiles"] {
  const { reviewAttachments, attemptedAttachments, currentPageUrl } = input;
  const currentOrigin = (() => {
    try {
      return new URL(currentPageUrl).origin;
    } catch {
      return undefined;
    }
  })();
  const files: ApplicationAttemptProgress["uploadedFiles"] = [];
  for (const [key, entry] of reviewAttachments) {
    const tracked = attemptedAttachments.get(key);
    const uploadPageUrl = tracked?.preserveControlLabel
      ? tracked.receiptPageUrl
      : (tracked?.receiptPageUrl ??
        tracked?.pageUrl ??
        pageUrlFromFieldKey(entry.fieldKey));
    const uploadOrigin = tracked?.preserveControlLabel
      ? tracked.receiptOrigin
      : (tracked?.receiptOrigin ??
        tracked?.origin ??
        (uploadPageUrl
          ? (() => {
              try {
                return new URL(uploadPageUrl).origin;
              } catch {
                return undefined;
              }
            })()
          : undefined));
    const includeLocation = Boolean(
      (uploadPageUrl && uploadPageUrl !== currentPageUrl) ||
      (uploadOrigin && uploadOrigin !== currentOrigin),
    );
    files.push({
      field: entry.controlLabel,
      fileName: entry.fileName,
      ...(entry.documentId === undefined
        ? {}
        : { documentId: entry.documentId }),
      ...(includeLocation && uploadOrigin ? { origin: uploadOrigin } : {}),
      ...(includeLocation && uploadPageUrl ? { pageUrl: uploadPageUrl } : {}),
    });
  }
  return files;
}
