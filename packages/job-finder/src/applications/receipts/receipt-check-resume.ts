import {
  ApplicationResumeArtifactSchema,
  type ApplicationResumeArtifact,
  type ApplicationRow,
  type CandidateProfile,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { createResumeStore } from "@nestor/db/job-store";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { originalResumeFileName } from "../../applying/documents/resume-file-identity";

export function createReceiptCheckResume({
  applications,
  resumes,
}: {
  applications: ApplicationStore;
  resumes: ReturnType<typeof createResumeStore>;
}) {
  async function resolveResumeArtifactForCheck(
    row: ApplicationRow,
    profile: CandidateProfile,
  ): Promise<ApplicationResumeArtifact | null> {
    function describeReceiptCheckArtifact() {
      return (
        applications.getWork(row.id)?.resumeArtifact ??
        applications.getResumeArtifact(row.id)
      );
    }
    const existing = describeReceiptCheckArtifact();
    if (existing) return existing;
    const resume = resumes.get(row.jobId);
    const filePath = resume?.pdfPath ?? profile.baseResume.storagePath;
    if (!filePath) return null;
    let digest: string | null = resume?.pdfSha256?.toLowerCase() ?? null;
    if (!digest) {
      try {
        const bytes = await readFile(filePath);
        digest = createHash("sha256").update(bytes).digest("hex");
      } catch {
        digest = null;
      }
    }
    return buildReceiptResumeArtifact(filePath);
    function buildReceiptResumeArtifact(filePath: string) {
      return ApplicationResumeArtifactSchema.parse({
        id: `resume_${row.jobId}_${digest ?? "check"}`,
        jobId: String(row.jobId),
        source: resume?.pdfPath ? "tailored_export" : "original_upload",
        sourceDocumentId: resume?.pdfPath ? null : profile.baseResume.id,
        exportArtifactId: null,
        fileName: resume?.pdfPath
          ? basename(filePath)
          : originalResumeFileName(profile.baseResume),
        filePath,
        ...(digest ? { sha256: digest } : {}),
        approvedAt: resume?.approvedAt ?? null,
        level: resume?.level ?? "original",
      });
    }
  }
  return { resolveResumeArtifactForCheck };
}
