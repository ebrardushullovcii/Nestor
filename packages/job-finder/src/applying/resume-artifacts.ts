import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { win32 } from "node:path";
import {
  ApplicationResumeArtifactSchema,
  ApplicationResumeDocxArtifactSchema,
  type ApplicationResumeArtifact,
  type CandidateProfile,
  type StoredResume,
  type SavedJob,
  type JobFinderSettings,
  type ResumeRenderDocument,
} from "@nestor/contracts";
import type {
  JobFinderDocumentManager,
  RenderedLetterArtifact,
} from "../shared/workspace-service-contracts";
import { buildResumeRenderDocument } from "../resumes/resume-workspace-structure";

/** Imports use <milliseconds>_<original name> on disk. A reimport of a
 * working copy can put those storage prefixes in the profile name too. */
export function originalResumeFileName(
  resume: CandidateProfile["baseResume"],
): string {
  const stored = win32.basename(resume.storagePath ?? "");
  const original = win32.basename(resume.fileName.trim());
  // Keep the actual file type for a legacy or incomplete profile.
  const name =
    stored &&
    win32.extname(stored).toLowerCase() !==
      win32.extname(original).toLowerCase()
      ? stored
      : original || stored;
  return name.replace(/^(?:\d{13}_)+(?=[^.])/u, "");
}

/** The same identity and byte check for Apply, recovery and diagnostics. */
export async function loadOriginalResumeBytes(
  resume: CandidateProfile["baseResume"],
): Promise<Uint8Array> {
  if (!resume.id || !resume.storagePath || !resume.sha256)
    throw new Error(
      "Original resume unavailable — import it again in Profile.",
    );
  const bytes = await readFile(resume.storagePath);
  if (
    createHash("sha256").update(bytes).digest("hex") !==
    resume.sha256.toLowerCase()
  )
    throw new Error("Original resume changed — import it again in Profile.");
  return bytes;
}

/** Identifies this approval of this job's PDF, never a legacy export. */
export function approvedJobResumeIdentity(resume: StoredResume): string {
  if (
    resume.state !== "ready" ||
    !resume.approvedAt ||
    !resume.pdfPath ||
    !resume.pdfSha256
  )
    throw new Error("Approved resume unavailable");
  return `job_resume:${resume.jobId}:${resume.approvedAt}:${resume.pdfSha256.toLowerCase()}`;
}

export async function loadApprovedJobResumeBytes(
  resume: StoredResume,
  identity: string,
  digest: string,
): Promise<Uint8Array> {
  if (
    approvedJobResumeIdentity(resume) !== identity ||
    resume.pdfSha256?.toLowerCase() !== digest
  )
    throw new Error("Approved resume changed");
  const bytes = await readFile(resume.pdfPath!);
  if (createHash("sha256").update(bytes).digest("hex") !== digest)
    throw new Error("Attachment changed");
  return bytes;
}

/** The identity of a ready resume Apply rendered without an approval. */
const DRAFT_RESUME_PREFIX = "job_resume_draft:";

const sha256Of = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");

/** The same included words given to the file renderer, in reading order. */
export function applicationResumeText(document: ResumeRenderDocument): string {
  return [
    document.fullName,
    document.headline,
    document.location,
    ...document.contactItems.map((item) => item.text),
    ...document.sections.flatMap((section) => [
      section.label,
      section.text,
      ...section.bullets.map((bullet) => bullet.text),
      ...section.entries.flatMap((entry) => {
        const hasStructuredHeader = Boolean(
          entry.title?.trim() || entry.subtitle?.trim(),
        );
        return [
          ...(hasStructuredHeader
            ? [entry.title, entry.subtitle, entry.location, entry.dateRange]
            : [entry.heading]),
          entry.summary,
          ...entry.bullets.map((bullet) => bullet.text),
        ];
      }),
    ]),
  ]
    .filter((text): text is string => Boolean(text?.trim()))
    .join("\n");
}

