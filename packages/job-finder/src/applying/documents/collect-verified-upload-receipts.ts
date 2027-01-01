import {
  ApplicationUploadReceiptSchema,
  normalizeFormQuestionPrompt,
  postingScopesOverlap,
  resumeDocumentReference,
  type ApplicationAttemptProgress,
  type ApplicationResumeArtifact,
  type ApplicationReviewCard,
  type ApplicationUploadInvalidation,
  type ApplicationUploadReceipt,
} from "@nestor/contracts";
import {
  buildAttemptUploadReceiptsFromProgress,
  buildAttemptUploadReceiptsFromReview,
  filterInvalidatedUploadReceipts,
  originOfUrl,
  pageUrlFromFieldKey,
  sanitizePageUrl,
} from "./verified-upload-receipts";
import {
  resolveAttachmentIdentity,
  type AttachmentArtifactSummary,
} from "./upload-attachment-identity";

function sameNonEmptyPrompt(
  left: string | undefined,
  right: string | undefined,
): boolean {
  const a = normalizeFormQuestionPrompt(left ?? "");
  const b = normalizeFormQuestionPrompt(right ?? "");
  return a.length > 0 && a === b;
}

type UploadReceiptCollectionInput = {
  currentAttempt: number;
  earlierAttemptProgress: readonly (ApplicationAttemptProgress & {
    attempt: number;
  })[];
  previousReview: ApplicationReviewCard | null;
  previousAttempt: number | undefined;
  currentArtifact: ApplicationResumeArtifact;
  attachmentArtifacts: readonly AttachmentArtifactSummary[];
  findResumeArtifact: (
    artifactId: string,
    throughAttempt: number,
  ) => ApplicationResumeArtifact | null;
};

/**
 * Collect verified per-application upload receipts across all earlier attempts,
 * independent of `keptPage` so an interrupted or stopped intermediate attempt
 * cannot erase an earlier attempt's verified upload record, while explicit
 * deletions/rejections/replacements durably invalidate prior receipts.
 * Fails closed when a receipt has no known origin.
 */
export function collectVerifiedUploadReceipts(
  input: UploadReceiptCollectionInput,
): ApplicationUploadReceipt[] {
  const byKey = new Map<
    string,
    { receipt: ApplicationUploadReceipt; attempt: number }
  >();

  const applyInvalidations = (
    invalidations: readonly ApplicationUploadInvalidation[] | undefined,
  ) => {
    if (!invalidations?.length) return;
    for (const inv of invalidations) {
      const invFileLower = inv.fileName.toLowerCase();
      for (const [key, existing] of byKey) {
        if (existing.receipt.origin !== inv.origin) continue;
        if (existing.receipt.fileName.toLowerCase() !== invFileLower) continue;
        if (!postingScopesOverlap(existing.receipt.pageUrl, inv.pageUrl))
          continue;
        byKey.delete(key);
      }
    }
  };

  const record = (receipt: ApplicationUploadReceipt, attempt: number) => {
    if (!receipt.origin) return;
    const receiptFileLower = receipt.fileName.toLowerCase();
    // Supersede any earlier-attempt receipt occupying the same slot (or an
    // exact matching fieldKey / same file within the same attempt) so two
    // distinct files under a generic label like "Attach" in the same attempt
    // both survive.
    for (const [key, existing] of byKey) {
      if (existing.receipt.origin !== receipt.origin) continue;
      if (!postingScopesOverlap(existing.receipt.pageUrl, receipt.pageUrl))
        continue;
      const sameFile =
        existing.receipt.fileName.toLowerCase() === receiptFileLower;
      const sameFieldKey = Boolean(
        existing.receipt.fieldKey &&
        receipt.fieldKey &&
        existing.receipt.fieldKey === receipt.fieldKey,
      );
      const fromEarlierAttempt = existing.attempt < attempt;
      const sameField =
        fromEarlierAttempt &&
        sameNonEmptyPrompt(existing.receipt.field, receipt.field);
      const bothResumeDocs =
        fromEarlierAttempt &&
        Boolean(
          resumeDocumentReference(existing.receipt.documentId) &&
          resumeDocumentReference(receipt.documentId),
        );
      if (sameFile || sameFieldKey || sameField || bothResumeDocs) {
        byKey.delete(key);
      }
    }
    const scopeKey = receipt.pageUrl ?? receipt.origin;
    byKey.set(`${scopeKey}|${receiptFileLower}`, {
      attempt,
      receipt: {
        ...receipt,
        retained: true as const,
      },
    });
  };

  const applyPreviousReview = (
    sameAttemptInvalidations?: readonly ApplicationUploadInvalidation[],
  ) => {
    if (!input.previousReview?.attachments.length || !input.previousAttempt) {
      return;
    }
    const fromReview = filterInvalidatedUploadReceipts(
      buildAttemptUploadReceiptsFromReview({
        attachments: input.previousReview.attachments,
        pageUrl: input.previousReview.pageUrl,
        attempt: input.previousAttempt,
        allowCurrentArtifactFilenameFallback: false,
        currentArtifact: input.currentArtifact,
        attachmentArtifacts: input.attachmentArtifacts,
        findResumeArtifact: input.findResumeArtifact,
      }),
      sameAttemptInvalidations,
    );
    for (const receipt of fromReview) record(receipt, input.previousAttempt);
  };

  const sortedProgress = [...input.earlierAttemptProgress].sort(
    (a, b) => a.attempt - b.attempt,
  );
  let previousReviewApplied = false;

  for (const entry of sortedProgress) {
    if (
      !previousReviewApplied &&
      input.previousAttempt !== undefined &&
      entry.attempt > input.previousAttempt
    ) {
      applyPreviousReview();
      previousReviewApplied = true;
    }

    const entryPageUrl = sanitizePageUrl(entry.pageUrl);
    const entryOrigin = originOfUrl(entryPageUrl);

    applyInvalidations(entry.invalidatedUploadReceipts);
    recordAttemptUploads(input, entry, record, { entryPageUrl, entryOrigin });

    if (
      !previousReviewApplied &&
      input.previousAttempt !== undefined &&
      entry.attempt === input.previousAttempt
    ) {
      applyPreviousReview(entry.invalidatedUploadReceipts);
      previousReviewApplied = true;
    }
  }

  if (!previousReviewApplied) {
    applyPreviousReview();
  }

  return [...byKey.values()].map((entry) => entry.receipt);
}

