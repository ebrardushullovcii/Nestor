import {
  normalizeFormQuestionPrompt,
  type ApplicationUploadInvalidation,
} from "@nestor/contracts";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import type { AuxiliaryAttachmentReceiptMeta } from "../tabs/tab-attachments";
import type { ApplyAgentResult, PriorUploadReceipt } from "../types";
import { sanitizeUploadPageUrl } from "../tabs/tab-upload-state";
import type { PositiveFileMentionCounts } from "./files-on-page";
import type { SameNameReplacementBaseline } from "./upload-state";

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

export function sameNonEmptyPrompt(
  left: string | undefined,
  right: string | undefined,
): boolean {
  const a = normalizeFormQuestionPrompt(left ?? "");
  const b = normalizeFormQuestionPrompt(right ?? "");
  return a.length > 0 && a === b;
}

export function pageUrlFromFieldKey(
  fieldKey: string | undefined,
): string | undefined {
  if (!fieldKey) return undefined;
  const first = fieldKey.split("|")[0];
  return sanitizeUploadPageUrl(first);
}

/** Where a file was uploaded, as it may be kept: private mailbox addresses stay out. */
export function uploadedFrom(attempt: TrackedAttemptedAttachment): {
  origin: string | null | undefined;
  pageUrl: string | undefined;
} {
  if (attempt.preserveControlLabel) {
    return { origin: attempt.receiptOrigin, pageUrl: attempt.receiptPageUrl };
  }
  return {
    origin: attempt.receiptOrigin ?? attempt.origin,
    pageUrl:
      attempt.receiptPageUrl ??
      attempt.pageUrl ??
      pageUrlFromFieldKey(attempt.entry.fieldKey),
  };
}