/** Skill tokens listed in the rendered resume's skills sections, deduplicated in order. */
export function applicationResumeSkills(
  document: ResumeRenderDocument,
): string[] {
  const seen = new Set<string>();
  const skills: string[] = [];
  const addLine = (raw: string | null | undefined) => {
    const trimmed = raw?.trim();
    if (!trimmed) return;
    // Strip leading category labels like "Languages:" or "Core Skills:"
    const withoutPrefix = trimmed.replace(/^[A-Za-z0-9 &/+()-]{2,40}:\s*/u, "");
    for (const part of withoutPrefix.split(/[,;•·|\n]+/u)) {
      const cleaned = part.replace(/^[-*–—\s]+|[-*–—\s]+$/gu, "").trim();
      if (!cleaned || cleaned.length > 80) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      skills.push(cleaned);
    }
  };
  for (const section of document.sections) {
    if (section.kind !== "skills") continue;
    addLine(section.text);
    for (const bullet of section.bullets) addLine(bullet.text);
    for (const entry of section.entries) {
      addLine(entry.summary);
      for (const bullet of entry.bullets) addLine(bullet.text);
    }
  }
  return skills;
}

/**
 * A ready resume the person has not approved, rendered for this application
 * the way approval renders it: the same words, template and PDF renderer. A
 * continuation keeps the file it already attached while the words match.
 */
