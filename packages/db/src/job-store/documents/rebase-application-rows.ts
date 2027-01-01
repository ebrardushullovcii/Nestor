import type { JobStore } from "../shared/store";
import { profileDataDirectory } from "./profile-folder";
import {
  type RebasePathBatchContext,
  createRebasePathBatchContext,
} from "./file-checks";
import { rebaseResumePdfPath } from "./rebase-path";
import { rebasedArtifactStores } from "./rebase-progress";

interface ArtifactPaths {
  file_path: string | null;
  sha256: string | null;
  docx_file_path: string | null;
  docx_sha256: string | null;
}

/** Where one application's resume and its Word copy are now. */
function rebaseArtifactPaths(
  row: ArtifactPaths,
  dataDir: string,
  activeBatch: RebasePathBatchContext,
) {
  const rebasedFilePath =
    typeof row.file_path === "string"
      ? rebaseResumePdfPath(row.file_path, dataDir, {
          sha256: typeof row.sha256 === "string" ? row.sha256 : null,
          batch: activeBatch,
        })
      : null;
  const rebasedDocxPath =
    typeof row.docx_file_path === "string"
      ? rebaseResumePdfPath(row.docx_file_path, dataDir, {
          sha256: typeof row.docx_sha256 === "string" ? row.docx_sha256 : null,
          batch: activeBatch,
        })
      : null;
  return {
    filePathChanged:
      rebasedFilePath !== null && rebasedFilePath !== row.file_path,
    rebasedFilePath,
    docxPathChanged:
      rebasedDocxPath !== null && rebasedDocxPath !== row.docx_file_path,
    rebasedDocxPath,
  };
}

/**
 * Re-homes relocated paths inside `application_details.resume_artifact_json`
 * and `application_resume_archive.resume_artifact_json`, preserving valid JSON.
 */
export function rebaseApplicationResumeArtifacts(
  store: JobStore,
  batch?: RebasePathBatchContext,
): void {
  const dataDir = profileDataDirectory(store);
  if (!dataDir || (!batch && rebasedArtifactStores.has(store))) return;
  rebasedArtifactStores.add(store);
  const activeBatch =
    batch && batch.dataDir === dataDir
      ? batch
      : createRebasePathBatchContext(dataDir);
  const { sql } = store;

  const detailRows = sql(
    `SELECT application_id,
            json_extract(resume_artifact_json, '$.filePath') AS file_path,
            json_extract(resume_artifact_json, '$.sha256') AS sha256,
            json_extract(resume_artifact_json, '$.docx.filePath') AS docx_file_path,
            json_extract(resume_artifact_json, '$.docx.sha256') AS docx_sha256
     FROM application_details
     WHERE json_valid(resume_artifact_json)
       AND (
         json_extract(resume_artifact_json, '$.filePath') IS NOT NULL
         OR json_extract(resume_artifact_json, '$.docx.filePath') IS NOT NULL
       )`,
  ).all() as unknown as ({ application_id: number } & ArtifactPaths)[];
  const detailUpdates = detailRows
    .map((row) => {
      return {
        applicationId: row.application_id,
        ...rebaseArtifactPaths(row, dataDir, activeBatch),
      };
    })
    .filter((entry) => entry.filePathChanged || entry.docxPathChanged);

  const archiveRows = sql(
    `SELECT application_id,
            attempt,
            json_extract(resume_artifact_json, '$.filePath') AS file_path,
            json_extract(resume_artifact_json, '$.sha256') AS sha256,
            json_extract(resume_artifact_json, '$.docx.filePath') AS docx_file_path,
            json_extract(resume_artifact_json, '$.docx.sha256') AS docx_sha256
     FROM application_resume_archive
     WHERE json_valid(resume_artifact_json)
       AND (
         json_extract(resume_artifact_json, '$.filePath') IS NOT NULL
         OR json_extract(resume_artifact_json, '$.docx.filePath') IS NOT NULL
       )`,
  ).all() as unknown as ({
    application_id: number;
    attempt: number;
  } & ArtifactPaths)[];
  const archiveUpdates = archiveRows
    .map((row) => {
      return {
        applicationId: row.application_id,
        attempt: row.attempt,
        ...rebaseArtifactPaths(row, dataDir, activeBatch),
      };
    })
    .filter((entry) => entry.filePathChanged || entry.docxPathChanged);

  if (detailUpdates.length === 0 && archiveUpdates.length === 0) return;

  store.transaction(() => {
    for (const update of detailUpdates) {
      if (update.filePathChanged && update.docxPathChanged) {
        sql(
          `UPDATE application_details
           SET resume_artifact_json = json_set(resume_artifact_json, '$.filePath', ?, '$.docx.filePath', ?)
           WHERE application_id = ?`,
        ).run(
          update.rebasedFilePath,
          update.rebasedDocxPath,
          update.applicationId,
        );
      } else if (update.filePathChanged) {
        sql(
          `UPDATE application_details
           SET resume_artifact_json = json_set(resume_artifact_json, '$.filePath', ?)
           WHERE application_id = ?`,
        ).run(update.rebasedFilePath, update.applicationId);
      } else if (update.docxPathChanged) {
        sql(
          `UPDATE application_details
           SET resume_artifact_json = json_set(resume_artifact_json, '$.docx.filePath', ?)
           WHERE application_id = ?`,
        ).run(update.rebasedDocxPath, update.applicationId);
      }
    }
    for (const update of archiveUpdates) {
      if (update.filePathChanged && update.docxPathChanged) {
        sql(
          `UPDATE application_resume_archive
           SET resume_artifact_json = json_set(resume_artifact_json, '$.filePath', ?, '$.docx.filePath', ?)
           WHERE application_id = ? AND attempt = ?`,
        ).run(
          update.rebasedFilePath,
          update.rebasedDocxPath,
          update.applicationId,
          update.attempt,
        );
      } else if (update.filePathChanged) {
        sql(
          `UPDATE application_resume_archive
           SET resume_artifact_json = json_set(resume_artifact_json, '$.filePath', ?)
           WHERE application_id = ? AND attempt = ?`,
        ).run(update.rebasedFilePath, update.applicationId, update.attempt);
      } else if (update.docxPathChanged) {
        sql(
          `UPDATE application_resume_archive
           SET resume_artifact_json = json_set(resume_artifact_json, '$.docx.filePath', ?)
           WHERE application_id = ? AND attempt = ?`,
        ).run(update.rebasedDocxPath, update.applicationId, update.attempt);
      }
    }
  });
}
