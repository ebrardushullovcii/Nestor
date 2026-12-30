import {
  ApplicationUploadReceiptSchema,
  normalizeFormQuestionPrompt,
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

const RESUME_DOCUMENT_PREFIX = "document_resume_";
const ASSET_DOCUMENT_PREFIX = "document_asset_";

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
    const current = reference?.format === "docx" ? selected.docx : selected;
    const version =
      !reference ||
      (reference.artifactId === selected.id &&
        (!digest || digest === current?.sha256?.toLowerCase()))
        ? selected
        : findEarlier(reference.artifactId, digest);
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

function pageUrlFromFieldKey(fieldKey: string | undefined): string | undefined {
  if (!fieldKey) return undefined;
  return sanitizePageUrl(fieldKey.split("|")[0]);
}

function sameNonEmptyPrompt(
  left: string | undefined,
  right: string | undefined,
): boolean {
  const a = normalizeFormQuestionPrompt(left ?? "");
  const b = normalizeFormQuestionPrompt(right ?? "");
  return a.length > 0 && a === b;
}

function resolveAttachmentIdentity(input: {
  fileName: string;
  field: string;
  label?: string;
  documentId?: string;
  savedSha256?: string;
  origin?: string;
  attempt: number;
  allowCurrentArtifactFilenameFallback: boolean;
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
    allowCurrentArtifactFilenameFallback,
    currentArtifact,
    attachmentArtifacts,
    findResumeArtifact,
    priorReceipts,
  } = input;
  let documentId = input.documentId;
  let savedSha256 = input.savedSha256?.toLowerCase();
  let label = input.label?.trim() || "";
  const lowerName = fileName.toLowerCase();

  // 1. Authoritative explicit documentId resolution FIRST.
  const reference = resumeDocumentReference(documentId);
  if (reference) {
    const { artifactId, format } = reference;
    const matchedArtifact =
      currentArtifact.id === artifactId
        ? currentArtifact
        : findResumeArtifact(artifactId, attempt);
    const file = format === "docx" ? matchedArtifact?.docx : matchedArtifact;
    savedSha256 ??= file?.sha256?.toLowerCase();
    if (!label) label = "Your CV";
  }
  if (documentId?.startsWith(ASSET_DOCUMENT_PREFIX)) {
    const assetId = documentId.slice(ASSET_DOCUMENT_PREFIX.length);
    const matchedAsset = attachmentArtifacts.find(
      (asset) => asset.assetId === assetId,
    );
    if (matchedAsset) {
      savedSha256 ??= matchedAsset.sha256.toLowerCase();
      if (!label) label = matchedAsset.prompt;
    }
  }

  // 2. Prior receipt fallback SECOND: when documentId is present, only match
  // the exact same documentId so a regenerated same-filename resume never
  // inherits an older attempt's SHA-256.
  const priorMatch = priorReceipts?.find((receipt) => {
    if (origin && receipt.origin && receipt.origin !== origin) return false;
    if (documentId) {
      return receipt.documentId === documentId;
    }
    return receipt.fileName.toLowerCase() === lowerName;
  });
  if (priorMatch) {
    documentId ??= priorMatch.documentId;
    savedSha256 ??= priorMatch.savedSha256?.toLowerCase();
    if (!label) label = priorMatch.label;
  }

  // 3. Filename fallback ONLY when explicitly allowed and not matched against
  // a retained/unlabeled prior receipt (live uploads always carry documentId).
  if (!documentId && allowCurrentArtifactFilenameFallback && !priorMatch) {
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
 * Collect verified per-application upload receipts across all earlier attempts,
 * independent of `keptPage` so an interrupted or stopped intermediate attempt
 * cannot erase an earlier attempt's verified upload record, while explicit
 * deletions/rejections/replacements durably invalidate prior receipts.
 * Fails closed when a receipt has no known origin.
 */
export function collectVerifiedUploadReceipts(input: {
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
}): ApplicationUploadReceipt[] {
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
        filterInvalidatedUploadReceipts(
          [parsed],
          entry.invalidatedUploadReceipts,
        ).length > 0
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