export async function renderReadyJobResume(input: {
  resume: StoredResume;
  profile: CandidateProfile;
  job: SavedJob;
  settings: JobFinderSettings;
  documentManager: JobFinderDocumentManager;
  existingArtifact?: ApplicationResumeArtifact | null;
  signal?: AbortSignal;
}): Promise<ApplicationResumeArtifact> {
  const { resume } = input;
  if (resume.state !== "ready" || !resume.draft)
    throw new Error("This job's resume is still being written.");
  const renderDocument = buildResumeRenderDocument(input.profile, resume.draft);
  const templateId = resume.draft.templateId;
  const id = `resume_${resume.jobId}_draft_${sha256Of(JSON.stringify({ renderDocument, templateId }))}`;
  const existing = input.existingArtifact;
  const skills = applicationResumeSkills(renderDocument);
  if (existing?.id === id && existing.sha256) {
    const bytes = await readFile(existing.filePath).catch(() => null);
    if (bytes && sha256Of(bytes) === existing.sha256.toLowerCase())
      return {
        ...existing,
        textContent: applicationResumeText(renderDocument),
        ...(skills.length > 0 ? { skills } : {}),
      };
  }
  const rendered = await input.documentManager.renderResumeArtifact({
    job: input.job,
    profile: input.profile,
    renderDocument,
    templateId,
    settings: { ...input.settings, resumeFormat: "pdf" },
    purpose: "application",
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (
    rendered.format !== "pdf" ||
    !rendered.storagePath ||
    !rendered.fileName ||
    !rendered.sha256
  )
    throw new Error("The resume could not be rendered as PDF.");
  return ApplicationResumeArtifactSchema.parse({
    id,
    jobId: String(resume.jobId),
    source: "tailored_export",
    sourceDocumentId: null,
    exportArtifactId: `${DRAFT_RESUME_PREFIX}${resume.jobId}:${rendered.sha256.toLowerCase()}`,
    fileName: rendered.fileName,
    filePath: rendered.storagePath,
    sha256: rendered.sha256,
    approvedAt: null,
    level: resume.level,
    textContent: applicationResumeText(renderDocument),
    ...(skills.length > 0 ? { skills } : {}),
  });
}

/** Whether a prepared form's resume file is one Apply rendered from an unapproved draft. */
export function isReadyJobResumeIdentity(id: string): boolean {
  return id.startsWith(DRAFT_RESUME_PREFIX);
}

const DOCX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function docxFileNameFromPdf(pdfFileName: string): string | undefined {
  const trimmed = pdfFileName.trim();
  if (!/\.pdf$/iu.test(trimmed)) return undefined;
  return trimmed.replace(/\.pdf$/iu, ".docx");
}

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

  if (artifact.approvedAt) {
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

  const draftPrefix = `resume_${resume.jobId}_draft_`;
  if (artifact.id.startsWith(draftPrefix) && templateId) {
    const expectedId = `${draftPrefix}${sha256Of(
      JSON.stringify({ renderDocument, templateId }),
    )}`;
    return artifact.id === expectedId;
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

async function loadVerifiedSavedDocx(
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

async function retainOriginalDocxFile(input: {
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
export async function renderApplicationResume(input: {
  artifact: ApplicationResumeArtifact;
  resume: StoredResume;
  profile: CandidateProfile;
  job: SavedJob;
  settings: JobFinderSettings;
  documentManager: JobFinderDocumentManager;
  existingArtifact?: ApplicationResumeArtifact | null;
  signal?: AbortSignal;
}): Promise<{
  artifact: ApplicationResumeArtifact;
  docx: RenderedLetterArtifact | null;
}> {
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

  let artifact = sourceArtifact;
  if (!/\.pdf$/iu.test(artifact.fileName)) {
    if (!currentRenderDocument)
      throw new Error("The resume has no readable content to render as PDF.");
    const templateId =
      input.resume.draft?.templateId ?? input.settings.resumeTemplateId;
    const identity = `${artifact.id}_pdf_${sha256Of(JSON.stringify({ renderDocument: currentRenderDocument, templateId }))}`;
    const existing = input.existingArtifact;
    const existingBytes =
      existing?.id === identity && existing.approvedAt === artifact.approvedAt
        ? await readFile(existing.filePath).catch(() => null)
        : null;
    if (
      existing &&
      existingBytes &&
      existing.sha256 &&
      sha256Of(existingBytes) === existing.sha256.toLowerCase()
    ) {
      artifact = existing;
    } else {
      const rendered = await input.documentManager.renderResumeArtifact({
        job: input.job,
        profile: input.profile,
        renderDocument: currentRenderDocument,
        templateId,
        settings: { ...input.settings, resumeFormat: "pdf" },
        purpose: "application",
        ...(input.signal ? { signal: input.signal } : {}),
      });
      if (
        rendered.format !== "pdf" ||
        !rendered.storagePath ||
        !rendered.fileName ||
        !rendered.sha256
      )
        throw new Error("The resume could not be rendered as PDF.");
      artifact = {
        ...artifact,
        id: identity,
        fileName: rendered.fileName,
        filePath: rendered.storagePath,
        sha256: rendered.sha256,
      };
    }
  }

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
      isOriginalUpload &&
      currentDocMatchesArtifact &&
      input.profile.baseResume.storagePath &&
      input.profile.baseResume.fileName &&
      /\.docx$/iu.test(input.profile.baseResume.fileName)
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
      if (
        currentRenderDocument &&
        input.documentManager.renderResumeDocxArtifact
      ) {
        const targetDocxFileName = docxFileNameFromPdf(artifact.fileName);
        docx = await input.documentManager.renderResumeDocxArtifact({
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

  const persistedDocx = docx?.ok
    ? ApplicationResumeDocxArtifactSchema.parse({
        fileName: docx.fileName,
        filePath: docx.storagePath,
        sha256: docx.sha256.toLowerCase(),
      })
    : undefined;
  const artifactWithoutDocx: ApplicationResumeArtifact = { ...artifact };
  delete artifactWithoutDocx.docx;
  const resolvedTextContent = isOriginalUpload
    ? (existingText ?? (currentDocMatchesArtifact ? originalText : null))
    : (existingText ??
      (currentDocMatchesArtifact && currentRenderDocument
        ? applicationResumeText(currentRenderDocument)
        : null));
  // A retained file keeps its own provenance even after the draft changes.
  const writerInferences =
    artifact.writerInferences ??
    (!isOriginalUpload && currentDocMatchesArtifact
      ? input.resume.draft?.writerReview?.lines
          .filter((line) => line.inferred)
          .map(({ writtenText, assumption }) => ({ writtenText, assumption }))
      : undefined);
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
