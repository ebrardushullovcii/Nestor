import path from "node:path";
import {
  hasUnsafeTraversal,
  extractSafeFileName,
  isAbsoluteAnyOs,
  isForeignOsAbsolutePath,
} from "./path-text";
import {
  type RebasePathBatchContext,
  isExistingContainedFile,
} from "./file-checks";
import {
  parseExpectedSha256,
  type ExpectedSha256,
  sha256OfFile,
  findFileBySha256InSubdirs,
} from "./file-digests";
import {
  originalExists,
  findRootMarkerMatches,
  rebaseProfileDocumentPath,
} from "./rebase-path";

const RESUME_SOURCE_FALLBACK_SUBDIRS: readonly string[] = [
  "documents/resumes",
  "documents",
  "exports",
  "documents/resumes/generated",
];

interface ProfileResumeSourcePathMetadata {
  sourceId?: string | null | undefined;
  fileName?: string | null | undefined;
  sha256?: string | null | undefined;
  /** Override platform detection (primarily for cross-OS unit tests). */
  platform?: NodeJS.Platform | undefined;
  /** Optional per-batch cache sharing directory/realpath/SHA-256 work across rows. */
  batch?: RebasePathBatchContext | undefined;
}

/** Files that go by the resume's own names, best guess first. */
function findSourceCandidates(
  normalized: string,
  dataDir: string,
  metadata: ProfileResumeSourcePathMetadata,
  batch: RebasePathBatchContext | undefined,
): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const addCandidate = (candidate: string) => {
    const resolved = path.resolve(candidate);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    if (isExistingContainedFile(dataDir, candidate, batch)) {
      candidates.push(candidate);
    }
  };

  const timestamp = metadata.sourceId
    ? /^resume_(\d+)$/u.exec(metadata.sourceId)?.[1]
    : null;
  const safeMetaFileName = extractSafeFileName(metadata.fileName);
  const safePathBaseName = extractSafeFileName(normalized);

  if (timestamp && safeMetaFileName) {
    addCandidate(
      path.join(
        dataDir,
        "documents",
        "resumes",
        `${timestamp}_${safeMetaFileName}`,
      ),
    );
  }
  if (safePathBaseName) {
    for (const subdir of RESUME_SOURCE_FALLBACK_SUBDIRS) {
      addCandidate(path.join(dataDir, ...subdir.split("/"), safePathBaseName));
    }
  }
  if (safeMetaFileName && safeMetaFileName !== safePathBaseName) {
    for (const subdir of RESUME_SOURCE_FALLBACK_SUBDIRS) {
      addCandidate(path.join(dataDir, ...subdir.split("/"), safeMetaFileName));
    }
  }
  return candidates;
}

/** The original still works, or nothing here could safely stand in for it. */
function keepsStoredPath(
  storedPath: string,
  {
    normalized,
    platform,
    expectedSha,
    batch,
  }: {
    normalized: string;
    platform: NodeJS.Platform;
    expectedSha: ExpectedSha256;
    batch: RebasePathBatchContext | undefined;
  },
): boolean {
  if (!isAbsoluteAnyOs(storedPath)) return true;
  const foreignOs = isForeignOsAbsolutePath(storedPath, platform);
  if (!foreignOs) {
    const exists = originalExists(storedPath, expectedSha, batch);
    if (exists || (exists === null && !expectedSha.valid)) return true;
  }

  // Preserve missing-file behavior when an already-structured profile path is absent.
  const matches = findRootMarkerMatches(normalized);
  if (matches.some((match) => match.isStructured)) return true;

  return expectedSha.provided && !expectedSha.valid;
}

/**
 * Resolves `profile_resume_source.storage_path` against the active profile
 * directory. Handles relocated `/documents/...` and `/exports/...` paths,
 * relative paths, and dead `/tmp/...` or external absolute paths using the
 * source's working-copy naming (`<timestamp>_<fileName>`), basename lookup in
 * `documents/resumes/`, and optional SHA-256 matching inside the profile.
 */
export function rebaseProfileResumeSourcePath(
  storedPath: string,
  dataDir: string | null,
  metadata: ProfileResumeSourcePathMetadata = {},
): string {
  if (!dataDir || !storedPath) return storedPath;
  const normalized = storedPath.replaceAll("\\", "/");
  if (hasUnsafeTraversal(normalized)) return storedPath;

  const platform = metadata.platform ?? process.platform;
  const batch =
    metadata.batch && metadata.batch.dataDir === dataDir
      ? metadata.batch
      : undefined;
  const expectedSha = parseExpectedSha256(metadata.sha256);
  const direct = rebaseProfileDocumentPath(storedPath, dataDir, {
    fallbackSubdirs: [],
    platform,
    ...(metadata.sha256 !== undefined ? { sha256: metadata.sha256 } : {}),
    ...(batch ? { batch } : {}),
  });
  if (direct !== storedPath) return direct;

  if (keepsStoredPath(storedPath, { normalized, platform, expectedSha, batch }))
    return storedPath;

  const candidates = findSourceCandidates(normalized, dataDir, metadata, batch);

  if (expectedSha.valid) {
    for (const candidate of candidates) {
      if (sha256OfFile(candidate, batch) === expectedSha.valid)
        return candidate;
    }
    return (
      findFileBySha256InSubdirs(
        dataDir,
        RESUME_SOURCE_FALLBACK_SUBDIRS,
        expectedSha.valid,
        batch,
      ) ?? storedPath
    );
  }

  return candidates[0] ?? storedPath;
}
