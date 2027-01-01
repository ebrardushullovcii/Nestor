import type { JobStore } from "../shared/store";
import { profileDataDirectory } from "./profile-folder";
import {
  type RebasePathBatchContext,
  createRebasePathBatchContext,
} from "./file-checks";
import { rebaseProfileResumeSourcePath } from "./rebase-resume-source";
import {
  rebasedProfileStores,
  rebasedProfileHistoryStores,
} from "./rebase-progress";

export function rebaseProfileRevisionJson(
  rawJson: string,
  dataDir: string | null,
  batch?: RebasePathBatchContext,
): string {
  if (!dataDir) return rawJson;
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    let changed = false;
    for (const field of ["snapshotProfile", "snapshotProfileAfter"] as const) {
      const snapshot = parsed[field];
      if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot))
        continue;
      const baseResume = (snapshot as Record<string, unknown>).baseResume;
      if (
        !baseResume ||
        typeof baseResume !== "object" ||
        Array.isArray(baseResume)
      )
        continue;
      const resumeObj = baseResume as Record<string, unknown>;
      if (typeof resumeObj.storagePath !== "string" || !resumeObj.storagePath)
        continue;
      const rebased = rebaseProfileResumeSourcePath(
        resumeObj.storagePath,
        dataDir,
        {
          sourceId: typeof resumeObj.id === "string" ? resumeObj.id : null,
          fileName:
            typeof resumeObj.fileName === "string" ? resumeObj.fileName : null,
          sha256:
            typeof resumeObj.sha256 === "string" ? resumeObj.sha256 : null,
          ...(batch ? { batch } : {}),
        },
      );
      if (rebased !== resumeObj.storagePath) {
        resumeObj.storagePath = rebased;
        changed = true;
      }
    }
    return changed ? JSON.stringify(parsed) : rawJson;
  } catch {
    return rawJson;
  }
}

/**
 * Re-homes `profile_resume_source.storage_path` inside the active profile
 * directory without invalidating existing tailored resumes.
 */
export function rebaseProfileResumeSource(
  store: JobStore,
  batch?: RebasePathBatchContext,
): void {
  const dataDir = profileDataDirectory(store);
  if (!dataDir || (!batch && rebasedProfileStores.has(store))) return;
  rebasedProfileStores.add(store);
  const { sql } = store;

  const row = sql(
    `SELECT id, source_id, file_name, storage_path, sha256
     FROM profile_resume_source
     WHERE storage_path IS NOT NULL
     LIMIT 1`,
  ).get() as
    | {
        id: number;
        source_id: string | null;
        file_name: string | null;
        storage_path: string;
        sha256: string | null;
      }
    | undefined;
  if (!row) return;

  const rebased = rebaseProfileResumeSourcePath(row.storage_path, dataDir, {
    sourceId: row.source_id,
    fileName: row.file_name,
    sha256: row.sha256,
    ...(batch ? { batch } : {}),
  });
  if (rebased === row.storage_path) return;

  store.transaction(() => {
    sql(
      "UPDATE profile_resume_source SET storage_path = ? WHERE id = ? AND storage_path = ?",
    ).run(rebased, row.id, row.storage_path);
  });
}

/**
 * Re-homes `baseResume.storagePath` inside `profile_history` revision snapshots
 * so restoring a prior revision never reverts to a dead cross-OS path.
 */
export function rebaseProfileHistoryPaths(
  store: JobStore,
  batch?: RebasePathBatchContext,
): void {
  const dataDir = profileDataDirectory(store);
  if (!dataDir || (!batch && rebasedProfileHistoryStores.has(store))) return;
  rebasedProfileHistoryStores.add(store);
  const activeBatch =
    batch && batch.dataDir === dataDir
      ? batch
      : createRebasePathBatchContext(dataDir);
  const { sql } = store;

  const rows = sql(
    `SELECT id, value FROM profile_history
     WHERE json_valid(value)
       AND (
         json_extract(value, '$.snapshotProfile.baseResume.storagePath') IS NOT NULL
         OR json_extract(value, '$.snapshotProfileAfter.baseResume.storagePath') IS NOT NULL
       )`,
  ).all() as { id: string; value: string }[];

  const updates = rows
    .map((row) => ({
      row,
      rebased: rebaseProfileRevisionJson(row.value, dataDir, activeBatch),
    }))
    .filter(({ row, rebased }) => rebased !== row.value);

  if (updates.length === 0) return;

  store.transaction(() => {
    for (const { row, rebased } of updates) {
      sql(
        "UPDATE profile_history SET value = ? WHERE id = ? AND value = ?",
      ).run(rebased, row.id, row.value);
    }
  });
}
