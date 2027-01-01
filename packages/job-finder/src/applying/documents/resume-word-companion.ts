import { readFile } from "node:fs/promises";
import {
  ApplicationResumeDocxArtifactSchema,
  type ApplicationResumeArtifact,
} from "@nestor/contracts";
import type {
  JobFinderDocumentManager,
  RenderedLetterArtifact,
} from "../../shared/workspace-service-contracts";
import { sha256Of } from "./resume-file-identity";

const DOCX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export function docxFileNameFromPdf(pdfFileName: string): string | undefined {
  const trimmed = pdfFileName.trim();
  if (!/\.pdf$/iu.test(trimmed)) return undefined;
  return trimmed.replace(/\.pdf$/iu, ".docx");
}

export async function loadVerifiedSavedDocx(
  docx: ApplicationResumeArtifact["docx"],
  expectedSha256?: string | null,
): Promise<Extract<RenderedLetterArtifact, { ok: true }> | null> {
  if (!docx) return null;
  const targetSha = docx.sha256.toLowerCase();
  if (expectedSha256 && targetSha !== expectedSha256.toLowerCase()) {
    return null;
  }
  const bytes = await readFile(docx.filePath).catch(() => null);
  if (!bytes || sha256Of(bytes) !== targetSha) return null;
  return {
    ok: true,
    fileName: docx.fileName,
    mimeType: DOCX_MIME_TYPE,
    storagePath: docx.filePath,
    sha256: targetSha,
  };
}

export async function retainOriginalDocxFile(input: {
  fileName: string;
  filePath: string;
  expectedSha256: string | null | undefined;
  documentManager: JobFinderDocumentManager;
}): Promise<RenderedLetterArtifact> {
  const rawBytes = await readFile(input.filePath);
  const rawSha = sha256Of(rawBytes);
  if (input.expectedSha256 && rawSha !== input.expectedSha256.toLowerCase()) {
    throw new Error("Original resume changed — import it again in Profile.");
  }
  if (input.documentManager.retainResumeDocxArtifact) {
    const retained = await input.documentManager.retainResumeDocxArtifact({
      fileName: input.fileName,
      bytes: rawBytes,
    });
    if (!retained.ok) return retained;
    if (retained.sha256.toLowerCase() !== rawSha) {
      throw new Error("Original Word resume copy did not match source bytes.");
    }
    return {
      ...retained,
      sha256: rawSha,
    };
  }
  return {
    ok: true,
    fileName: input.fileName,
    mimeType: DOCX_MIME_TYPE,
    storagePath: input.filePath,
    sha256: rawSha,
  };
}

/** Render the resume's words once; format conversion never calls the writer. */
export function persistedResumeDocx(docx: RenderedLetterArtifact | null) {
  return docx?.ok
    ? ApplicationResumeDocxArtifactSchema.parse({
        fileName: docx.fileName,
        filePath: docx.storagePath,
        sha256: docx.sha256.toLowerCase(),
      })
    : undefined;
}
