import type { Statements } from "../shared/statements";
import type { JobStore } from "../shared/store";

export interface PdfPathRef {
  path: string;
  sha256: string | null;
}

export interface ResumePdfTableRow {
  job_id: number;
  pdf_path: string | null;
  approved_at: number | null;
  prev_path: string | null;
  prev_approved_at: number | null;
}

interface PdfPathsInUseRevisions {
  resumes_rev: number;
  assets_rev: number;
  changes_rev: number;
  app_details_rev: number;
  app_archive_rev: number;
  data_version: number;
}

interface PdfPathsInUseCache {
  dataDir: string | null;
  dataVersion: number;
  resumesRev: number;
  assetsRev: number;
  changesRev: number;
  appDetailsRev: number;
  appArchiveRev: number;
  resumesRows: ResumePdfTableRow[];
  assetsRows: {
    job_id: number;
    path: string;
    approved_at: number | null;
    sha256: string | null;
  }[];
  changesRefs: PdfPathRef[];
  appDetailsRefs: PdfPathRef[];
  appArchiveRefs: PdfPathRef[];
  paths: readonly string[];
}

export const pdfPathsInUseCaches = new WeakMap<
  Statements,
  PdfPathsInUseCache
>();

export function ensurePdfPathsInUseTriggers(
  store: JobStore,
): PdfPathsInUseRevisions {
  const { sql, db } = store;
  if (
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name='pdf_paths_in_use_app_archive_update'",
    ).get()
  ) {
    db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS pdf_paths_in_use_revision (
        resumes_rev INTEGER NOT NULL,
        assets_rev INTEGER NOT NULL,
        changes_rev INTEGER NOT NULL,
        app_details_rev INTEGER NOT NULL,
        app_archive_rev INTEGER NOT NULL
      );
      DELETE FROM temp.pdf_paths_in_use_revision;
      INSERT INTO temp.pdf_paths_in_use_revision
        VALUES (total_changes()+1, total_changes()+1, total_changes()+1, total_changes()+1, total_changes()+1);

      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_resumes_insert;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_resumes_delete;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_resumes_update;
      CREATE TEMP TRIGGER pdf_paths_in_use_resumes_insert AFTER INSERT ON main.resumes
        WHEN NEW.pdf_path IS NOT NULL OR NEW.previous_json IS NOT NULL
        BEGIN UPDATE pdf_paths_in_use_revision SET resumes_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_resumes_delete AFTER DELETE ON main.resumes
        WHEN OLD.pdf_path IS NOT NULL OR OLD.previous_json IS NOT NULL
        BEGIN UPDATE pdf_paths_in_use_revision SET resumes_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_resumes_update
        AFTER UPDATE OF job_id, pdf_path, approved_at, previous_json ON main.resumes
        WHEN OLD.job_id IS NOT NEW.job_id OR OLD.pdf_path IS NOT NEW.pdf_path
          OR OLD.approved_at IS NOT NEW.approved_at OR OLD.previous_json IS NOT NEW.previous_json
        BEGIN UPDATE pdf_paths_in_use_revision SET resumes_rev = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_assets_insert;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_assets_delete;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_assets_update;
      CREATE TEMP TRIGGER pdf_paths_in_use_assets_insert AFTER INSERT ON main.resume_pdf_assets
        BEGIN UPDATE pdf_paths_in_use_revision SET assets_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_assets_delete AFTER DELETE ON main.resume_pdf_assets
        BEGIN UPDATE pdf_paths_in_use_revision SET assets_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_assets_update AFTER UPDATE ON main.resume_pdf_assets
        BEGIN UPDATE pdf_paths_in_use_revision SET assets_rev = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_changes_insert;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_changes_delete;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_changes_update;
      CREATE TEMP TRIGGER pdf_paths_in_use_changes_insert AFTER INSERT ON main.resume_changes
        WHEN NEW.undone_at IS NULL AND NEW.before_json IS NOT NULL
        BEGIN UPDATE pdf_paths_in_use_revision SET changes_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_changes_delete AFTER DELETE ON main.resume_changes
        WHEN OLD.undone_at IS NULL AND OLD.before_json IS NOT NULL
        BEGIN UPDATE pdf_paths_in_use_revision SET changes_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_changes_update
        AFTER UPDATE OF before_json, undone_at ON main.resume_changes
        WHEN OLD.before_json IS NOT NEW.before_json OR OLD.undone_at IS NOT NEW.undone_at
        BEGIN UPDATE pdf_paths_in_use_revision SET changes_rev = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_app_details_insert;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_app_details_delete;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_app_details_update;
      CREATE TEMP TRIGGER pdf_paths_in_use_app_details_insert AFTER INSERT ON main.application_details
        WHEN NEW.resume_artifact_json IS NOT NULL
        BEGIN UPDATE pdf_paths_in_use_revision SET app_details_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_app_details_delete AFTER DELETE ON main.application_details
        WHEN OLD.resume_artifact_json IS NOT NULL
        BEGIN UPDATE pdf_paths_in_use_revision SET app_details_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_app_details_update
        AFTER UPDATE OF resume_artifact_json ON main.application_details
        WHEN OLD.resume_artifact_json IS NOT NEW.resume_artifact_json
        BEGIN UPDATE pdf_paths_in_use_revision SET app_details_rev = total_changes() + 1; END;

      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_app_archive_insert;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_app_archive_delete;
      DROP TRIGGER IF EXISTS temp.pdf_paths_in_use_app_archive_update;
      CREATE TEMP TRIGGER pdf_paths_in_use_app_archive_insert AFTER INSERT ON main.application_resume_archive
        BEGIN UPDATE pdf_paths_in_use_revision SET app_archive_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_app_archive_delete AFTER DELETE ON main.application_resume_archive
        BEGIN UPDATE pdf_paths_in_use_revision SET app_archive_rev = total_changes() + 1; END;
      CREATE TEMP TRIGGER pdf_paths_in_use_app_archive_update AFTER UPDATE ON main.application_resume_archive
        BEGIN UPDATE pdf_paths_in_use_revision SET app_archive_rev = total_changes() + 1; END;
    `);
  }
  return sql(
    `SELECT r.resumes_rev, r.assets_rev, r.changes_rev, r.app_details_rev, r.app_archive_rev,
            d.data_version
     FROM temp.pdf_paths_in_use_revision r, pragma_data_version d`,
  ).get() as unknown as PdfPathsInUseRevisions;
}

export function readArtifactPathRefs(
  sql: Statements,
  table: "application_details" | "application_resume_archive",
): PdfPathRef[] {
  const rows = sql(
    `SELECT json_extract(resume_artifact_json, '$.filePath') AS path,
            json_extract(resume_artifact_json, '$.sha256') AS sha256,
            json_extract(resume_artifact_json, '$.docx.filePath') AS docx_path,
            json_extract(resume_artifact_json, '$.docx.sha256') AS docx_sha256
     FROM ${table}
     WHERE resume_artifact_json IS NOT NULL AND json_valid(resume_artifact_json)`,
  ).all() as {
    path: string | null;
    sha256: string | null;
    docx_path: string | null;
    docx_sha256: string | null;
  }[];
  const refs: PdfPathRef[] = [];
  for (const row of rows) {
    if (row.path !== null) refs.push({ path: row.path, sha256: row.sha256 });
    if (row.docx_path !== null)
      refs.push({ path: row.docx_path, sha256: row.docx_sha256 });
  }
  return refs;
}
