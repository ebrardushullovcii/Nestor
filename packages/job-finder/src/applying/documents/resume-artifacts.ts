import { readFile } from "node:fs/promises";
import {
  type ApplicationResumeArtifact,
  type CandidateProfile,
  type StoredResume,
  type ResumeRenderDocument,
} from "@nestor/contracts";
import type { RenderedLetterArtifact } from "../../shared/workspace-service-contracts";
import {
  applicationResumeSkills,
  applicationResumeText,
} from "./application-resume-content";
import { buildResumeRenderDocument } from "../../resumes/documents/resume-render-document";

import {
  approvedJobResumeIdentity,
  originalResumeFileName,
  sha256Of,
} from "./resume-file-identity";

import {
  docxFileNameFromPdf,
  loadVerifiedSavedDocx,
  retainOriginalDocxFile,
  persistedResumeDocx,
} from "./resume-word-companion";
import {
  preparePdfRender,
  matchesCachedPdf,
  verifyCachedPdf,
  applyRenderedPdf,
  type ApplicationResumeRenderInput,
} from "./application-resume-pdf";

function plainTextRenderDocument(text: string): ResumeRenderDocument {
  return {
    // Original / plain-text copies keep their complete text, including identity.
    fullName: "",
    headline: null,
    location: null,
    contactItems: [],
    sections: [
      {
        id: "original",
        kind: "summary" as const,
        label: "",
        text,
        bullets: [],
        entries: [],
      },
    ],
  };
}

function matchesCurrentBaseResume(
  artifact: ApplicationResumeArtifact,
  baseResume: CandidateProfile["baseResume"],
): boolean {
  if (artifact.source !== "original_upload") return false;
  if (
    artifact.sourceDocumentId &&
    baseResume.id &&
    artifact.sourceDocumentId !== baseResume.id
  ) {
    return false;
  }
  const baseSha = baseResume.sha256?.trim().toLowerCase();
  if (baseSha) {
    const artifactSha = artifact.sha256?.trim().toLowerCase();
    if (artifactSha === baseSha) return true;
    if (artifact.docx?.sha256.trim().toLowerCase() === baseSha) return true;
    if (artifact.id.toLowerCase().includes(`_${baseSha}_pdf_`)) return true;
    return false;
  }
  return true;
}

function matchesCurrentDraftRenderDocument(input: {
  artifact: ApplicationResumeArtifact;
  resume: StoredResume;
  renderDocument: ResumeRenderDocument | null;
  templateId: string | null;
}): boolean {
  const { artifact, resume, renderDocument, templateId } = input;
  if (artifact.source !== "tailored_export") return false;
  if (!renderDocument || !resume.draft) return false;

  const recordedText = artifact.textContent?.trim();
  if (
    recordedText &&
    applicationResumeText(renderDocument).trim() !== recordedText
  ) {
    return false;
  }

  if (artifact.approvedAt) return matchesCurrentApproval(artifact, resume);

  const draftPrefix = `resume_${resume.jobId}_draft_`;
  if (artifact.id.startsWith(draftPrefix) && templateId) {
    const expectedId = `${draftPrefix}${sha256Of(
      JSON.stringify({ renderDocument, templateId }),
    )}`;
    return artifact.id === expectedId;
  }

  return true;
}

function matchesCurrentApproval(
  artifact: ApplicationResumeArtifact,
  resume: StoredResume,
): boolean {
  if (resume.state && resume.state !== "ready") return false;
  if (resume.approvedAt !== artifact.approvedAt) return false;
  if (
    artifact.sha256 &&
    resume.pdfSha256 &&
    resume.pdfSha256.toLowerCase() !== artifact.sha256.toLowerCase()
  ) {
    return false;
  }
  if (artifact.exportArtifactId?.startsWith("job_resume:")) {
    if (
      !resume.pdfPath ||
      !resume.pdfSha256 ||
      approvedJobResumeIdentity(resume) !== artifact.exportArtifactId
    ) {
      return false;
    }
  }
  return true;
}

function matchesExistingArtifact(
  artifact: ApplicationResumeArtifact,
  existing: ApplicationResumeArtifact | null | undefined,
): existing is ApplicationResumeArtifact {
  if (!existing) return false;
  if (existing.id !== artifact.id) return false;
  if (existing.approvedAt !== artifact.approvedAt) return false;
  if (existing.source !== artifact.source) return false;
  if (
    artifact.sha256 &&
    existing.sha256 &&
    existing.sha256.toLowerCase() !== artifact.sha256.toLowerCase()
  ) {
    return false;
  }
  if (
    artifact.exportArtifactId !== undefined &&
    existing.exportArtifactId !== undefined &&
    existing.exportArtifactId !== artifact.exportArtifactId
  ) {
    return false;
  }
  return true;
}

