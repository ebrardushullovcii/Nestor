import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  preferredUploadOrder,
  resumeDocumentReference,
  type ApplicationAttemptProgress,
  type ApplicationResumeArtifact,
  type ApplicationRow,
  type ApplicationReviewCard,
  type SentResume,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";

export const RESUME_DOCUMENT_PREFIX = "document_resume_";

type VerifiedResumeFile =
  | { kind: "pdf"; path: string; bytes: Buffer }
  | { kind: "docx"; path: string };

export function readArtifactDocx(
  artifact: ApplicationResumeArtifact | null | undefined,
) {
  const copy = artifact?.docx;
  return copy ? { ...copy, sha256: copy.sha256.toLowerCase() } : null;
}

function isPdfFile(file: { fileName: string }) {
  return /\.pdf$/iu.test(file.fileName);
}

function isDocxFile(file: { fileName: string }) {
  return /\.docx$/iu.test(file.fileName);
}

export function isPdfResumeAttachment(file: {
  fileName: string;
  documentId?: string | undefined;
}) {
  return (
    isPdfFile(file) &&
    (!file.documentId ||
      resumeDocumentReference(file.documentId)?.format === "pdf")
  );
}

export function isDocxResumeAttachment(
  file: {
    fileName: string;
    documentId?: string | undefined;
  },
  isKnownArtifact?: (id: string) => boolean,
) {
  return (
    isDocxFile(file) &&
    (!file.documentId ||
      resumeDocumentReference(file.documentId, isKnownArtifact)?.format ===
        "docx")
  );
}

export async function verifiedPdf(
  paths: string[],
  digest: string,
): Promise<{ path: string; bytes: Buffer } | null> {
  for (const candidate of new Set(paths)) {
    try {
      if (!path.isAbsolute(candidate)) continue;
      const file = await realpath(candidate);
      if (
        path.extname(file).toLowerCase() !== ".pdf" ||
        !(await stat(file)).isFile()
      )
        continue;
      const bytes = await readFile(file);
      if (
        bytes.subarray(0, 1024).includes("%PDF-") &&
        createHash("sha256").update(bytes).digest("hex") === digest
      )
        return { path: file, bytes };
    } catch {
      // A moved or deleted file can still have another archived copy.
    }
  }
  return null;
}

export async function verifiedDocx(
  paths: string[],
  digest: string,
): Promise<{ path: string } | null> {
  for (const candidate of new Set(paths)) {
    try {
      if (!path.isAbsolute(candidate)) continue;
      const file = await realpath(candidate);
      if (
        path.extname(file).toLowerCase() !== ".docx" ||
        !(await stat(file)).isFile()
      )
        continue;
      const bytes = await readFile(file);
      if (
        bytes.length >= 4 &&
        bytes[0] === 0x50 &&
        bytes[1] === 0x4b &&
        bytes[2] === 0x03 &&
        bytes[3] === 0x04 &&
        createHash("sha256").update(bytes).digest("hex") === digest
      )
        return { path: file };
    } catch {
      // A moved or deleted file can still have another archived copy.
    }
  }
  return null;
}

