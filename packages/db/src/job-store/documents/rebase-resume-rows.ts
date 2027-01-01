import type { JobStore } from "../shared/store";
import { profileDataDirectory } from "./profile-folder";
import {
  type RebasePathBatchContext,
  createRebasePathBatchContext,
} from "./file-checks";
import { rebaseResumePdfPath } from "./rebase-path";
import { rebasedResumeStores, readRebasedDataDir } from "./rebase-progress";

type AssetSha256Lookup = (
  jobId: number | null,
  pdfPath: string,
  approvedAt: number | null,
) => string | null;

function rebasePreviousJson(
  rawJson: string,
  dataDir: string,
  context: {
    jobId: number | null;
    lookupAssetSha256?: AssetSha256Lookup | undefined;
    batch?: RebasePathBatchContext | undefined;
  },
): string {
  const { jobId, lookupAssetSha256, batch } = context;
  try {
    const previous = JSON.parse(rawJson) as Record<string, unknown>;
    if (typeof previous.pdfPath === "string" && previous.pdfPath) {
      const prevApprovedAt =
        typeof previous.approvedAt === "number" &&
        Number.isFinite(previous.approvedAt)
          ? previous.approvedAt
          : null;
      const prevSha256 =
        typeof previous.pdfSha256 === "string"
          ? previous.pdfSha256
          : (lookupAssetSha256?.(jobId, previous.pdfPath, prevApprovedAt) ??
            null);
      const rebasedPrev = rebaseResumePdfPath(previous.pdfPath, dataDir, {
        sha256: prevSha256,
        ...(batch ? { batch } : {}),
      });
      if (rebasedPrev !== previous.pdfPath) {
        previous.pdfPath = rebasedPrev;
        return JSON.stringify(previous);
      }
    }
  } catch {
    // Leave malformed legacy nested JSON untouched.
  }
  return rawJson;
}

function rebaseResumeBeforeJson(
  rawJson: string,
  dataDir: string,
  lookupAssetSha256?: AssetSha256Lookup,
  batch?: RebasePathBatchContext,
): string {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    let changed = false;
    const jobId =
      typeof parsed.job_id === "number" && Number.isInteger(parsed.job_id)
        ? parsed.job_id
        : null;
    const approvedAt =
      typeof parsed.approved_at === "number" &&
      Number.isFinite(parsed.approved_at)
        ? parsed.approved_at
        : null;
    if (typeof parsed.pdf_path === "string" && parsed.pdf_path) {
      const pdfSha256 =
        typeof parsed.pdf_sha256 === "string"
          ? parsed.pdf_sha256
          : (lookupAssetSha256?.(jobId, parsed.pdf_path, approvedAt) ?? null);
      const rebased = rebaseResumePdfPath(parsed.pdf_path, dataDir, {
        sha256: pdfSha256,
        ...(batch ? { batch } : {}),
      });
      if (rebased !== parsed.pdf_path) {
        parsed.pdf_path = rebased;
        changed = true;
      }
    }
    if (typeof parsed.previous_json === "string" && parsed.previous_json) {
      const previousJson = rebasePreviousJson(parsed.previous_json, dataDir, {
        jobId,
        lookupAssetSha256,
        batch,
      });
      if (previousJson !== parsed.previous_json) {
        parsed.previous_json = previousJson;
        changed = true;
      }
    }
    return changed ? JSON.stringify(parsed) : rawJson;
  } catch {
    return rawJson;
  }
}

/** Finds a PDF's saved digest by its path, or as the only one approved then. */
function assetSha256Lookup(
  assetRows: readonly {
    job_id: number;
    path: string;
    approved_at: number;
    sha256: string;
  }[],
): AssetSha256Lookup {
  const assetShaByKey = new Map<string, string>();
  const assetShasByJobApproved = new Map<string, Set<string>>();
  for (const row of assetRows) {
    assetShaByKey.set(
      `${row.job_id}\0${row.approved_at}\0${row.path}`,
      row.sha256,
    );
    const jaKey = `${row.job_id}\0${row.approved_at}`;
    let set = assetShasByJobApproved.get(jaKey);
    if (!set) {
      set = new Set();
      assetShasByJobApproved.set(jaKey, set);
    }
    set.add(row.sha256);
  }
  return (jobId, pdfPath, approvedAt) => {
    if (jobId === null || approvedAt === null) return null;
    const exact = assetShaByKey.get(`${jobId}\0${approvedAt}\0${pdfPath}`);
    if (exact) return exact;
    const candidates = assetShasByJobApproved.get(`${jobId}\0${approvedAt}`);
    return candidates && candidates.size === 1
      ? ([...candidates][0] ?? null)
      : null;
  };
}

/**
 * Re-homes relocated paths in `resumes` (`pdf_path`, `previous_json`),
 * `resume_pdf_assets` (`path`), and `resume_changes` (`before_json`).
 */