/** Render the resume's words once; format conversion never calls the writer. */
export async function renderApplicationResume(
  input: ApplicationResumeRenderInput,
): Promise<{
  artifact: ApplicationResumeArtifact;
  docx: RenderedLetterArtifact | null;
}> {
  const render = describeResumeRender(input);
  const {
    sourceArtifact,
    isOriginalUpload,
    isOriginalDocxSource,
    currentRenderDocument,
  } = render;

  let artifact = sourceArtifact;
  if (!/\.pdf$/iu.test(artifact.fileName)) {
    const { identity, existing, request } = preparePdfRender(
      input,
      artifact,
      currentRenderDocument,
    );
    const existingBytes = matchesCachedPdf(existing, identity, artifact)
      ? await readFile(existing.filePath).catch(() => null)
      : null;
    if (verifyCachedPdf(existing, existingBytes)) {
      artifact = existing;
    } else {
      const rendered =
        await input.documentManager.renderResumeArtifact(request());
      artifact = applyRenderedPdf(artifact, identity, rendered);
    }
  }

  const {
    existingText,
    currentDocMatchesArtifact,
    savedDocxCandidate,
    expectedOriginalDocxSha,
  } = describeWordCompanion(input, artifact, render);
  let docx: RenderedLetterArtifact | null = await loadVerifiedSavedDocx(
    savedDocxCandidate,
    expectedOriginalDocxSha,
  );

  if (!docx) {
    if (isOriginalDocxSource) {
      docx = await retainOriginalDocxFile({
        fileName: sourceArtifact.fileName,
        filePath: sourceArtifact.filePath,
        expectedSha256: sourceArtifact.sha256,
        documentManager: input.documentManager,
      });
    } else if (
      canRetainProfileDocx(
        input.profile.baseResume,
        isOriginalUpload,
        currentDocMatchesArtifact,
      )
    ) {
      try {
        docx = await retainOriginalDocxFile({
          fileName: originalResumeFileName(input.profile.baseResume),
          filePath: input.profile.baseResume.storagePath,
          expectedSha256: input.profile.baseResume.sha256,
          documentManager: input.documentManager,
        });
      } catch {
        docx = null;
      }
    }

    if (!docx && currentDocMatchesArtifact) {
      if (canRenderCurrentDocx(input, currentRenderDocument)) {
        const targetDocxFileName = docxFileNameFromPdf(artifact.fileName);
        docx = await input.documentManager.renderResumeDocxArtifact!({
          renderDocument: currentRenderDocument,
          profile: input.profile,
          ...(targetDocxFileName ? { fileName: targetDocxFileName } : {}),
        });
      }
    } else if (
      !docx &&
      !savedDocxCandidate &&
      existingText &&
      input.documentManager.renderResumeDocxArtifact
    ) {
      // Legacy prepared snapshots without a saved DOCX render strictly from the
      // snapshot's own recorded text and PDF stem, never mixing in newer edits.
      docx = await input.documentManager.renderResumeDocxArtifact({
        renderDocument: plainTextRenderDocument(existingText),
        profile: { ...input.profile, fullName: "" },
        fileName: docxFileNameFromPdf(artifact.fileName) ?? "resume.docx",
      });
    }
  }

  return finalizeApplicationResume(input, artifact, render, {
    docx,
    existingText,
    currentDocMatchesArtifact,
  });
}

function describeResumeRender(input: ApplicationResumeRenderInput) {
  const sourceArtifact = input.artifact;
  const isOriginalUpload = sourceArtifact.source === "original_upload";
  const isOriginalDocxSource =
    isOriginalUpload && /\.docx$/iu.test(sourceArtifact.fileName);
  const originalText = input.profile.baseResume.textContent?.trim() || null;
  const baseResumeMatches = isOriginalUpload
    ? matchesCurrentBaseResume(sourceArtifact, input.profile.baseResume)
    : false;
  const draftRenderDocument = input.resume.draft
    ? buildResumeRenderDocument(input.profile, input.resume.draft)
    : null;
  const currentRenderDocument = isOriginalUpload
    ? baseResumeMatches && originalText
      ? plainTextRenderDocument(originalText)
      : sourceArtifact.textContent?.trim()
        ? plainTextRenderDocument(sourceArtifact.textContent.trim())
        : null
    : draftRenderDocument;

  return {
    sourceArtifact,
    isOriginalUpload,
    isOriginalDocxSource,
    originalText,
    baseResumeMatches,
    draftRenderDocument,
    currentRenderDocument,
  };
}