export async function resolveSentResume(
  store: ApplicationStore,
  application: ApplicationRow,
  receipt: SubmissionOutcomeRecord | null,
  attempt: number | undefined,
  card: ApplicationReviewCard | null,
): Promise<{
  metadata: SentResume;
  file: VerifiedResumeFile | null;
}> {
  const allAttachments = card?.attachments ?? [];
  const documentAttachments = allAttachments.filter(
    (file) => isPdfFile(file) || isDocxFile(file),
  );
  const artifact =
    attempt === undefined
      ? null
      : store.getResumeArtifact(application.id, attempt);
  // A nonstandard legacy Word asset ID must name a real résumé from this
  // application. Other Word assets (for example a cover letter) stay separate.
  const knownArtifact = (id: string) =>
    id === artifact?.id ||
    (attempt !== undefined &&
      Boolean(store.findResumeArtifact(application.id, id, attempt)?.docx));
  const resumeFiles = preferredUploadOrder(
    documentAttachments.filter(
      (file) =>
        isPdfResumeAttachment(file) ||
        isDocxResumeAttachment(file, knownArtifact),
    ),
  );
  const artifactHash = artifact?.sha256?.toLowerCase();
  const artifactDocx = readArtifactDocx(artifact);
  const preflightHash = receipt ? store.getSendResumeHash(receipt) : null;

  let attachmentFallback:
    | Pick<SentResume, "fileName" | "level" | "textContent">
    | undefined;
  let fallbackFromFreshUpload = false;

  for (const file of resumeFiles) {
    if (file.retained && fallbackFromFreshUpload) break;
    const fileDigest = file.savedSha256?.toLowerCase();
    if (file.retained && !fileDigest) {
      attachmentFallback ??= {
        fileName: file.fileName,
        level: null,
        textContent: null,
      };
      continue;
    }

    if (isDocxFile(file)) {
      const docxArtifactId =
        resumeDocumentReference(file.documentId, knownArtifact)?.artifactId ??
        null;
      const sameAttemptDocxId =
        artifact !== null &&
        artifactDocx !== null &&
        docxArtifactId !== null &&
        docxArtifactId === artifact.id;
      const upload =
        sameAttemptDocxId &&
        (fileDigest
          ? fileDigest === artifactDocx.sha256
          : file.fileName === artifactDocx.fileName)
          ? artifact
          : fileDigest && docxArtifactId && attempt !== undefined
            ? store.findResumeArtifact(
                application.id,
                docxArtifactId,
                attempt,
                fileDigest,
              )
            : null;
      const uploadDocx = readArtifactDocx(upload);
      const digest = fileDigest ?? uploadDocx?.sha256;
      if (!digest) {
        // An explicit Word resume upload (document_asset_<id>_docx) proves a
        // Word file went on the form, even on historical records without a
        // saved digest or persisted artifact.docx — never fall back to PDF.
        if (docxArtifactId !== null) {
          attachmentFallback ??= {
            fileName: file.fileName,
            level: null,
            textContent: null,
          };
          if (!file.retained) fallbackFromFreshUpload = true;
        }
        continue;
      }
      const archived = store.resumePathsByHash(application.jobId, digest);
      const candidates = [
        uploadDocx?.filePath,
        artifactDocx?.sha256 === digest ? artifactDocx.filePath : undefined,
      ].filter((filePath): filePath is string => Boolean(filePath));
      const docx = await verifiedDocx([...candidates, ...archived], digest);
      const source =
        upload ?? (artifactDocx?.sha256 === digest ? artifact : null);
      const metadata = {
        fileName: file.fileName,
        level: source?.level ?? null,
        textContent: source?.textContent ?? null,
      };
      if (docx) {
        return {
          file: { kind: "docx", path: docx.path },
          metadata: {
            ...metadata,
            provenance: "verified_sent_docx",
            available: true,
          },
        };
      }
      if (
        !attachmentFallback ||
        (!attachmentFallback.textContent && metadata.textContent)
      ) {
        attachmentFallback = metadata;
      }
      if (!file.retained) fallbackFromFreshUpload = true;
      continue;
    }

    const sameAttemptDocument =
      artifact &&
      file.documentId === RESUME_DOCUMENT_PREFIX + artifact.id &&
      file.fileName === artifact.fileName;
    const upload =
      sameAttemptDocument && (!fileDigest || fileDigest === artifactHash)
        ? artifact
        : fileDigest && file.documentId && attempt !== undefined
          ? store.findResumeArtifact(
              application.id,
              file.documentId.slice(RESUME_DOCUMENT_PREFIX.length),
              attempt,
              fileDigest,
            )
          : null;
    // A filename alone does not identify an upload. Older cards can still
    // link a fresh upload to the exact attempt's catalog document.
    const digest = fileDigest ?? upload?.sha256?.toLowerCase();
    if (!digest) continue;
    const archived = store.resumePathsByHash(application.jobId, digest);
    const candidates = [upload?.filePath, artifact?.filePath].filter(
      (filePath): filePath is string => Boolean(filePath),
    );
    const pdf = await verifiedPdf([...candidates, ...archived], digest);
    const source = upload ?? (artifactHash === digest ? artifact : null);
    const metadata = {
      fileName: file.fileName,
      level: source?.level ?? null,
      textContent: source?.textContent ?? null,
    };
    if (pdf) {
      return {
        file: { kind: "pdf", path: pdf.path, bytes: pdf.bytes },
        metadata: {
          ...metadata,
          provenance: "verified_sent_pdf",
          available: true,
        },
      };
    }
    if (
      !attachmentFallback ||
      (!attachmentFallback.textContent && metadata.textContent)
    ) {
      attachmentFallback = metadata;
    }
    if (!file.retained) fallbackFromFreshUpload = true;
  }

  // A retained upload without a digest and an upload whose bytes are missing
  // both take precedence over a different preparation.
  if (attachmentFallback) {
    return {
      file: null,
      metadata: {
        ...attachmentFallback,
        provenance: "unavailable",
        available: false,
      },
    };
  }

  const sentAt = receipt?.attemptedAt ?? application.submittedAt;
  const digest = preflightHash ?? artifactHash;
  const archivedProvenance = documentAttachments.length
    ? "archived_attachment_unconfirmed"
    : "archived_no_pdf_upload_recorded";
  if (digest) {
    const archived = store.resumePathsByHash(application.jobId, digest);
    const pdfCandidates = artifact
      ? [artifact.filePath, ...archived]
      : archived;
    const pdf = await verifiedPdf(pdfCandidates, digest);
    if (pdf) {
      const source = artifactHash === digest ? artifact : null;
      return {
        file: { kind: "pdf", path: pdf.path, bytes: pdf.bytes },
        metadata: {
          provenance: archivedProvenance,
          fileName: source?.fileName ?? path.basename(pdf.path),
          level: source?.level ?? null,
          available: true,
          matchesPreflightHash: digest === preflightHash,
          textContent: source?.textContent ?? null,
        },
      };
    }
    const docxCandidates = [
      artifactDocx?.sha256 === digest ? artifactDocx.filePath : undefined,
      ...archived,
    ].filter((filePath): filePath is string => Boolean(filePath));
    const docx = await verifiedDocx(docxCandidates, digest);
    if (docx) {
      const source = artifactDocx?.sha256 === digest ? artifact : null;
      return {
        file: { kind: "docx", path: docx.path },
        metadata: {
          provenance: archivedProvenance,
          fileName:
            (source ? artifactDocx?.fileName : undefined) ??
            path.basename(docx.path),
          level: source?.level ?? null,
          available: true,
          matchesPreflightHash: digest === preflightHash,
          textContent: source?.textContent ?? null,
        },
      };
    }
  }

  if (!preflightHash && sentAt) {
    for (const asset of store.resumePdfAssetsThrough(
      application.jobId,
      Date.parse(sentAt),
    )) {
      if (asset.sha256 === digest) continue;
      const pdf = await verifiedPdf([asset.filePath], asset.sha256);
      if (pdf) {
        return {
          file: { kind: "pdf", path: pdf.path, bytes: pdf.bytes },
          metadata: {
            provenance: archivedProvenance,
            fileName: path.basename(pdf.path),
            level: null,
            available: true,
            matchesPreflightHash: false,
            textContent: null,
          },
        };
      }
    }
  }

  const matchesPreflightPdf =
    !preflightHash || !artifactHash || artifactHash === preflightHash;
  const matchesPreflightDocx =
    Boolean(preflightHash) && artifactDocx?.sha256 === preflightHash;
  const source = matchesPreflightPdf || matchesPreflightDocx ? artifact : null;
  const fallbackFileName = matchesPreflightDocx
    ? (artifactDocx?.fileName ?? null)
    : (source?.fileName ?? resumeFiles[0]?.fileName ?? null);
  return {
    file: null,
    metadata: {
      provenance: "unavailable",
      available: false,
      fileName: fallbackFileName,
      level: source?.level ?? null,
      textContent: source?.textContent ?? null,
    },
  };
}

