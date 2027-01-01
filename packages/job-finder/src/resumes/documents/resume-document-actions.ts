import type { ResumeServiceDeps } from "../resume-service-deps";
import type { JobStore, ResumeStore } from "@nestor/db/job-store";
import type { ResumeDraft } from "@nestor/contracts";
import { toResumeJob } from "../write-resume";
import { requireJob } from "../writing/resume-write-job";
import { buildResumeRenderDocument } from "./resume-render-document";

export function createResumeDocumentActions({
  deps,
  store,
  resumes,
}: {
  deps: ResumeServiceDeps;
  store: JobStore;
  resumes: ResumeStore;
}) {
  async function renderPdf(
    jobId: number,
    draft: ResumeDraft,
    targetPath: string | null,
  ) {
    const inputs = await deps.readInputs();
    const artifact = await deps.documentManager.renderResumeArtifact({
      job: toResumeJob(requireJob(store, jobId)),
      profile: inputs.profile,
      renderDocument: buildResumeRenderDocument(inputs.profile, draft),
      templateId: draft.templateId,
      settings: inputs.settings,
      targetPath,
    });
    if (!artifact.storagePath) throw new Error("The PDF could not be written.");
    return { path: artifact.storagePath, sha256: artifact.sha256 };
  }

  return {
    async approve(jobId: number, expectedUpdatedAt?: string) {
      const resume = resumes.get(jobId);
      if (!resume || resume.state !== "ready") {
        throw new Error("This resume is still being written.");
      }
      if (resume.level === "aggressive" && !expectedUpdatedAt) {
        throw new Error(
          "Aggressive resumes require approving the exact draft you reviewed.",
        );
      }
      if (
        expectedUpdatedAt !== undefined &&
        resume.updatedAt !== expectedUpdatedAt
      ) {
        throw new Error(
          "This resume changed since approval started. The newer draft was kept; read it before approving.",
        );
      }
      const pdf = resume.draft
        ? await renderPdf(jobId, resume.draft, null)
        : null;
      return resumes.approve(
        jobId,
        pdf?.path ?? null,
        pdf?.sha256 ?? null,
        expectedUpdatedAt ?? resume.updatedAt,
      );
    },

    async exportPdf(jobId: number, targetPath: string) {
      const draft = resumes.get(jobId)?.draft;
      if (!draft) throw new Error("This job sends your imported resume file.");
      return (await renderPdf(jobId, draft, targetPath)).path;
    },

    async exportDocx(jobId: number, targetPath: string) {
      const draft = resumes.get(jobId)?.draft;
      if (!draft) throw new Error("This job sends your imported resume file.");
      if (!deps.writeResumeDocx) {
        throw new Error("Word document export is not configured.");
      }
      requireJob(store, jobId);
      const inputs = await deps.readInputs();
      const writtenPath = await deps.writeResumeDocx(
        buildResumeRenderDocument(inputs.profile, draft),
        targetPath,
      );
      if (!writtenPath) {
        throw new Error("The Word document could not be written.");
      }
      return writtenPath;
    },

    async preview(jobId: number, draft: ResumeDraft, signal?: AbortSignal) {
      const inputs = await deps.readInputs();
      return deps.documentManager.renderResumePreview(
        {
          job: toResumeJob(requireJob(store, jobId)),
          profile: inputs.profile,
          renderDocument: buildResumeRenderDocument(inputs.profile, draft),
          templateId: draft.templateId,
          settings: inputs.settings,
        },
        signal,
      );
    },
  };
}
