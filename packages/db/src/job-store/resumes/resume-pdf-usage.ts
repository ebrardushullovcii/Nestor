import { createRebasePathBatchContext } from "../documents/file-checks";
import { rebaseResumePdfPath } from "../documents/rebase-path";
import type { ResumeContext } from "./resume-context";
import type { ResumeStore } from "./resume-store-types";
import {
  type PdfPathRef,
  type ResumePdfTableRow,
  pdfPathsInUseCaches,
  ensurePdfPathsInUseTriggers,
  readArtifactPathRefs,
} from "./resume-pdf-index";
export function resumePdfUsage(
  context: Pick<ResumeContext, "store" | "sql" | "dataDir">,
): Pick<ResumeStore, "pdfPathsInUse"> {
  const { store, sql, dataDir } = context;
  return {
    pdfPathsInUse() {
      const revs = ensurePdfPathsInUseTriggers(store);
      const existing = pdfPathsInUseCaches.get(sql);
      const dataVersionChanged =
        !existing ||
        existing.dataVersion !== revs.data_version ||
        existing.dataDir !== dataDir;
      if (
        existing &&
        !dataVersionChanged &&
        existing.resumesRev === revs.resumes_rev &&
        existing.assetsRev === revs.assets_rev &&
        existing.changesRev === revs.changes_rev &&
        existing.appDetailsRev === revs.app_details_rev &&
        existing.appArchiveRev === revs.app_archive_rev
      ) {
        return [...existing.paths];
      }

      const resumesRows =
        dataVersionChanged || existing.resumesRev !== revs.resumes_rev
          ? (sql(
              `SELECT job_id, pdf_path, approved_at,
                      json_extract(previous_json, '$.pdfPath') AS prev_path,
                      json_extract(previous_json, '$.approvedAt') AS prev_approved_at
               FROM resumes
               WHERE pdf_path IS NOT NULL OR previous_json IS NOT NULL`,
            ).all() as unknown as ResumePdfTableRow[])
          : existing.resumesRows;

      const assetsRows =
        dataVersionChanged || existing.assetsRev !== revs.assets_rev
          ? (sql(
              `SELECT job_id, path, approved_at, sha256 FROM resume_pdf_assets`,
            ).all() as {
              job_id: number;
              path: string;
              approved_at: number | null;
              sha256: string | null;
            }[])
          : existing.assetsRows;

      const changesRefs =
        dataVersionChanged || existing.changesRev !== revs.changes_rev
          ? (sql(
              `SELECT CASE WHEN json_valid(before_json) THEN json_extract(before_json, '$.pdf_path') END AS path,
                      CASE WHEN json_valid(before_json) THEN json_extract(before_json, '$.pdf_sha256') END AS sha256
               FROM resume_changes
               WHERE undone_at IS NULL
                 AND before_json IS NOT NULL
                 AND json_valid(before_json)
                 AND json_extract(before_json, '$.pdf_path') IS NOT NULL`,
            ).all() as unknown as PdfPathRef[])
          : existing.changesRefs;

      const appDetailsRefs =
        dataVersionChanged || existing.appDetailsRev !== revs.app_details_rev
          ? readArtifactPathRefs(sql, "application_details")
          : existing.appDetailsRefs;

      const appArchiveRefs =
        dataVersionChanged || existing.appArchiveRev !== revs.app_archive_rev
          ? readArtifactPathRefs(sql, "application_resume_archive")
          : existing.appArchiveRefs;

      const assetShaByKey = new Map<string, string | null>();
      const paths = new Set<string>();
      const seenPathSha = new Set<string>();
      const batch = dataDir ? createRebasePathBatchContext(dataDir) : undefined;
      const addPath = (rawPath: string, sha256: string | null) => {
        const key = JSON.stringify([rawPath, sha256]);
        if (seenPathSha.has(key)) return;
        seenPathSha.add(key);
        paths.add(
          rebaseResumePdfPath(rawPath, dataDir, {
            sha256,
            batch,
            pathsInUse: paths,
          }),
        );
      };
      for (const asset of assetsRows) {
        if (asset.approved_at !== null) {
          assetShaByKey.set(
            `${asset.job_id}\0${asset.path}\0${asset.approved_at}`,
            asset.sha256,
          );
        }
        addPath(asset.path, asset.sha256);
      }
      for (const row of resumesRows) {
        if (row.pdf_path !== null) {
          const sha =
            row.approved_at !== null
              ? (assetShaByKey.get(
                  `${row.job_id}\0${row.pdf_path}\0${row.approved_at}`,
                ) ?? null)
              : null;
          addPath(row.pdf_path, sha);
        }
        if (row.prev_path !== null) {
          const sha =
            row.prev_approved_at !== null
              ? (assetShaByKey.get(
                  `${row.job_id}\0${row.prev_path}\0${row.prev_approved_at}`,
                ) ?? null)
              : null;
          addPath(row.prev_path, sha);
        }
      }
      for (const ref of changesRefs) addPath(ref.path, ref.sha256);
      for (const ref of appDetailsRefs) addPath(ref.path, ref.sha256);
      for (const ref of appArchiveRefs) addPath(ref.path, ref.sha256);

      const resolved = [...paths];
      if (batch?.incomplete) return resolved;
      pdfPathsInUseCaches.set(sql, {
        dataDir,
        dataVersion: revs.data_version,
        resumesRev: revs.resumes_rev,
        assetsRev: revs.assets_rev,
        changesRev: revs.changes_rev,
        appDetailsRev: revs.app_details_rev,
        appArchiveRev: revs.app_archive_rev,
        resumesRows,
        assetsRows,
        changesRefs,
        appDetailsRefs,
        appArchiveRefs,
        paths: resolved,
      });
      return [...resolved];
    },
  };
}