function recordAttemptUploads(
  input: UploadReceiptCollectionInput,
  entry: UploadReceiptCollectionInput["earlierAttemptProgress"][number],
  record: (receipt: ApplicationUploadReceipt, attempt: number) => void,
  {
    entryPageUrl,
    entryOrigin,
  }: { entryPageUrl: string | undefined; entryOrigin: string | undefined },
): void {
  const coveredFiles = new Set<string>();
  for (const receipt of entry.uploadReceipts ?? []) {
    const pageUrl =
      sanitizePageUrl(receipt.pageUrl) ??
      pageUrlFromFieldKey(receipt.fieldKey) ??
      (receipt.origin && receipt.origin !== entryOrigin
        ? undefined
        : entryPageUrl);
    const origin = originOfUrl(receipt.origin) ?? originOfUrl(pageUrl);
    if (!origin) continue;
    const identity = resolveAttachmentIdentity({
      fileName: receipt.fileName,
      field: receipt.field,
      label: receipt.label,
      ...(receipt.documentId ? { documentId: receipt.documentId } : {}),
      ...(receipt.savedSha256 ? { savedSha256: receipt.savedSha256 } : {}),
      origin,
      attempt: entry.attempt,
      allowCurrentArtifactFilenameFallback: false,
      currentArtifact: input.currentArtifact,
      attachmentArtifacts: input.attachmentArtifacts,
      findResumeArtifact: input.findResumeArtifact,
    });
    coveredFiles.add(receipt.fileName.toLowerCase());
    const parsed = ApplicationUploadReceiptSchema.parse({
      ...(receipt.fieldKey ? { fieldKey: receipt.fieldKey } : {}),
      field: receipt.field,
      fileName: receipt.fileName,
      label: identity.label,
      ...(identity.documentId ? { documentId: identity.documentId } : {}),
      ...(identity.savedSha256 ? { savedSha256: identity.savedSha256 } : {}),
      origin,
      ...(receipt.uploadedAt ? { uploadedAt: receipt.uploadedAt } : {}),
      ...(pageUrl ? { pageUrl } : {}),
    });
    if (
      filterInvalidatedUploadReceipts([parsed], entry.invalidatedUploadReceipts)
        .length > 0
    ) {
      record(parsed, entry.attempt);
    }
  }
  for (const uploaded of entry.uploadedFiles) {
    if (coveredFiles.has(uploaded.fileName.toLowerCase())) continue;
    const receipts = filterInvalidatedUploadReceipts(
      buildAttemptUploadReceiptsFromProgress({
        progress: {
          pageUrl: entry.pageUrl,
          uploadedFiles: [uploaded],
        },
        attempt: entry.attempt,
        allowCurrentArtifactFilenameFallback: false,
        currentArtifact: input.currentArtifact,
        attachmentArtifacts: input.attachmentArtifacts,
        findResumeArtifact: input.findResumeArtifact,
      }),
      entry.invalidatedUploadReceipts,
    );
    for (const receipt of receipts) record(receipt, entry.attempt);
  }
}
