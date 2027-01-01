import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, type Dirent } from "node:fs";
import path from "node:path";
import { isPathInsideDirectory } from "./path-text";
import {
  type RebasePathBatchContext,
  recordReadFailure,
  isRealPathInsideDirectory,
  isExistingContainedFile,
} from "./file-checks";

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/iu;

export interface ExpectedSha256 {
  provided: boolean;
  valid: string | null;
}

export function parseExpectedSha256(
  value: string | null | undefined,
): ExpectedSha256 {
  if (value === undefined || value === null) {
    return { provided: false, valid: null };
  }
  const trimmed = value.trim();
  if (!trimmed) return { provided: false, valid: null };
  return {
    provided: true,
    valid: SHA256_HEX_PATTERN.test(trimmed) ? trimmed.toLowerCase() : null,
  };
}

export function matchesExpectedSha256(
  filePath: string,
  expected: ExpectedSha256,
  batch?: RebasePathBatchContext,
): boolean {
  if (!expected.provided) return true;
  if (!expected.valid) return false;
  return sha256OfFile(filePath, batch) === expected.valid;
}

export function sha256OfFile(
  filePath: string,
  batch?: RebasePathBatchContext,
): string | null {
  try {
    // Directory entries and earlier containment checks may be stale. Never
    // trust a cached digest after a replacement or an in-place edit.
    const stat = lstatSync(filePath, { bigint: true });
    if (!stat.isFile()) return null;
    if (batch && !isRealPathInsideDirectory(batch.dataDir, filePath, batch))
      return null;
    const version = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    const cached = batch?.fileSha256Cache.get(filePath);
    if (cached?.version === version) return cached.digest;
    const digest = createHash("sha256")
      .update(readFileSync(filePath))
      .digest("hex");
    batch?.fileSha256Cache.set(filePath, { version, digest });
    return digest;
  } catch (error) {
    recordReadFailure(error, batch);
    return null;
  }
}

/** Every file directly in `subdir`, by its digest; the first name wins. */
function indexByDigest(
  dataDir: string,
  subdir: string,
  activeBatch: RebasePathBatchContext,
): Map<string, string> {
  const subdirIndex = new Map<string, string>();
  const folder = path.join(dataDir, ...subdir.split("/"));
  if (!isPathInsideDirectory(dataDir, folder, activeBatch.resolvedDataDir))
    return subdirIndex;
  let entries: Dirent[] = [];
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    recordReadFailure(error, activeBatch);
  }
  const fileNames = entries
    .filter((entry) => entry.isFile() && !entry.isSymbolicLink())
    .map((entry) => entry.name)
    .sort();
  for (const name of fileNames) {
    const candidate = path.join(folder, name);
    if (!isExistingContainedFile(dataDir, candidate, activeBatch)) {
      continue;
    }
    const digest = sha256OfFile(candidate, activeBatch);
    if (digest && !subdirIndex.has(digest)) {
      subdirIndex.set(digest, candidate);
    }
  }
  return subdirIndex;
}

export function findFileBySha256InSubdirs(
  dataDir: string,
  subdirs: readonly string[],
  expectedSha256: string,
  batch?: RebasePathBatchContext,
): string | null {
  const targetDigest = expectedSha256.toLowerCase();
  const activeBatch = batch && batch.dataDir === dataDir ? batch : undefined;
  for (const subdir of subdirs) {
    if (activeBatch) {
      let subdirIndex = activeBatch.subdirShaIndexCache.get(subdir);
      if (!subdirIndex) {
        subdirIndex = indexByDigest(dataDir, subdir, activeBatch);
        activeBatch.subdirShaIndexCache.set(subdir, subdirIndex);
      }
      const match = subdirIndex.get(targetDigest);
      if (match) {
        if (sha256OfFile(match, activeBatch) === targetDigest) return match;
        // The directory changed mid-batch. Rebuild on the next lookup and
        // leave the persisted stamp unset so this row is revisited too.
        activeBatch.subdirShaIndexCache.delete(subdir);
        activeBatch.incomplete = true;
      }
      continue;
    }

    const folder = path.join(dataDir, ...subdir.split("/"));
    if (!isPathInsideDirectory(dataDir, folder)) continue;
    let entries: Dirent[];
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      continue;
    }
    const fileNames = entries
      .filter((entry) => entry.isFile() && !entry.isSymbolicLink())
      .map((entry) => entry.name)
      .sort();
    for (const name of fileNames) {
      const candidate = path.join(folder, name);
      if (!isExistingContainedFile(dataDir, candidate)) continue;
      if (sha256OfFile(candidate) === targetDigest) return candidate;
    }
  }
  return null;
}
