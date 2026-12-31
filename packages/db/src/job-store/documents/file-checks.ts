import { lstatSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { isPathInsideDirectory } from "./path-text";

export interface RebasePathBatchContext {
  readonly dataDir: string;
  readonly resolvedDataDir: string;
  readonly realDataDir: string | null;
  readonly existsCache: Map<string, boolean | null>;
  readonly containedFileCache: Map<string, boolean>;
  readonly fileSha256Cache: Map<string, { version: string; digest: string }>;
  incomplete: boolean;
  readonly subdirShaIndexCache: Map<string, Map<string, string>>;
}

export function createRebasePathBatchContext(
  dataDir: string,
): RebasePathBatchContext {
  let realDataDir: string | null = null;
  try {
    realDataDir = realpathSync(dataDir);
  } catch {
    // Without a verified root the batch cannot finish relocation.
  }
  return {
    dataDir,
    resolvedDataDir: path.resolve(dataDir),
    realDataDir,
    incomplete: realDataDir === null,
    existsCache: new Map(),
    containedFileCache: new Map(),
    fileSha256Cache: new Map(),
    subdirShaIndexCache: new Map(),
  };
}

/** Only a genuine miss can be remembered as a completed relocation. */
export function recordReadFailure(
  error: unknown,
  batch?: RebasePathBatchContext,
): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOENT" || code === "ENOTDIR") return false;
  if (batch) batch.incomplete = true;
  return true;
}

export function isRealPathInsideDirectory(
  rootDir: string,
  targetPath: string,
  batch?: RebasePathBatchContext,
): boolean {
  try {
    const realRoot =
      batch && batch.dataDir === rootDir
        ? batch.realDataDir
        : realpathSync(rootDir);
    if (!realRoot) return false;
    return isPathInsideDirectory(realRoot, realpathSync(targetPath), realRoot);
  } catch (error) {
    recordReadFailure(error, batch);
    return false;
  }
}

function isExistingRegularFile(
  filePath: string,
  batch?: RebasePathBatchContext,
): boolean {
  try {
    return lstatSync(filePath).isFile();
  } catch (error) {
    recordReadFailure(error, batch);
    return false;
  }
}

export function cachedExistsSync(
  filePath: string,
  batch?: RebasePathBatchContext,
): boolean | null {
  const hit = batch?.existsCache.get(filePath);
  if (hit !== undefined) return hit;
  let exists: boolean | null;
  try {
    exists = statSync(filePath, { throwIfNoEntry: false }) !== undefined;
  } catch (error) {
    exists = recordReadFailure(error) ? null : false;
  }
  batch?.existsCache.set(filePath, exists);
  return exists;
}

export function isExistingContainedFile(
  rootDir: string,
  candidate: string,
  batch?: RebasePathBatchContext,
): boolean {
  const activeBatch = batch && batch.dataDir === rootDir ? batch : undefined;
  // A positive match may have been deleted or replaced by a symlink.
  const hit = activeBatch?.containedFileCache.get(candidate);
  if (hit === false) return false;
  const contained =
    isPathInsideDirectory(
      rootDir,
      candidate,
      activeBatch ? activeBatch.resolvedDataDir : undefined,
    ) &&
    isExistingRegularFile(candidate, activeBatch) &&
    isRealPathInsideDirectory(rootDir, candidate, activeBatch);
  if (activeBatch) {
    if (hit && !contained) activeBatch.incomplete = true;
    activeBatch.containedFileCache.set(candidate, contained);
  }
  return contained;
}
