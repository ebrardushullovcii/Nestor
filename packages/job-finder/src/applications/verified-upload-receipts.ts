import {
  ApplicationUploadReceiptSchema,
  type ApplicationAttemptProgress,
  type ApplicationResumeArtifact,
  type ApplicationReviewAttachment,
  type ApplicationReviewCard,
  type ApplicationUploadReceipt,
} from "@nestor/contracts";

const RESUME_DOCUMENT_PREFIX = "document_resume_";
const ASSET_DOCUMENT_PREFIX = "document_asset_";

export interface AttachmentArtifactSummary {
  assetId: string;
  fileName: string;
  sha256: string;
  prompt: string;
}

export function originOfUrl(
  url: string | null | undefined,
): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.origin
      : undefined;
  } catch {
    return undefined;
  }
}

function resolveAttachmentIdentity(input: {
  fileName: string;
  field: string;
  label?: string;
  documentId?: string;
  savedSha256?: string;
  origin?: string;
  attempt: number;
  currentArtifact: ApplicationResumeArtifact;
  attachmentArtifacts: readonly AttachmentArtifactSummary[];
  findResumeArtifact: (
    artifactId: string,
    throughAttempt: number,
  ) => ApplicationResumeArtifact | null;
  priorReceipts?: readonly ApplicationUploadReceipt[];
}): {
  label: string;
  documentId?: string;
  savedSha256?: string;
} {
  const {
    fileName,
    field,
    origin,
    attempt,
    currentArtifact,
    attachmentArtifacts,
    findResumeArtifact,
    priorReceipts,
  } = input;
  let documentId = input.documentId;
  let savedSha256 = input.savedSha256?.toLowerCase();
  let label = input.label?.trim() || "";

  const lowerName = fileName.toLowerCase();
  const priorMatch = priorReceipts?.find(
    (receipt) =>
      (!origin || !receipt.origin || receipt.origin === origin) &&
      ((documentId && receipt.documentId === documentId) ||
        receipt.fileName.toLowerCase() === lowerName),
  );
  if (priorMatch) {
    documentId ??= priorMatch.documentId;
    savedSha256 ??= priorMatch.savedSha256?.toLowerCase();
    if (!label) label = priorMatch.label;
  }

  if (documentId?.startsWith(RESUME_DOCUMENT_PREFIX)) {
    const artifactId = documentId.slice(RESUME_DOCUMENT_PREFIX.length);
    const matchedArtifact =
      currentArtifact.id === artifactId
        ? currentArtifact
        : findResumeArtifact(artifactId, attempt);
    if (matchedArtifact) {
      savedSha256 ??= matchedArtifact.sha256?.toLowerCase();
    }
    if (!label) label = "Your CV";
  } else if (documentId?.startsWith(ASSET_DOCUMENT_PREFIX)) {
    const assetId = documentId.slice(ASSET_DOCUMENT_PREFIX.length);
    const matchedAsset = attachmentArtifacts.find(
      (asset) => asset.assetId === assetId,
    );
    if (matchedAsset) {
      savedSha256 ??= matchedAsset.sha256.toLowerCase();
      if (!label) label = matchedAsset.prompt;
    }
  } else if (!documentId) {
    if (currentArtifact.fileName.toLowerCase() === lowerName) {
      documentId = `${RESUME_DOCUMENT_PREFIX}${currentArtifact.id}`;
      savedSha256 ??= currentArtifact.sha256?.toLowerCase();
      if (!label) label = "Your CV";
    } else {
      const matchedAsset = attachmentArtifacts.find(
        (asset) => asset.fileName.toLowerCase() === lowerName,
      );
      if (matchedAsset) {
        documentId = `${ASSET_DOCUMENT_PREFIX}${matchedAsset.assetId}`;
        savedSha256 ??= matchedAsset.sha256.toLowerCase();
        if (!label) label = matchedAsset.prompt;
      }
    }
  }

  return {
    label: label || field.trim() || "Resume",
    ...(documentId ? { documentId } : {}),
    ...(savedSha256 ? { savedSha256 } : {}),
  };
}

