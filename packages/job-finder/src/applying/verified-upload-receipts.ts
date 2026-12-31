import {
  ApplicationUploadReceiptSchema,
  postingScopesOverlap,
  preferredUploadOrder,
  resumeDocumentReference,
  type ApplicationAttemptProgress,
  type ApplicationResumeArtifact,
  type ApplicationReviewAttachment,
  type ApplicationReviewCard,
  type ApplicationUploadInvalidation,
  type ApplicationUploadReceipt,
} from "@nestor/contracts";

import {
  resolveAttachmentIdentity,
  type AttachmentArtifactSummary,
} from "./upload-attachment-identity";

type ResumeAttachment = Pick<
  ApplicationReviewAttachment,
  "documentId" | "savedSha256" | "retained" | "uploadedAt"
>;

/**
 * Resolve the version and the bytes separately. Approval belongs to the
 * résumé version, while the ledger identifies the file used on this form.
 * Without an identifiable upload, preflight records the selection only.
 * Never use a filename to attribute an employer's stored file to a draft.
 */
export function resolveSendResume(
  selected: ApplicationResumeArtifact,
  attachments: readonly ResumeAttachment[] | undefined,
  findEarlier: (
    id: string,
    digest?: string,
  ) => ApplicationResumeArtifact | null,
) {
  for (const file of preferredUploadOrder(attachments ?? [])) {
    const digest = file.savedSha256?.toLowerCase();
    const reference = resumeDocumentReference(
      file.documentId,
      (id) => id === selected.id || Boolean(findEarlier(id, digest)?.docx),
    );
    if (!reference && (file.documentId || !digest)) continue;
    const version = findAttachedResumeVersion(
      selected,
      reference,
      digest,
      findEarlier,
    );
    if (!version) continue;
    const word = reference
      ? reference.format === "docx"
      : digest === version.docx?.sha256.toLowerCase();
    const copy = word ? version.docx : version;
    if (!copy?.sha256) continue;
    if (digest ? digest !== copy.sha256.toLowerCase() : file.retained) continue;
    return { version, file: copy };
  }
  return { version: selected, file: selected };
}

function findAttachedResumeVersion(
  selected: ApplicationResumeArtifact,
  reference: ReturnType<typeof resumeDocumentReference>,
  digest: string | undefined,
  findEarlier: Parameters<typeof resolveSendResume>[2],
): ApplicationResumeArtifact | null {
  const current = reference?.format === "docx" ? selected.docx : selected;
  const version =
    !reference ||
    (reference.artifactId === selected.id &&
      (!digest || digest === current?.sha256?.toLowerCase()))
      ? selected
      : findEarlier(reference.artifactId, digest);
  return version;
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

export function sanitizePageUrl(
  url: string | null | undefined,
): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? `${parsed.origin}${parsed.pathname}`
      : undefined;
  } catch {
    return undefined;
  }
}

export function pageUrlFromFieldKey(
  fieldKey: string | undefined,
): string | undefined {
  if (!fieldKey) return undefined;
  return sanitizePageUrl(fieldKey.split("|")[0]);
}

/**
 * Convert an in-flight progress snapshot's verified `uploadedFiles` into
 * durable `ApplicationUploadReceipt` entries preserving each upload's own
 * origin, posting page URL, and SHA-256 metadata.
 */
