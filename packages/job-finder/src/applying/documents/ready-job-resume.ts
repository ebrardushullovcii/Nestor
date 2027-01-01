import { readFile } from "node:fs/promises";
import {
  ApplicationResumeArtifactSchema,
  type ApplicationResumeArtifact,
  type CandidateProfile,
  type StoredResume,
  type SavedJob,
  type JobFinderSettings,
} from "@nestor/contracts";
import type { JobFinderDocumentManager } from "../../shared/workspace-service-contracts";
import { buildResumeRenderDocument } from "../../resumes/documents/resume-render-document";
import {
  applicationResumeSkills,
  applicationResumeText,
} from "./application-resume-content";
import { sha256Of } from "./resume-file-identity";

/** The identity of a ready resume Apply rendered without an approval. */
const DRAFT_RESUME_PREFIX = "job_resume_draft:";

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