/**
 * Convert an in-flight progress snapshot's verified `uploadedFiles` into
 * durable `ApplicationUploadReceipt` entries with origin and SHA-256 metadata.
 */
export function buildAttemptUploadReceiptsFromProgress(input: {
  progress: Pick<ApplicationAttemptProgress, "pageUrl" | "uploadedFiles">;
  attempt: number;
  currentArtifact: ApplicationResumeArtifact;
  attachmentArtifacts: readonly AttachmentArtifactSummary[];
  findResumeArtifact: (
    artifactId: string,
    throughAttempt: number,
  ) => ApplicationResumeArtifact | null;
  priorReceipts?: readonly ApplicationUploadReceipt[];
}): ApplicationUploadReceipt[] {
  const origin = originOfUrl(input.progress.pageUrl);
  const receipts: ApplicationUploadReceipt[] = [];
  for (const file of input.progress.uploadedFiles) {
    const field = file.field.trim() || "Resume";
    const fileName = file.fileName.trim();
    if (!fileName) continue;
    const identity = resolveAttachmentIdentity({
      fileName,
      field,
      ...(file.documentId ? { documentId: file.documentId } : {}),
      ...(origin ? { origin } : {}),
      attempt: input.attempt,
      currentArtifact: input.currentArtifact,
      attachmentArtifacts: input.attachmentArtifacts,
      findResumeArtifact: input.findResumeArtifact,
      ...(input.priorReceipts ? { priorReceipts: input.priorReceipts } : {}),
    });
    receipts.push(
      ApplicationUploadReceiptSchema.parse({
        field,
        fileName,
        label: identity.label,
        ...(identity.documentId ? { documentId: identity.documentId } : {}),
        ...(identity.savedSha256 ? { savedSha256: identity.savedSha256 } : {}),
        ...(origin ? { origin } : {}),
      }),
    );
  }
  return receipts;
}

/**
 * Convert a prepared review card's verified attachments into durable
 * `ApplicationUploadReceipt` entries.
 */
export function buildAttemptUploadReceiptsFromReview(input: {
  attachments: readonly ApplicationReviewAttachment[];
  pageUrl: string | null | undefined;
  attempt: number;
  currentArtifact: ApplicationResumeArtifact;
  attachmentArtifacts: readonly AttachmentArtifactSummary[];
  findResumeArtifact: (
    artifactId: string,
    throughAttempt: number,
  ) => ApplicationResumeArtifact | null;
  priorReceipts?: readonly ApplicationUploadReceipt[];
}): ApplicationUploadReceipt[] {
  const origin = originOfUrl(input.pageUrl);
  const receipts: ApplicationUploadReceipt[] = [];
  for (const attachment of input.attachments) {
    const identity = resolveAttachmentIdentity({
      fileName: attachment.fileName,
      field: attachment.field,
      label: attachment.label,
      ...(attachment.documentId ? { documentId: attachment.documentId } : {}),
      ...(attachment.savedSha256
        ? { savedSha256: attachment.savedSha256 }
        : {}),
      ...(origin ? { origin } : {}),
      attempt: input.attempt,
      currentArtifact: input.currentArtifact,
      attachmentArtifacts: input.attachmentArtifacts,
      findResumeArtifact: input.findResumeArtifact,
      ...(input.priorReceipts ? { priorReceipts: input.priorReceipts } : {}),
    });
    receipts.push(
      ApplicationUploadReceiptSchema.parse({
        ...(attachment.fieldKey ? { fieldKey: attachment.fieldKey } : {}),
        field: attachment.field,
        fileName: attachment.fileName,
        label: identity.label,
        ...(identity.documentId ? { documentId: identity.documentId } : {}),
        ...(identity.savedSha256 ? { savedSha256: identity.savedSha256 } : {}),
        ...(attachment.retained ? { retained: true as const } : {}),
        ...(origin ? { origin } : {}),
      }),
    );
  }
  return receipts;
}