export function buildAttemptUploadReceiptsFromProgress(input: {
  progress: Pick<ApplicationAttemptProgress, "pageUrl" | "uploadedFiles">;
  attempt: number;
  allowCurrentArtifactFilenameFallback?: boolean;
  currentArtifact: ApplicationResumeArtifact;
  attachmentArtifacts: readonly AttachmentArtifactSummary[];
  findResumeArtifact: (
    artifactId: string,
    throughAttempt: number,
  ) => ApplicationResumeArtifact | null;
  priorReceipts?: readonly ApplicationUploadReceipt[];
}): ApplicationUploadReceipt[] {
  const fallbackPageUrl = sanitizePageUrl(input.progress.pageUrl);
  const fallbackOrigin = originOfUrl(fallbackPageUrl);
  const allowFallback = input.allowCurrentArtifactFilenameFallback ?? false;
  const receipts: ApplicationUploadReceipt[] = [];
  for (const file of input.progress.uploadedFiles) {
    const field = file.field.trim() || "Resume";
    const fileName = file.fileName.trim();
    if (!fileName) continue;
    const filePageUrl = sanitizePageUrl(file.pageUrl);
    const origin =
      originOfUrl(file.origin) ??
      originOfUrl(filePageUrl) ??
      (file.origin ? undefined : fallbackOrigin);
    const pageUrl =
      filePageUrl ??
      (origin && origin === fallbackOrigin ? fallbackPageUrl : undefined);
    const identity = resolveAttachmentIdentity({
      fileName,
      field,
      ...(file.documentId ? { documentId: file.documentId } : {}),
      ...(origin ? { origin } : {}),
      attempt: input.attempt,
      allowCurrentArtifactFilenameFallback: allowFallback,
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
        ...(pageUrl ? { pageUrl } : {}),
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
  allowCurrentArtifactFilenameFallback?: boolean;
  currentArtifact: ApplicationResumeArtifact;
  attachmentArtifacts: readonly AttachmentArtifactSummary[];
  findResumeArtifact: (
    artifactId: string,
    throughAttempt: number,
  ) => ApplicationResumeArtifact | null;
  priorReceipts?: readonly ApplicationUploadReceipt[];
}): ApplicationUploadReceipt[] {
  const fallbackPageUrl = sanitizePageUrl(input.pageUrl);
  const allowFallback = input.allowCurrentArtifactFilenameFallback ?? false;
  const receipts: ApplicationUploadReceipt[] = [];
  for (const attachment of input.attachments) {
    const pageUrl = pageUrlFromFieldKey(attachment.fieldKey) ?? fallbackPageUrl;
    const origin = originOfUrl(attachment.origin) ?? originOfUrl(pageUrl);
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
      allowCurrentArtifactFilenameFallback:
        allowFallback && !attachment.retained,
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
        ...(attachment.uploadedAt ? { uploadedAt: attachment.uploadedAt } : {}),
        ...(pageUrl ? { pageUrl } : {}),
      }),
    );
  }
  return receipts;
}

/**
 * A pause may return only answers and a choice. The last progress snapshot
 * contains verified uploads, unlike the browser action log, which also
 * includes unsuccessful attempts. Never import a receipt from another form.
 */
export function reviewWithVerifiedUploads(
  card: ApplicationReviewCard | null,
  receipts: readonly ApplicationUploadReceipt[],
): ApplicationReviewCard | null {
  const page = sanitizePageUrl(card?.pageUrl);
  if (!card || !page || !receipts.length) return card;
  const attachments = [...card.attachments];
  for (const { pageUrl, ...file } of receipts) {
    if (
      !file.documentId ||
      !file.savedSha256 ||
      !pageUrl ||
      file.origin !== originOfUrl(page) ||
      !postingScopesOverlap(page, pageUrl)
    )
      continue;
    const index = attachments.findIndex(
      (item) =>
        item.field === file.field &&
        item.fileName === file.fileName &&
        item.documentId === file.documentId,
    );
    if (index >= 0) {
      const current = attachments[index]!;
      if (!current.savedSha256)
        attachments[index] = { ...current, savedSha256: file.savedSha256 };
    } else if (!card.attachments.some((item) => item.field === file.field)) {
      attachments.push(file);
    }
  }
  if (attachments.every((entry, index) => entry === card.attachments[index]))
    return card;
  return {
    ...card,
    attachments,
    attachmentReceipt: { ...card.attachmentReceipt, mode: "file_uploaded" },
  };
}

function matchesUploadInvalidation(
  target: {
    origin?: string | undefined;
    pageUrl?: string | undefined;
    fileName: string;
  },
  inv: ApplicationUploadInvalidation,
): boolean {
  return (
    target.origin === inv.origin &&
    target.fileName.toLowerCase() === inv.fileName.toLowerCase() &&
    postingScopesOverlap(target.pageUrl, inv.pageUrl)
  );
}

