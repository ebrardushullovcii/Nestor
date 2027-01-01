import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { compactStoredResumeDraftJson } from "../../documents/resume-source-refs";
import type { JobStore } from "../../shared/store";
import { ms, type LegacyWorkspace } from "./legacy-workspace-source";
import { profileDataDirectory } from "../../documents/profile-folder";
import { rebaseResumePdfPath } from "../../documents/rebase-path";

/** The approved PDF where it is now; no digest when it is gone or changed. */
function findApprovedPdf(
  draft: LegacyWorkspace["drafts"][number],
  exports: LegacyWorkspace["exports"],
  dataDir: string | null,
) {
  const exported = exports.find(
    (item) =>
      item.id === draft.approvedExportId &&
      item.format === "pdf" &&
      item.isApproved,
  );
  const exportedFilePath = exported
    ? rebaseResumePdfPath(exported.filePath, dataDir, {
        sha256: exported.sha256,
      })
    : null;
  let digest: string | null = null;
  if (exported && exportedFilePath && existsSync(exportedFilePath)) {
    const actual = createHash("sha256")
      .update(readFileSync(exportedFilePath))
      .digest("hex");
    if (!exported.sha256 || actual === exported.sha256.trim().toLowerCase())
      digest = actual;
  }
  return { exportedFilePath, digest };
}

function resumeLevel(job: LegacyWorkspace["jobs"][number]) {
  return job.resumeApplicationMode === "original_resume"
    ? "original"
    : job.resumeTailoringMode === "aggressive"
      ? "aggressive"
      : job.resumeTailoringMode === "conservative"
        ? "light"
        : "tailored";
}

/** Resume drafts; one stays approved only while its exact PDF still exists. */
export function importResumes(
  store: JobStore,
  legacy: LegacyWorkspace,
  requireJob: (oldId: string) => number,
): void {
  const { drafts, exports, jobs } = legacy;
  const dataDir = profileDataDirectory(store);
  for (const draft of drafts.sort(
    (a, b) => ms(b.updatedAt) - ms(a.updatedAt),
  )) {
    const id = requireJob(draft.jobId);
    const { exportedFilePath, digest } = findApprovedPdf(
      draft,
      exports,
      dataDir,
    );
    const approved =
      draft.status === "approved" && digest
        ? ms(draft.approvedAt) || null
        : null;
    const next = {
      ...draft,
      jobId: String(id),
      ...(approved
        ? {}
        : {
            approvedAt: null,
            approvedExportId: null,
            status:
              draft.status === "approved"
                ? ("needs_review" as const)
                : draft.status,
          }),
    };
    const job = jobs.find((item) => item.id === draft.jobId)!;
    const level = resumeLevel(job);
    const inserted = store
      .sql(
        `INSERT OR IGNORE INTO resumes(job_id,level,state,updated_at,draft_json,approved_at,pdf_path)
          VALUES(?,?,'ready',?,?,?,?)`,
      )
      .run(
        id,
        level,
        ms(draft.updatedAt),
        compactStoredResumeDraftJson(store.sql, next),
        approved,
        approved ? exportedFilePath : null,
      ).changes;
    if (inserted && approved) {
      store
        .sql(
          "INSERT INTO resume_pdf_assets(job_id,path,approved_at,sha256) VALUES(?,?,?,?)",
        )
        .run(id, exportedFilePath, approved, digest);
      if (store.getJob(id)?.stage === "shortlisted")
        store.setStage([id], "resume");
    }
  }
}
