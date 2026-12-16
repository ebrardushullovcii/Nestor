import {
  normalizeFormQuestionPrompt,
  normalizedPostingScopeSegments,
  resumeDocumentReference,
  type ApplicationAttemptProgress,
  type ApplicationUploadInvalidation,
} from "@nestor/contracts";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import {
  countPositiveNonEditableFileMentions,
  holdsAnswer,
  isFileNameVisiblyPresentOnForm,
  observedAttachmentLifecycle,
  textShowsFileNamePositively,
  type PositiveFileMentionCounts,
  type SameNameReplacementBaseline,
} from "./form-facts";
import {
  isSameAuxiliaryApplicationRoute,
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

export interface DeferredUploadInvalidation {
  origin: string | null | undefined;
  pageUrl?: string | undefined;
  field?: string | undefined;
  fileName: string;
  reason: ApplicationUploadInvalidation["reason"];
}

export interface TrackedAttemptedAttachment {
  entry: ApplyAgentResult["attachments"][number];
  screen: string;
  origin: string | null;
  pageUrl?: string | undefined;
  /** Sanitized live URL preserving posting query IDs for same-posting comparison. */
  routeUrl?: string | undefined;
  /** Durable receipt origin/pageUrl when distinct from the live tab (e.g. private mailbox). */
  receiptOrigin?: string | undefined;
  receiptPageUrl?: string | undefined;
  /** Keep the sanitized control label instead of reading DOM text on private auxiliary tabs. */
  preserveControlLabel?: true;
  /** True when the auxiliary tab belongs to a private mailbox (never treated as an employer ATS wizard). */
  privateMailbox?: true;
  /** Raw DOM control label on a non-private auxiliary tab (in-memory only for own_browser handoff). */
  nativeControlLabel?: string | undefined;
  /** Raw DOM field key on a non-private auxiliary tab (in-memory only for form/frame scoping). */
  nativeFieldKey?: string | undefined;
  /** Sanitized live tab URL path for same-URL comparison on auxiliary tabs (in-memory only). */
  tabPageUrl?: string | undefined;
  /** Sanitized live tab URL preserving posting query IDs for route comparison (in-memory only). */
  tabRouteUrl?: string | undefined;
  /** Set when uploaded inside an auxiliary tab so tab reconciliation stays isolated. */
  auxiliaryTabId?: string | undefined;
  /** Positive non-editable filename mentions present before this upload ran. */
  baselineChipCount?: number | undefined;
  /** Per-surface positive non-editable filename mentions present before this upload ran. */
  baselineChipCounts?: PositiveFileMentionCounts | undefined;
  /** True once live DOM or control evidence showed this file on this screen. */
  sawVisibleEvidence?: boolean | undefined;
  /** Normalized visible headings on the step where the file was uploaded or confirmed. */
  stepHeadingSignature?: string | undefined;
  /** Baseline captured when replacing an already-retained file of the same name. */
  sameNameReplacementBaseline?: SameNameReplacementBaseline | undefined;
  frame: string;
  controlKey: string | undefined;
  ref: string;
  observedWithoutControl?: true;
  pendingReplaced?: PendingReplacedUpload | undefined;
  /**
   * Real removal/rejection observed while a send was active; held off
   * `invalidatedUploads` unless the send is explicitly recorded as failed.
   */
  deferredPostSendInvalidation?: DeferredUploadInvalidation | undefined;
}

export function flushDeferredPostSendInvalidations(params: {
  auxiliaryTabId?: string | undefined;
  attemptedAttachments: Map<string, TrackedAttemptedAttachment>;
  reviewAttachments: Map<string, ApplyAgentResult["attachments"][number]>;
  retainedAttachmentsSeen: Map<string, RetainedAttachmentSeen>;
  uploadResets: RetainedAttachmentSeen[];
  invalidatedUploads: Map<string, ApplicationUploadInvalidation>;
}): void {
  const {
    auxiliaryTabId,
    attemptedAttachments,
    reviewAttachments,
    retainedAttachmentsSeen,
    uploadResets,
    invalidatedUploads,
  } = params;
  for (const [key, attempt] of attemptedAttachments) {
    const matchesTab = auxiliaryTabId
      ? attempt.auxiliaryTabId === auxiliaryTabId
      : !attempt.auxiliaryTabId;
    if (!matchesTab || !attempt.deferredPostSendInvalidation) continue;
    const deferred = attempt.deferredPostSendInvalidation;
    attempt.deferredPostSendInvalidation = undefined;
    if (retainedAttachmentsSeen.has(key)) {
      const removed = retainedAttachmentsSeen.get(key)!;
      uploadResets.push({
        screen: removed.screen,
        field: removed.field || deferred.field || attempt.entry.controlLabel,
        fileName: removed.fileName,
      });
      retainedAttachmentsSeen.delete(key);
    }
    reviewAttachments.delete(key);
    recordInvalidation(invalidatedUploads, deferred);
  }
}

export function clearDeferredPostSendInvalidations(params: {
  auxiliaryTabId?: string | undefined;
  attemptedAttachments: Map<string, TrackedAttemptedAttachment>;
}): void {
  const { auxiliaryTabId, attemptedAttachments } = params;
  for (const attempt of attemptedAttachments.values()) {
    const matchesTab = auxiliaryTabId
      ? attempt.auxiliaryTabId === auxiliaryTabId
      : !attempt.auxiliaryTabId;
    if (matchesTab) {
      attempt.deferredPostSendInvalidation = undefined;
    }
  }
}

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

export function headingSignatureOf(
  headings: readonly { text: string }[] | undefined,
): string {
  if (!headings?.length) return "";
  return headings
    .map((heading) => heading.text.replace(/\s+/gu, " ").trim().toLowerCase())
    .filter(Boolean)
    .join(" | ");
}

export function buildTrackedAttemptedAttachment(input: {
  entry: ApplyAgentResult["attachments"][number];
  screen: string;
  headings?: readonly { text: string }[] | undefined;
  origin: string | null;
  url: string | null | undefined;
  frame: string;
  controlKey: string | undefined;
  ref: string;
  auxiliaryTabId?: string | undefined;
  auxMeta?: AuxiliaryAttachmentReceiptMeta | undefined;
  privateMailbox?: boolean | undefined;
  nativeControlLabel?: string | undefined;
  nativeFieldKey?: string | undefined;
  baselineChipCount?: number | undefined;
  baselineChipCounts?: PositiveFileMentionCounts | undefined;
  sameNameReplacementBaseline?: SameNameReplacementBaseline | undefined;
  pendingReplaced?: PendingReplacedUpload | undefined;
}): TrackedAttemptedAttachment {
  const { auxMeta, auxiliaryTabId } = input;
  const pageUrl = sanitizeUploadPageUrl(input.url);
  const routeUrl = sanitizeRecordedUrl(input.url) ?? undefined;
  const stepHeadingSignature = headingSignatureOf(input.headings);
  return {
    entry: input.entry,
    screen: input.screen,
    ...(stepHeadingSignature ? { stepHeadingSignature } : {}),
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
          ...(input.privateMailbox ? { privateMailbox: true as const } : {}),
          ...(!input.privateMailbox && input.nativeControlLabel
            ? { nativeControlLabel: input.nativeControlLabel }
            : {}),
          ...(!input.privateMailbox && input.nativeFieldKey
            ? { nativeFieldKey: input.nativeFieldKey }
            : {}),
          ...(pageUrl ? { tabPageUrl: pageUrl } : {}),
          ...(!input.privateMailbox && routeUrl
            ? { tabRouteUrl: routeUrl }
            : {}),
          auxiliaryTabId,
        }
      : {
          ...(pageUrl ? { pageUrl } : {}),
          ...(routeUrl ? { routeUrl } : {}),
        }),
    ...(input.baselineChipCount !== undefined
      ? { baselineChipCount: input.baselineChipCount }
      : {}),
    ...(input.baselineChipCounts !== undefined
      ? { baselineChipCounts: input.baselineChipCounts }
      : {}),
    ...(input.sameNameReplacementBaseline
      ? { sameNameReplacementBaseline: input.sameNameReplacementBaseline }
      : {}),
    frame: input.frame,
    controlKey: input.controlKey,
    ref: input.ref,
    ...(input.pendingReplaced
      ? { pendingReplaced: input.pendingReplaced }
      : {}),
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
  return isFileNameVisiblyPresentOnForm(observation, prevFileName, {
    allowServerRenamed: true,
  });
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
      const stepHeadingSignature = headingSignatureOf(observation.headings);
      attemptedAttachments.set(fieldKey, {
        entry: {
          fieldKey,
          fileName: receipt.fileName,
          label: receipt.label,
          controlLabel: receipt.field,
          at: receipt.uploadedAt ?? nowIso(),
          retained: true,
          ...(receipt.documentId ? { documentId: receipt.documentId } : {}),
          ...(receipt.savedSha256 ? { savedSha256: receipt.savedSha256 } : {}),
          ...(receipt.origin
            ? { origin: receipt.origin }
            : observation.origin
              ? { origin: observation.origin }
              : {}),
        },
        screen,
        ...(stepHeadingSignature ? { stepHeadingSignature } : {}),
        origin: observation.origin,
        ...(receiptPageUrl ? { pageUrl: receiptPageUrl } : {}),
        frame: JSON.stringify(control.frame),
        controlKey: control.fileControlKey,
        ref: control.ref,
      });
      continue;
    }
    if (
      !isFileNameVisiblyPresentOnForm(observation, receipt.fileName, {
        allowServerRenamed: true,
      })
    ) {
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
    const stepHeadingSignature = headingSignatureOf(observation.headings);
    attemptedAttachments.set(fieldKey, {
      entry: {
        fieldKey,
        fileName: receipt.fileName,
        label: receipt.label,
        controlLabel: receipt.field,
        at: receipt.uploadedAt ?? nowIso(),
        retained: true,
        ...(receipt.documentId ? { documentId: receipt.documentId } : {}),
        ...(receipt.savedSha256 ? { savedSha256: receipt.savedSha256 } : {}),
        ...(receipt.origin
          ? { origin: receipt.origin }
          : observation.origin
            ? { origin: observation.origin }
            : {}),
      },
      screen,
      ...(stepHeadingSignature ? { stepHeadingSignature } : {}),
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
  /**
   * Field keys from the matching waiting send intent's pre-press attachment
   * snapshot when the current primary observation matches that intent's bound
   * verification form (`observedVerificationForm`).
   */
  preservedVerificationFieldKeys?: ReadonlySet<string>;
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
  onAuxiliaryAttachmentInvalidated?: (
    tabId: string,
    key: string,
    attempt: TrackedAttemptedAttachment,
  ) => void;
}): void {
  const {
    observation,
    sendingFormActive,
    preservedVerificationFieldKeys,
    activeTabId,
    fieldKeyFor,
    attemptedAttachments,
    reviewAttachments,
    retainedAttachmentsSeen,
    screenUploadStatuses,
    uploadResets,
    priorUploadReceipts,
    invalidatedUploads,
    onAuxiliaryAttachmentInvalidated,
  } = input;
  const current = screenKey(observation);
  const currentHeadingSignature = headingSignatureOf(observation.headings);
  const fileControls = observation.controls.filter(
    (control) => control.kind === "file",
  );
  const fields = new Map(
    fileControls.map((control) => [fieldKeyFor(observation, control), control]),
  );
  const liveStatuses: LiveUploadStatus[] = [];

  const resolvePrimaryField = (
    key: string,
    attempt: TrackedAttemptedAttachment,
    currentScreen: boolean,
  ): ApplyFormControl | undefined => {
    const sameRef =
      currentScreen && attempt.ref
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
    const direct =
      sameRef ??
      fields.get(key) ??
      (sameSlot.length === 1 ? sameSlot[0] : undefined) ??
      (sameNamed.length === 1 ? sameNamed[0] : undefined);
    if (direct) return direct;
    // A multi-step wizard on the same URL (e.g. Step 1 "Autofill with Resume"
    // followed by Step 3 "Resume/CV") can mount a distinct file control that
    // visibly displays the uploaded file. Bind only when uniquely matched and
    // not owned by another tracked attachment.
    const lowerName = attempt.entry.fileName.toLowerCase();
    const otherOwnedKeys = new Set<string>();
    const otherOwnedControlKeys = new Set<string>();
    for (const [otherKey, other] of attemptedAttachments) {
      if (otherKey === key || other.auxiliaryTabId !== undefined) continue;
      otherOwnedKeys.add(otherKey);
      if (other.controlKey) otherOwnedControlKeys.add(other.controlKey);
    }
    const showingSameFile = fileControls.filter((control) => {
      const controlFieldKey = fieldKeyFor(observation, control);
      if (
        otherOwnedKeys.has(controlFieldKey) ||
        (control.fileControlKey &&
          otherOwnedControlKeys.has(control.fileControlKey))
      ) {
        return false;
      }
      const upload = control.upload;
      if (!upload || upload.error || upload.ariaInvalid) return false;
      return Boolean(
        upload.fileName?.toLowerCase() === lowerName ||
        upload.inputFiles?.some(
          (file) => file.name.toLowerCase() === lowerName,
        ) ||
        textShowsFileNamePositively(
          `${upload.described}\n${upload.nearby}`,
          attempt.entry.fileName,
          {
            allowTruncated: true,
            allowServerRenamed: true,
            excludeInProgress: true,
          },
        ),
      );
    });
    return showingSameFile.length === 1 ? showingSameFile[0] : undefined;
  };

  // Allocate page-wide visible attachment chips 1-to-1 per filename on the
  // current primary screen so one chip can never confirm multiple slots, and
  // ambiguous multi-slot single-chip cases stay unconfirmed.
  const pageWideChipAllowed = new Set<string>();
  if (activeTabId === undefined) {
    const byFileName = new Map<
      string,
      Array<{ key: string; attempt: TrackedAttemptedAttachment }>
    >();
    for (const [key, attempt] of attemptedAttachments) {
      const samePostingForChip =
        attempt.screen === current ||
        Boolean(
          (attempt.routeUrl || attempt.pageUrl) &&
          isSameAuxiliaryApplicationRoute(
            attempt.routeUrl ?? attempt.pageUrl,
            observation.url,
          ),
        );
      if (
        attempt.auxiliaryTabId !== undefined ||
        attempt.observedWithoutControl ||
        attempt.origin !== observation.origin ||
        !samePostingForChip
      ) {
        continue;
      }
      if (
        sendingFormActive &&
        !reviewAttachments.has(key) &&
        !retainedAttachmentsSeen.has(key)
      ) {
        continue;
      }
      const lower = attempt.entry.fileName.toLowerCase();
      const group = byFileName.get(lower) ?? [];
      group.push({ key, attempt });
      byFileName.set(lower, group);
    }
    for (const [, group] of byFileName) {
      const first = group[0];
      if (!first) continue;
      const sampleName = first.attempt.entry.fileName;
      const totalChips = countPositiveNonEditableFileMentions(
        observation,
        sampleName,
        { allowTruncated: true, allowServerRenamed: true },
      );
      let directVisibleChips = 0;
      const alreadyVisible: string[] = [];
      const newClaimants: string[] = [];
      for (const { key, attempt } of group) {
        const field = resolvePrimaryField(key, attempt, true);
        const lifecycle = observedAttachmentLifecycle(
          observation,
          attempt.entry.fileName,
          field,
          attempt.sameNameReplacementBaseline
            ? {
                sameNameReplacementBaseline:
                  attempt.sameNameReplacementBaseline,
              }
            : undefined,
        );
        const fieldReplacedByOther = Boolean(
          field?.upload &&
          ((field.upload.fileName &&
            field.upload.fileName.toLowerCase() !==
              attempt.entry.fileName.toLowerCase()) ||
            (field.upload.inputFiles?.length &&
              !field.upload.inputFiles.some(
                (file) =>
                  file.name.toLowerCase() ===
                  attempt.entry.fileName.toLowerCase(),
              ))),
        );
        if (lifecycle.state === "retained") {
          const upload = field?.upload;
          if (
            upload &&
            textShowsFileNamePositively(
              `${upload.described}\n${upload.nearby}`,
              attempt.entry.fileName,
              {
                allowTruncated: true,
                allowServerRenamed: true,
                excludeInProgress: true,
              },
            )
          ) {
            directVisibleChips += 1;
          }
          continue;
        }
        if (
          lifecycle.state === "rejected" ||
          lifecycle.uploadStatus === "pending" ||
          fieldReplacedByOther ||
          totalChips <= (attempt.baselineChipCount ?? 0)
        ) {
          continue;
        }
        if (attempt.sawVisibleEvidence) {
          alreadyVisible.push(key);
        } else {
          newClaimants.push(key);
        }
      }
      const remainingAfterDirect = Math.max(0, totalChips - directVisibleChips);
      let remainingForNew = remainingAfterDirect;
      if (alreadyVisible.length > 0) {
        if (remainingAfterDirect >= alreadyVisible.length) {
          for (const key of alreadyVisible) pageWideChipAllowed.add(key);
          remainingForNew = remainingAfterDirect - alreadyVisible.length;
        } else {
          remainingForNew = 0;
        }
      }
      if (newClaimants.length > 0 && newClaimants.length <= remainingForNew) {
        for (const key of newClaimants) pageWideChipAllowed.add(key);
      }
    }
  }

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
      const currentPageUrl = sanitizeUploadPageUrl(observation.url);
      const sameUrl = attempt.tabPageUrl
        ? attempt.tabPageUrl === currentPageUrl
        : attempt.screen === current;
      const sameApplicationRoute = attempt.privateMailbox
        ? attempt.origin === observation.origin
        : isSameAuxiliaryApplicationRoute(
            attempt.tabRouteUrl ?? attempt.tabPageUrl,
            observation.url,
          );
      if (attempt.origin !== observation.origin || !sameApplicationRoute) {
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
      const otherOwnedControlKeys = new Set<string>();
      for (const [otherKey, other] of attemptedAttachments) {
        if (
          otherKey !== key &&
          other.auxiliaryTabId === activeTabId &&
          other.controlKey
        ) {
          otherOwnedControlKeys.add(other.controlKey);
        }
      }
      const lifecycle = observedAuxiliaryAttachmentLifecycle(
        observation,
        attempt,
        field,
        otherOwnedControlKeys,
      );
      if (lifecycle.state !== "retained") {
        const confirmedBefore =
          reviewAttachments.get(key)?.fileName.toLowerCase() ===
          attempt.entry.fileName.toLowerCase();
        const keepConfirmedInControl =
          confirmedBefore &&
          lifecycle.state !== "rejected" &&
          lifecycle.presentInControl;
        // A multi-step employer ATS in a non-private auxiliary tab unmounts its
        // file input on later wizard steps (either SPA step-label/heading change
        // on the same URL or a step route under the same posting); retain
        // confirmed uploads across steps under the same posting unless rejected.
        const auxSameUrlStepChanged = Boolean(
          currentScreen &&
          !field &&
          attempt.stepHeadingSignature &&
          currentHeadingSignature &&
          attempt.stepHeadingSignature !== currentHeadingSignature,
        );
        const preservedByAuxVerification = Boolean(
          preservedVerificationFieldKeys?.has(key),
        );
        const keepConfirmedAcrossStep =
          confirmedBefore &&
          !attempt.privateMailbox &&
          !field &&
          lifecycle.state !== "rejected" &&
          sameApplicationRoute &&
          (!currentScreen ||
            !sameUrl ||
            auxSameUrlStepChanged ||
            preservedByAuxVerification);
        if (!keepConfirmedInControl && !keepConfirmedAcrossStep) {
          reviewAttachments.delete(key);
          retainedAttachmentsSeen.delete(key);
          if (confirmedBefore && !sendingFormActive) {
            onAuxiliaryAttachmentInvalidated?.(activeTabId, key, attempt);
          }
          if (
            lifecycle.state === "rejected" ||
            (!lifecycle.presentInControl &&
              (attempt.sawVisibleEvidence || !sameUrl))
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
      if (currentHeadingSignature) {
        attempt.stepHeadingSignature = currentHeadingSignature;
      }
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
    const field = resolvePrimaryField(key, attempt, currentScreen);
    const sameUrlStepChanged = Boolean(
      currentScreen &&
      !field &&
      attempt.stepHeadingSignature &&
      currentHeadingSignature &&
      attempt.stepHeadingSignature !== currentHeadingSignature,
    );
    const onUploadStep = currentScreen && !sameUrlStepChanged;
    const durableOrigin = attempt.preserveControlLabel
      ? attempt.receiptOrigin
      : (attempt.receiptOrigin ?? attempt.origin);
    const attemptPageUrl = attempt.preserveControlLabel
      ? attempt.receiptPageUrl
      : (attempt.receiptPageUrl ??
        attempt.pageUrl ??
        pageUrlFromFieldKey(attempt.entry.fieldKey));
    const attemptRouteUrl = attempt.routeUrl ?? attemptPageUrl;
    const sameApplicationRoute = Boolean(
      !attemptRouteUrl ||
      !observation.url ||
      isSameAuxiliaryApplicationRoute(attemptRouteUrl, observation.url),
    );

    const preservedByBoundVerification = Boolean(
      preservedVerificationFieldKeys?.has(key),
    );
    if (attempt.observedWithoutControl && !field) {
      if (isRejectedInObservationUploads(observation, attempt.entry.fileName)) {
        if (currentScreen) {
          liveStatuses.push({
            field: attempt.entry.controlLabel,
            fileName: attempt.entry.fileName,
            status: "rejected",
          });
        }
        if (sendingFormActive || preservedByBoundVerification) {
          attempt.deferredPostSendInvalidation = {
            origin: durableOrigin,
            pageUrl: attemptPageUrl,
            field: attempt.entry.controlLabel,
            fileName: attempt.entry.fileName,
            reason: "rejected",
          };
          continue;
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
      if (!onUploadStep) continue;
      if (
        isFileNameVisiblyPresentOnForm(observation, attempt.entry.fileName, {
          allowTruncated: true,
          allowServerRenamed: true,
        })
      ) {
        attempt.deferredPostSendInvalidation = undefined;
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
        if (sendingFormActive || preservedByBoundVerification) {
          if (retainedAttachmentsSeen.has(key)) {
            const removed = retainedAttachmentsSeen.get(key)!;
            attempt.deferredPostSendInvalidation = {
              origin: durableOrigin,
              pageUrl: attemptPageUrl,
              field: removed.field || attempt.entry.controlLabel,
              fileName: removed.fileName,
              reason: "removed",
            };
          }
          continue;
        }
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
      attempt.sameNameReplacementBaseline
        ? { sameNameReplacementBaseline: attempt.sameNameReplacementBaseline }
        : undefined,
    );
    const chipVisible =
      (onUploadStep || sameApplicationRoute) && pageWideChipAllowed.has(key);
    if (!field && lifecycle.state === "rejected") {
      if (sendingFormActive || preservedByBoundVerification) {
        attempt.deferredPostSendInvalidation = {
          origin: durableOrigin,
          pageUrl: attemptPageUrl,
          field: attempt.entry.controlLabel,
          fileName: attempt.entry.fileName,
          reason: "rejected",
        };
        continue;
      }
      if (onUploadStep) {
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
    if (!field && onUploadStep) {
      const networkForFile = observation.uploads
        ?.filter(
          (file) =>
            file.fileName.toLowerCase() ===
            attempt.entry.fileName.toLowerCase(),
        )
        .at(-1)?.network;
      if (networkForFile === "pending") {
        liveStatuses.push({
          field: attempt.entry.controlLabel,
          fileName: attempt.entry.fileName,
          status: "pending",
        });
        if (!sendingFormActive && !preservedByBoundVerification) {
          reviewAttachments.delete(key);
        }
        continue;
      }
      if (chipVisible) {
        attempt.sawVisibleEvidence = true;
      } else if (attempt.sawVisibleEvidence) {
        if (sendingFormActive || preservedByBoundVerification) {
          if (retainedAttachmentsSeen.has(key)) {
            const removed = retainedAttachmentsSeen.get(key)!;
            attempt.deferredPostSendInvalidation = {
              origin: durableOrigin,
              pageUrl: attemptPageUrl,
              field: removed.field || attempt.entry.controlLabel,
              fileName: removed.fileName,
              reason: "removed",
            };
          }
          continue;
        }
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
        continue;
      } else if (lifecycle.state !== "retained") {
        if (
          !sendingFormActive &&
          !preservedByBoundVerification &&
          !reviewAttachments.has(key)
        ) {
          liveStatuses.push({
            field: attempt.entry.controlLabel,
            fileName: attempt.entry.fileName,
            status: "unconfirmed",
          });
        }
        continue;
      }
    }
    const fieldReplacedByOtherFile = Boolean(
      field?.upload &&
      ((field.upload.fileName &&
        field.upload.fileName.toLowerCase() !==
          attempt.entry.fileName.toLowerCase()) ||
        (field.upload.inputFiles?.length &&
          !field.upload.inputFiles.some(
            (file) =>
              file.name.toLowerCase() === attempt.entry.fileName.toLowerCase(),
          ))),
    );
    const retainedByVisibleChip = Boolean(
      chipVisible &&
      lifecycle.state !== "rejected" &&
      lifecycle.uploadStatus !== "pending" &&
      !fieldReplacedByOtherFile,
    );
    if (retainedByVisibleChip) {
      attempt.sawVisibleEvidence = true;
    }
    if (field && lifecycle.state !== "retained" && !retainedByVisibleChip) {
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
      // While a main-tab send is active or waiting on verification, a form
      // that clears its file inputs on submit must not erase pre-send receipts
      // or record bogus post-submit invalidations. If the send later fails,
      // clearing `sendingForm` flushes any deferred invalidation immediately
      // before re-reconciling the current screen.
      if (sendingFormActive || preservedByBoundVerification) {
        attempt.deferredPostSendInvalidation = {
          origin: durableOrigin,
          pageUrl: attemptPageUrl,
          field: fieldLabel,
          fileName: attempt.entry.fileName,
          reason: lifecycle.state === "rejected" ? "rejected" : "removed",
        };
        continue;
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
    // A multi-step wizard upload that was still in-flight when leaving Step 1
    // (or confirmed via a newly mounted file control, accepted network receipt,
    // or uniquely matched filename chip on a later step of the same posting)
    // promotes once verified — never synthesizing unverified uploads or
    // crossing into a different posting on the same ATS origin.
    const confirmedAcrossStep = Boolean(
      !onUploadStep &&
      sameApplicationRoute &&
      !attempt.observedWithoutControl &&
      !sendingFormActive &&
      (lifecycle.state === "retained" || retainedByVisibleChip) &&
      (Boolean(field) || retainedByVisibleChip || !reviewAttachments.has(key)),
    );
    if (
      (!onUploadStep && !confirmedAcrossStep) ||
      (lifecycle.state !== "retained" && !retainedByVisibleChip)
    )
      continue;
    if ((field || retainedByVisibleChip) && currentHeadingSignature) {
      attempt.stepHeadingSignature = currentHeadingSignature;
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
    attempt.sameNameReplacementBaseline = undefined;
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
    attempt.deferredPostSendInvalidation = undefined;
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
      (resumeDocumentReference(prior.documentId) ||
        prior.documentId === entry.documentId ||
        documentCatalog.some(
          (doc) => doc.id === prior.documentId && doc.kind === "resume",
        )));

  for (const [key, previous] of attemptedAttachments) {
    if ((previous.auxiliaryTabId ?? undefined) !== auxiliaryTabId) continue;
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
      if (
        priorOrigin &&
        receipt.origin === priorOrigin &&
        supersedesPrior(receipt)
      ) {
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

/**
 * Concise factual summary of confirmed attachments and empty/unconfirmed file
 * upload controls on the current primary page so the model sees truthful
 * attachment state before deciding to continue or submit.
 */
export function buildAttachmentStateFact(input: {
  observation: ApplyFormObservation | null;
  activeTabId?: string | undefined;
  privateAuxiliaryTab?: boolean | undefined;
  reviewAttachments: ReadonlyMap<
    string,
    ApplyAgentResult["attachments"][number]
  >;
  attemptedAttachments: ReadonlyMap<string, TrackedAttemptedAttachment>;
  screenUploadStatuses: ReadonlyMap<string, LiveUploadStatus[]>;
  fieldKeyFor: (
    observation: ApplyFormObservation,
    control: ApplyFormControl,
  ) => string;
}): string {
  const {
    observation,
    activeTabId,
    privateAuxiliaryTab,
    reviewAttachments,
    attemptedAttachments,
    screenUploadStatuses,
    fieldKeyFor,
  } = input;
  if (!observation) return "";
  const screen = screenKey(observation);
  const scopedAttachments = [...reviewAttachments.entries()]
    .filter(
      ([key]) =>
        (attemptedAttachments.get(key)?.auxiliaryTabId ?? undefined) ===
        activeTabId,
    )
    .map(([, entry]) => entry);
  const fileControls = privateAuxiliaryTab
    ? []
    : observation.controls.filter(
        (control) => control.kind === "file" && !control.disabled,
      );
  const unattachedControls = fileControls.filter((control) => {
    const key = fieldKeyFor(observation, control);
    if (reviewAttachments.has(key)) return false;
    if (
      scopedAttachments.some((entry) => {
        const tracked = attemptedAttachments.get(entry.fieldKey ?? "");
        if (!tracked) return false;
        if (
          activeTabId !== undefined &&
          ((control.fileControlKey &&
            tracked.controlKey === control.fileControlKey) ||
            (tracked.ref && tracked.ref === control.ref))
        ) {
          return true;
        }
        return (
          tracked.screen === screen &&
          sameNonEmptyPrompt(
            questionPrompt(control),
            tracked.nativeControlLabel ?? entry.controlLabel,
          )
        );
      })
    ) {
      return false;
    }
    return !holdsAnswer(control);
  });
  const screenStatuses = activeTabId
    ? []
    : (screenUploadStatuses.get(screen) ?? []);
  const unconfirmedAttempts = [...attemptedAttachments.entries()]
    .filter(
      ([key, attempt]) =>
        (attempt.auxiliaryTabId ?? undefined) === activeTabId &&
        (activeTabId !== undefined || attempt.screen === screen) &&
        !reviewAttachments.has(key),
    )
    .map(([, attempt]) => {
      const live = screenStatuses.find(
        (status) =>
          status.fileName.toLowerCase() ===
            attempt.entry.fileName.toLowerCase() &&
          sameNonEmptyPrompt(status.field, attempt.entry.controlLabel),
      );
      return {
        field: attempt.entry.controlLabel,
        fileName: attempt.entry.fileName,
        status: live?.status ?? "unconfirmed",
        ...(live?.error ? { error: live.error } : {}),
      };
    });
  if (
    scopedAttachments.length === 0 &&
    fileControls.length === 0 &&
    unconfirmedAttempts.length === 0
  ) {
    return "";
  }
  const parts: string[] = [
    scopedAttachments.length > 0
      ? `Uploaded files recorded: ${scopedAttachments.map((entry) => `${entry.fileName} (${entry.controlLabel})`).join(", ")}.`
      : "Uploaded files recorded: none.",
  ];
  if (unconfirmedAttempts.length > 0) {
    parts.push(
      `Unconfirmed upload attempts on this screen: ${unconfirmedAttempts.map((entry) => `${entry.fileName} on ${entry.field} (${entry.status}${entry.error ? `: ${entry.error}` : ""})`).join(", ")}.`,
    );
  }
  if (unattachedControls.length > 0) {
    parts.push(
      `File inputs without a confirmed selection: ${unattachedControls.map((control) => `${control.ref} (${questionPrompt(control) || control.label || "file"})`).join(", ")}. Check the page for an existing attachment or a separate upload control.`,
    );
  }
  return parts.join(" ");
}

/** Prefer the live DOM handle. On redraw only a unique slot can replace it. */
export function currentUploadControl(
  observation: ApplyFormObservation,
  original: ApplyFormControl | undefined,
): ApplyFormControl | undefined {
  if (!original) return undefined;
  const files = observation.controls.filter(
    (control) => control.kind === "file",
  );
  const direct = files.find((control) => control.ref === original.ref);
  if (direct) return direct;
  const matches = files.filter((control) =>
    original.fileControlKey
      ? control.fileControlKey === original.fileControlKey
      : JSON.stringify(control.frame) === JSON.stringify(original.frame) &&
        questionPrompt(control) === questionPrompt(original),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * Plain-English post-upload diagnostic when `reconcileTrackedAttachments` did
 * not confirm the file as retained on the page.
 */
export function describeUnconfirmedUploadResult(input: {
  fileName: string;
  controlLabel: string;
  observation: ApplyFormObservation;
  afterControl: ApplyFormControl | undefined;
  beforeControl?: ApplyFormControl | undefined;
  method?: string | undefined;
  existingName?: boolean;
}): string {
  const { fileName, controlLabel, observation, afterControl } = input;
  const upload = afterControl?.upload;
  const sameName = (name: string | undefined) =>
    name?.toLowerCase() === fileName.toLowerCase();
  const network =
    (sameName(upload?.selectedFileName ?? upload?.fileName)
      ? upload?.network
      : undefined) ??
    observation.uploads?.filter((entry) => sameName(entry.fileName)).at(-1)
      ?.network;
  const lifecycle = observedAttachmentLifecycle(
    observation,
    fileName,
    afterControl,
  );
  const state = !afterControl
    ? "The original file input is absent."
    : [
        input.beforeControl && input.beforeControl.ref !== afterControl.ref
          ? `The page replaced ${input.beforeControl.ref} with ${afterControl.ref}.`
          : "",
        upload?.inputFiles?.length || upload?.fileName
          ? `Input ${afterControl.ref} holds ${JSON.stringify(upload.inputFiles?.map((file) => file.name) ?? [upload.fileName])}.`
          : `Input ${afterControl.ref} is empty.`,
      ]
        .filter(Boolean)
        .join(" ");
  const summary = `The browser gave ${fileName} to ${controlLabel}. The page has not confirmed it is attached. ${state}`;
  if (network === "rejected" || upload?.ariaInvalid || upload?.error)
    return `${summary} ${network === "rejected" ? "The upload request was rejected" : "The site marked the file field invalid"}${upload?.error ? ` (${upload.error})` : ""}.`;
  if (network === "pending" || lifecycle.uploadStatus === "pending") {
    return `${summary} The upload is still pending. Observe again for the result.`;
  }
  const existing = input.existingName
    ? " This filename was already present before selection. The replacement is unconfirmed."
    : "";
  const next =
    input.method === "chooser"
      ? 'method "input" on the current file input or "drop" on its drop zone'
      : 'method "chooser" on the current file input or its Choose file button';
  return `${summary}${existing} Check the current form for an attachment or a request still in progress. If missing, try upload with ${next} on this same form.`;
}
