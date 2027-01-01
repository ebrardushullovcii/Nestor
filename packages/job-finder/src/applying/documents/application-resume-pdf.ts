import type {
  ApplicationResumeArtifact,
  CandidateProfile,
  JobFinderSettings,
  ResumeRenderDocument,
  SavedJob,
  StoredResume,
} from "@nestor/contracts";
import type { JobFinderDocumentManager } from "../../shared/workspace-service-contracts";
import { sha256Of } from "./resume-file-identity";

export type ApplicationResumeRenderInput = {
  artifact: ApplicationResumeArtifact;
  resume: StoredResume;
  profile: CandidateProfile;
  job: SavedJob;
  settings: JobFinderSettings;
  documentManager: JobFinderDocumentManager;
  existingArtifact?: ApplicationResumeArtifact | null;
  signal?: AbortSignal;
};

export function preparePdfRender(
  input: ApplicationResumeRenderInput,
  artifact: ApplicationResumeArtifact,
  currentRenderDocument: ResumeRenderDocument | null,
) {
  if (!currentRenderDocument)
    throw new Error("The resume has no readable content to render as PDF.");
  const templateId =
    input.resume.draft?.templateId ?? input.settings.resumeTemplateId;
  const identity = `${artifact.id}_pdf_${sha256Of(JSON.stringify({ renderDocument: currentRenderDocument, templateId }))}`;
  const existing = input.existingArtifact;
  const request = (): Parameters<
    JobFinderDocumentManager["renderResumeArtifact"]
  >[0] => ({
    job: input.job,
    profile: input.profile,
    renderDocument: currentRenderDocument,
    templateId,
    settings: { ...input.settings, resumeFormat: "pdf" },
    purpose: "application",
    ...(input.signal ? { signal: input.signal } : {}),
  });
  return { identity, existing, request };
}

export function matchesCachedPdf(
  existing: ApplicationResumeRenderInput["existingArtifact"],
  identity: string,
  artifact: ApplicationResumeArtifact,
): existing is ApplicationResumeArtifact {
  return (
    existing?.id === identity && existing.approvedAt === artifact.approvedAt
  );
}

export function verifyCachedPdf(
  existing: ApplicationResumeRenderInput["existingArtifact"],
  existingBytes: Uint8Array | null,
): existing is ApplicationResumeArtifact {
  return Boolean(
    existing &&
    existingBytes &&
    existing.sha256 &&
    sha256Of(existingBytes) === existing.sha256.toLowerCase(),
  );
}

export function applyRenderedPdf(
  artifact: ApplicationResumeArtifact,
  identity: string,
  rendered: Awaited<
    ReturnType<JobFinderDocumentManager["renderResumeArtifact"]>
  >,
) {
  if (
    rendered.format !== "pdf" ||
    !rendered.storagePath ||
    !rendered.fileName ||
    !rendered.sha256
  )
    throw new Error("The resume could not be rendered as PDF.");
  return {
    ...artifact,
    id: identity,
    fileName: rendered.fileName,
    filePath: rendered.storagePath,
    sha256: rendered.sha256,
  };
}