/**
 * Collect verified per-application upload receipts across all earlier attempts,
 * independent of `keptPage` so an interrupted or stopped intermediate attempt
 * cannot erase an earlier attempt's verified upload record.
 */
export function collectVerifiedUploadReceipts(input: {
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
}): ApplicationUploadReceipt[] {
  const byOriginAndFile = new Map<string, ApplicationUploadReceipt>();
  const record = (receipt: ApplicationUploadReceipt) => {
    const key = `${receipt.origin ?? ""}|${receipt.fileName.toLowerCase()}`;
    byOriginAndFile.set(key, {
      ...receipt,
      retained: true as const,
    });
  };

  for (const entry of input.earlierAttemptProgress) {
    const entryOrigin = originOfUrl(entry.pageUrl);
    const coveredFiles = new Set<string>();
    for (const receipt of entry.uploadReceipts ?? []) {
      const origin = receipt.origin ?? entryOrigin;
      const identity = resolveAttachmentIdentity({
        fileName: receipt.fileName,
        field: receipt.field,
        label: receipt.label,
        ...(receipt.documentId ? { documentId: receipt.documentId } : {}),
        ...(receipt.savedSha256 ? { savedSha256: receipt.savedSha256 } : {}),
        ...(origin ? { origin } : {}),
        attempt: entry.attempt,
        currentArtifact: input.currentArtifact,
        attachmentArtifacts: input.attachmentArtifacts,
        findResumeArtifact: input.findResumeArtifact,
      });
      coveredFiles.add(receipt.fileName.toLowerCase());
      record(
        ApplicationUploadReceiptSchema.parse({
          ...(receipt.fieldKey ? { fieldKey: receipt.fieldKey } : {}),
          field: receipt.field,
          fileName: receipt.fileName,
          label: identity.label,
          ...(identity.documentId ? { documentId: identity.documentId } : {}),
          ...(identity.savedSha256
            ? { savedSha256: identity.savedSha256 }
            : {}),
          ...(origin ? { origin } : {}),
        }),
      );
    }
    for (const uploaded of entry.uploadedFiles) {
      if (coveredFiles.has(uploaded.fileName.toLowerCase())) continue;
      const receipts = buildAttemptUploadReceiptsFromProgress({
        progress: {
          pageUrl: entry.pageUrl,
          uploadedFiles: [uploaded],
        },
        attempt: entry.attempt,
        currentArtifact: input.currentArtifact,
        attachmentArtifacts: input.attachmentArtifacts,
        findResumeArtifact: input.findResumeArtifact,
      });
      for (const receipt of receipts) record(receipt);
    }
  }

  if (input.previousReview?.attachments.length && input.previousAttempt) {
    const fromReview = buildAttemptUploadReceiptsFromReview({
      attachments: input.previousReview.attachments,
      pageUrl: input.previousReview.pageUrl,
      attempt: input.previousAttempt,
      currentArtifact: input.currentArtifact,
      attachmentArtifacts: input.attachmentArtifacts,
      findResumeArtifact: input.findResumeArtifact,
    });
    for (const receipt of fromReview) record(receipt);
  }

  return [...byOriginAndFile.values()];
}

/**
 * Resolve the persisted review card for a submitted or uncertain send against
 * its pre-press send snapshot without dropping verified attachments when the
 * final step had zero text answers.
 */
export function selectReviewWithSendSnapshot(
  snapshotReview: ApplicationReviewCard | undefined,
  currentReview: ApplicationReviewCard | null,
): ApplicationReviewCard | null {
  if (!snapshotReview) return currentReview;
  if (snapshotReview.answers.length || !currentReview) {
    return snapshotReview;
  }
  if (snapshotReview.attachments.length && !currentReview.attachments.length) {
    return {
      ...currentReview,
      attachments: snapshotReview.attachments,
    };
  }
  return currentReview;
}