function describeWordCompanion(
  input: ApplicationResumeRenderInput,
  artifact: ApplicationResumeArtifact,
  {
    isOriginalUpload,
    baseResumeMatches,
    draftRenderDocument,
    isOriginalDocxSource,
    sourceArtifact,
  }: ReturnType<typeof describeResumeRender>,
) {
  const existingText = artifact.textContent?.trim() || null;
  const currentDocMatchesArtifact = isOriginalUpload
    ? baseResumeMatches
    : matchesCurrentDraftRenderDocument({
        artifact,
        resume: input.resume,
        renderDocument: draftRenderDocument,
        templateId: input.resume.draft?.templateId ?? null,
      });

  const savedDocxCandidate =
    artifact.docx ??
    (matchesExistingArtifact(artifact, input.existingArtifact)
      ? input.existingArtifact.docx
      : undefined);
  const expectedOriginalDocxSha = isOriginalDocxSource
    ? sourceArtifact.sha256
    : null;
  return {
    existingText,
    currentDocMatchesArtifact,
    savedDocxCandidate,
    expectedOriginalDocxSha,
  };
}

function finalizeApplicationResume(
  input: ApplicationResumeRenderInput,
  artifact: ApplicationResumeArtifact,
  {
    isOriginalUpload,
    originalText,
    currentRenderDocument,
  }: ReturnType<typeof describeResumeRender>,
  {
    docx,
    existingText,
    currentDocMatchesArtifact,
  }: {
    docx: RenderedLetterArtifact | null;
    existingText: string | null;
    currentDocMatchesArtifact: boolean;
  },
) {
  const persistedDocx = persistedResumeDocx(docx);
  const artifactWithoutDocx: ApplicationResumeArtifact = { ...artifact };
  delete artifactWithoutDocx.docx;
  const resolvedTextContent = isOriginalUpload
    ? (existingText ?? (currentDocMatchesArtifact ? originalText : null))
    : (existingText ??
      (currentDocMatchesArtifact && currentRenderDocument
        ? applicationResumeText(currentRenderDocument)
        : null));
  // A retained file keeps its own provenance even after the draft changes.
  const writerInferences = resolveWriterInferences(
    artifact,
    input.resume,
    isOriginalUpload,
    currentDocMatchesArtifact,
  );
  const extractedSkills =
    artifact.skills && artifact.skills.length > 0
      ? artifact.skills
      : currentDocMatchesArtifact &&
          currentRenderDocument &&
          artifact.source !== "original_upload"
        ? applicationResumeSkills(currentRenderDocument)
        : [];
  return {
    artifact: {
      ...artifactWithoutDocx,
      ...(persistedDocx ? { docx: persistedDocx } : {}),
      textContent: resolvedTextContent,
      ...(writerInferences?.length ? { writerInferences } : {}),
      ...(extractedSkills.length > 0 ? { skills: extractedSkills } : {}),
    },
    docx,
  };
}

function canRetainProfileDocx(
  baseResume: CandidateProfile["baseResume"],
  isOriginalUpload: boolean,
  currentDocMatchesArtifact: boolean,
): baseResume is CandidateProfile["baseResume"] & { storagePath: string } {
  return Boolean(
    isOriginalUpload &&
    currentDocMatchesArtifact &&
    baseResume.storagePath &&
    baseResume.fileName &&
    /\.docx$/iu.test(baseResume.fileName),
  );
}

function canRenderCurrentDocx(
  input: ApplicationResumeRenderInput,
  currentRenderDocument: ResumeRenderDocument | null,
): currentRenderDocument is ResumeRenderDocument {
  return !!(
    currentRenderDocument && input.documentManager.renderResumeDocxArtifact
  );
}

function resolveWriterInferences(
  artifact: ApplicationResumeArtifact,
  resume: StoredResume,
  isOriginalUpload: boolean,
  currentDocMatchesArtifact: boolean,
) {
  return (
    artifact.writerInferences ??
    (!isOriginalUpload && currentDocMatchesArtifact
      ? resume.draft?.writerReview?.lines
          .filter((line) => line.inferred)
          .map(({ writtenText, assumption }) => ({ writtenText, assumption }))
      : undefined)
  );
}