export function rebaseResumeTablePaths(
  store: JobStore,
  batch?: RebasePathBatchContext,
): void {
  const dataDir = profileDataDirectory(store);
  if (!dataDir || (!batch && rebasedResumeStores.has(store))) return;
  if (readRebasedDataDir(store) === dataDir) {
    rebasedResumeStores.add(store);
    return;
  }
  rebasedResumeStores.add(store);
  const activeBatch =
    batch && batch.dataDir === dataDir
      ? batch
      : createRebasePathBatchContext(dataDir);
  const { sql } = store;

  const assetRows = sql(
    "SELECT job_id, path, approved_at, sha256 FROM resume_pdf_assets",
  ).all() as {
    job_id: number;
    path: string;
    approved_at: number;
    sha256: string;
  }[];
  const assetUpdates = assetRows
    .map((row) => ({
      row,
      rebased: rebaseResumePdfPath(row.path, dataDir, {
        sha256: row.sha256,
        batch: activeBatch,
      }),
    }))
    .filter(({ row, rebased }) => rebased !== row.path);

  const resumeRows = sql(
    `SELECT r.job_id, r.pdf_path, f.sha256 AS pdf_sha256
     FROM resumes r
     LEFT JOIN resume_pdf_assets f
       ON f.job_id = r.job_id
      AND f.path = r.pdf_path
      AND f.approved_at = r.approved_at
     WHERE r.pdf_path IS NOT NULL`,
  ).all() as { job_id: number; pdf_path: string; pdf_sha256: string | null }[];
  const resumeUpdates = resumeRows
    .map((row) => ({
      row,
      rebased: rebaseResumePdfPath(row.pdf_path, dataDir, {
        sha256: row.pdf_sha256,
        batch: activeBatch,
      }),
    }))
    .filter(({ row, rebased }) => rebased !== row.pdf_path);

  const previousRows = sql(
    `SELECT r.job_id,
            r.previous_json,
            json_extract(r.previous_json, '$.pdfPath') AS pdf_path,
            f.sha256 AS pdf_sha256
     FROM resumes r
     LEFT JOIN resume_pdf_assets f
       ON f.job_id = r.job_id
      AND f.path = json_extract(r.previous_json, '$.pdfPath')
      AND f.approved_at = json_extract(r.previous_json, '$.approvedAt')
     WHERE r.previous_json IS NOT NULL
       AND json_valid(r.previous_json)
       AND json_extract(r.previous_json, '$.pdfPath') IS NOT NULL`,
  ).all() as {
    job_id: number;
    previous_json: string;
    pdf_path: string;
    pdf_sha256: string | null;
  }[];
  const previousUpdates = previousRows
    .filter(
      (row) => typeof row.pdf_path === "string" && row.pdf_path.length > 0,
    )
    .map((row) => ({
      row,
      rebased: rebaseResumePdfPath(row.pdf_path, dataDir, {
        sha256: row.pdf_sha256,
        batch: activeBatch,
      }),
    }))
    .filter(({ row, rebased }) => rebased !== row.pdf_path);

  const lookupAssetSha256 = assetSha256Lookup(assetRows);

  const changeRows = sql(
    `SELECT id, job_id, before_json FROM resume_changes
     WHERE json_valid(before_json)
       AND (
         json_extract(before_json, '$.pdf_path') IS NOT NULL
         OR json_extract(before_json, '$.previous_json') IS NOT NULL
       )`,
  ).all() as { id: string; job_id: number; before_json: string }[];
  const changeUpdates = changeRows
    .map((row) => ({
      row,
      rebased: rebaseResumeBeforeJson(
        row.before_json,
        dataDir,
        (parsedJobId, pdfPath, approvedAt) =>
          lookupAssetSha256(parsedJobId ?? row.job_id, pdfPath, approvedAt),
        activeBatch,
      ),
    }))
    .filter(({ row, rebased }) => rebased !== row.before_json);

  if (
    assetUpdates.length === 0 &&
    resumeUpdates.length === 0 &&
    previousUpdates.length === 0 &&
    changeUpdates.length === 0
  ) {
    return;
  }

  store.transaction(() => {
    for (const { row, rebased } of assetUpdates) {
      sql(
        "INSERT OR REPLACE INTO resume_pdf_assets(job_id,path,approved_at,sha256) VALUES(?,?,?,?)",
      ).run(row.job_id, rebased, row.approved_at, row.sha256);
      sql(
        "DELETE FROM resume_pdf_assets WHERE job_id = ? AND path = ? AND approved_at = ?",
      ).run(row.job_id, row.path, row.approved_at);
    }
    for (const { row, rebased } of resumeUpdates) {
      sql(
        "UPDATE resumes SET pdf_path = ? WHERE job_id = ? AND pdf_path = ?",
      ).run(rebased, row.job_id, row.pdf_path);
    }
    for (const { row, rebased } of previousUpdates) {
      sql(
        `UPDATE resumes
         SET previous_json = json_set(previous_json, '$.pdfPath', ?)
         WHERE job_id = ? AND previous_json = ?`,
      ).run(rebased, row.job_id, row.previous_json);
    }
    for (const { row, rebased } of changeUpdates) {
      sql(
        "UPDATE resume_changes SET before_json = ? WHERE id = ? AND before_json = ?",
      ).run(rebased, row.id, row.before_json);
    }
  });
}