/**
 * Filter out any receipt matching an explicit removal, rejection, or
 * replacement invalidation on the same origin and posting scope.
 */
export function filterInvalidatedUploadReceipts(
  receipts: readonly ApplicationUploadReceipt[],
  invalidations: readonly ApplicationUploadInvalidation[] | undefined,
): ApplicationUploadReceipt[] {
  if (!invalidations?.length) return [...receipts];
  return receipts.filter(
    (receipt) =>
      !invalidations.some((inv) => matchesUploadInvalidation(receipt, inv)),
  );
}

/**
 * Filter out any review-card attachment matching an explicit removal,
 * rejection, or replacement invalidation on the same origin and posting scope.
 */
export function filterInvalidatedReviewAttachments(
  card: ApplicationReviewCard | null,
  invalidations: readonly ApplicationUploadInvalidation[] | undefined,
  fallbackPageUrl?: string | null,
): ApplicationReviewCard | null {
  if (!card || !card.attachments.length || !invalidations?.length) return card;
  const fallbackSanitized = sanitizePageUrl(card.pageUrl ?? fallbackPageUrl);
  const removedAttachments: ApplicationReviewCard["attachments"] = [];
  const attachments = card.attachments.filter((attachment) => {
    const pageUrl =
      pageUrlFromFieldKey(attachment.fieldKey) ?? fallbackSanitized;
    const origin = originOfUrl(attachment.origin) ?? originOfUrl(pageUrl);
    const invalidated = invalidations.some((inv) =>
      matchesUploadInvalidation(
        { origin, pageUrl, fileName: attachment.fileName },
        inv,
      ),
    );
    if (invalidated) removedAttachments.push(attachment);
    return !invalidated;
  });
  if (!removedAttachments.length) return card;
  const attachmentReceipt =
    attachments.length === 0 && card.attachmentReceipt?.mode === "file_uploaded"
      ? {
          ...card.attachmentReceipt,
          mode: "upload_unconfirmed" as const,
        }
      : card.attachmentReceipt;
  let letter = card.letter;
  const letterFields = letter?.fields ?? [];
  if (letter && letterFields.length) {
    const removedFields = new Set(
      removedAttachments.map((entry) => entry.field.trim().toLowerCase()),
    );
    const affected = letterFields.some((field) =>
      removedFields.has(field.trim().toLowerCase()),
    );
    if (affected) {
      const remainingFields = letterFields.filter((field) => {
        const key = field.trim().toLowerCase();
        return (
          attachments.some(
            (attachment) => attachment.field.trim().toLowerCase() === key,
          ) ||
          card.answers.some(
            (answer) => answer.question.trim().toLowerCase() === key,
          )
        );
      });
      letter = remainingFields.length
        ? { ...letter, fields: remainingFields }
        : null;
    }
  }
  return {
    ...card,
    attachments,
    ...(attachmentReceipt ? { attachmentReceipt } : {}),
    letter,
  };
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
  if (
    snapshotReview.answers.length ||
    !currentReview ||
    !currentReview.answers.length
  ) {
    return snapshotReview;
  }
  // Never merge answers or pageUrl from a different origin (e.g. a paywalled
  // aggregator primary tab) onto a submitted employer auxiliary-tab snapshot.
  const snapshotOrigin = originOfUrl(snapshotReview.pageUrl);
  const currentOrigin = originOfUrl(currentReview.pageUrl);
  if (snapshotOrigin && currentOrigin && snapshotOrigin !== currentOrigin) {
    return snapshotReview;
  }
  // Preserve currentReview's answers when the final submit step showed no
  // text fields, while always honoring the send snapshot's exact attachment
  // list (including explicit [] so excluded attachments are never revived).
  return {
    ...currentReview,
    attachments: snapshotReview.attachments,
    ...(snapshotReview.attachmentReceipt
      ? { attachmentReceipt: snapshotReview.attachmentReceipt }
      : {}),
  };
}
