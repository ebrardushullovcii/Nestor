import {
  resumeDocumentReference,
  type ApplicationResumeArtifact,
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

type AttachmentIdentityInput = {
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
};

type AttachmentIdentityState = {
  documentId: string | undefined;
  savedSha256: string | undefined;
  label: string;
};

export function resolveAttachmentIdentity(input: AttachmentIdentityInput): {
  label: string;
  documentId?: string;
  savedSha256?: string;
} {
  const identity = {
    documentId: input.documentId,
    savedSha256: input.savedSha256?.toLowerCase(),
    label: input.label?.trim() || "",
  };
  const lowerName = input.fileName.toLowerCase();
  resolveExplicitAttachment(input, identity);

  // 2. Prior receipt fallback SECOND: when documentId is present, only match
  // the exact same documentId so a regenerated same-filename resume never
  // inherits an older attempt's SHA-256.
  const { origin, priorReceipts, field } = input;
  const priorMatch = priorReceipts?.find((receipt) => {
    if (origin && receipt.origin && receipt.origin !== origin) return false;
    if (identity.documentId) {
      return receipt.documentId === identity.documentId;
    }
    return receipt.fileName.toLowerCase() === lowerName;
  });
  if (priorMatch) {
    identity.documentId ??= priorMatch.documentId;
    identity.savedSha256 ??= priorMatch.savedSha256?.toLowerCase();
    if (!identity.label) identity.label = priorMatch.label;
  }

  applyAttachmentFilenameFallback(input, identity, lowerName, priorMatch);

  return {
    label: identity.label || field.trim() || "Resume",
    ...(identity.documentId ? { documentId: identity.documentId } : {}),
    ...(identity.savedSha256 ? { savedSha256: identity.savedSha256 } : {}),
  };
}

function resolveExplicitAttachment(
  {
    currentArtifact,
    findResumeArtifact,
    attempt,
    attachmentArtifacts,
  }: AttachmentIdentityInput,
  identity: AttachmentIdentityState,
): void {
  // 1. Authoritative explicit documentId resolution FIRST.
  const reference = resumeDocumentReference(identity.documentId);
  if (reference) {
    const { artifactId, format } = reference;
    const matchedArtifact =
      currentArtifact.id === artifactId
        ? currentArtifact
        : findResumeArtifact(artifactId, attempt);
    const file = format === "docx" ? matchedArtifact?.docx : matchedArtifact;
    identity.savedSha256 ??= file?.sha256?.toLowerCase();
    if (!identity.label) identity.label = "Your CV";
  }
  if (identity.documentId?.startsWith(ASSET_DOCUMENT_PREFIX)) {
    const assetId = identity.documentId.slice(ASSET_DOCUMENT_PREFIX.length);
    const matchedAsset = attachmentArtifacts.find(
      (asset) => asset.assetId === assetId,
    );
    if (matchedAsset) {
      identity.savedSha256 ??= matchedAsset.sha256.toLowerCase();
      if (!identity.label) identity.label = matchedAsset.prompt;
    }
  }
}

function applyAttachmentFilenameFallback(
  {
    allowCurrentArtifactFilenameFallback,
    currentArtifact,
    attachmentArtifacts,
  }: AttachmentIdentityInput,
  identity: AttachmentIdentityState,
  lowerName: string,
  priorMatch: ApplicationUploadReceipt | undefined,
): void {
  // 3. Filename fallback ONLY when explicitly allowed and not matched against
  // a retained/unlabeled prior receipt (live uploads always carry documentId).
  if (
    !identity.documentId &&
    allowCurrentArtifactFilenameFallback &&
    !priorMatch
  ) {
    if (currentArtifact.fileName.toLowerCase() === lowerName) {
      identity.documentId = `${RESUME_DOCUMENT_PREFIX}${currentArtifact.id}`;
      identity.savedSha256 ??= currentArtifact.sha256?.toLowerCase();
      if (!identity.label) identity.label = "Your CV";
    } else {
      const matchedAsset = attachmentArtifacts.find(
        (asset) => asset.fileName.toLowerCase() === lowerName,
      );
      if (matchedAsset) {
        identity.documentId = `${ASSET_DOCUMENT_PREFIX}${matchedAsset.assetId}`;
        identity.savedSha256 ??= matchedAsset.sha256.toLowerCase();
        if (!identity.label) identity.label = matchedAsset.prompt;
      }
    }
  }
}