export function findEarlierPdfUpload(
  store: ApplicationStore,
  id: number,
  attempt: number,
  receipt: SubmissionOutcomeRecord,
  progress: ApplicationAttemptProgress | null | undefined,
) {
  const sends = progress?.sends ?? [];
  const current = sends.findIndex(
    (send) => send.sendCallId === receipt.idempotencyKey,
  );
  const earlierSends =
    current >= 0
      ? sends.slice(0, current)
      : sends.filter(
          ({ review }) =>
            Date.parse(review.preparedAt) < Date.parse(receipt.attemptedAt),
        );
  const candidates = [
    ...store.earlierAttemptProgress(id, attempt).flatMap((previous) =>
      (previous.sends ?? []).map(({ review }) => ({
        attempt: previous.attempt,
        review,
      })),
    ),
    ...earlierSends.map(({ review }) => ({ attempt, review })),
  ];
  for (const candidate of candidates.toReversed()) {
    if (candidate.attempt <= 0) continue;
    const file = candidate.review.attachments.find(
      (attachment) =>
        attachment.savedSha256 &&
        !attachment.retained &&
        (isPdfResumeAttachment(attachment) ||
          isDocxResumeAttachment(attachment)),
    );
    if (file)
      return {
        attempt: candidate.attempt,
        recordedAt: candidate.review.preparedAt,
        fileName: file.fileName,
      };
  }
  return undefined;
}
