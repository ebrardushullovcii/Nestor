import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { readCompanionBuildInfo } from "./companion-build-info";

const EXTENSION_DIR_NAME = "browser-extension";
const BUILD_INFO_FILE = "build-info.json";
const MANIFEST_FILE = "manifest.json";

export interface SyncStableExtensionResult {
  directory: string;
  synced: boolean;
  usedFallback: boolean;
}

function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function collectRelativeFiles(currentDir: string, prefix = ""): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = join(currentDir, entry.name);
    const relativePath = prefix ? join(prefix, entry.name) : entry.name;
    if (entry.isDirectory()) {
      files.push(...collectRelativeFiles(fullPath, relativePath));
    } else if (entry.isFile()) {
      files.push(relativePath);
    } else if (entry.isSymbolicLink()) {
      const target = statSync(fullPath);
      if (target.isDirectory()) {
        files.push(...collectRelativeFiles(fullPath, relativePath));
      } else if (target.isFile()) {
        files.push(relativePath);
      }
    }
  }
  return files;
}

function ensureWritable(targetPath: string, isDirectory: boolean): void {
  try {
    const mode = statSync(targetPath).mode;
    const required = isDirectory ? 0o700 : 0o600;
    if ((mode & required) !== required) {
      chmodSync(targetPath, mode | required);
    }
  } catch {
    /* Best-effort permission normalization for read-only packaged assets. */
  }
}

function removeEntry(targetPath: string): void {
  try {
    const info = lstatSync(targetPath);
    if (info.isDirectory()) {
      ensureWritable(targetPath, true);
      for (const child of readdirSync(targetPath)) {
        removeEntry(join(targetPath, child));
      }
    } else if (!info.isSymbolicLink()) {
      ensureWritable(targetPath, false);
    }
  } catch {
    /* Let rmSync handle missing or already-removed entries. */
  }
  rmSync(targetPath, { recursive: true, force: true });
}

function copyFileOverwriting(sourcePath: string, targetPath: string): void {
  const existing = lstatSync(targetPath, { throwIfNoEntry: false });
  if (existing) {
    if (existing.isDirectory() || existing.isSymbolicLink()) {
      removeEntry(targetPath);
    } else {
      ensureWritable(targetPath, false);
    }
  }
  copyFileSync(sourcePath, targetPath);
  ensureWritable(targetPath, false);
}

function mirrorDirectory(
  sourceDir: string,
  targetDir: string,
  deferBuildInfo: boolean,
): void {
  const existingTarget = lstatSync(targetDir, { throwIfNoEntry: false });
  if (existingTarget && !existingTarget.isDirectory()) {
    removeEntry(targetDir);
  }
  mkdirSync(targetDir, { recursive: true });
  ensureWritable(targetDir, true);

  const sourceEntries = readdirSync(sourceDir, { withFileTypes: true });
  const expectedNames = new Set<string>();
  let deferredBuildInfoSource: string | null = null;

  for (const entry of sourceEntries) {
    const sourcePath = join(sourceDir, entry.name);
    const targetPath = join(targetDir, entry.name);
    let isDir = entry.isDirectory();
    let isFile = entry.isFile();
    if (!isDir && !isFile && entry.isSymbolicLink()) {
      const resolved = statSync(sourcePath);
      isDir = resolved.isDirectory();
      isFile = resolved.isFile();
    }
    if (!isDir && !isFile) continue;

    expectedNames.add(entry.name);
    if (isDir) {
      mirrorDirectory(sourcePath, targetPath, false);
    } else if (deferBuildInfo && entry.name === BUILD_INFO_FILE) {
      deferredBuildInfoSource = sourcePath;
    } else {
      copyFileOverwriting(sourcePath, targetPath);
    }
  }

  for (const targetEntry of readdirSync(targetDir)) {
    if (!expectedNames.has(targetEntry)) {
      removeEntry(join(targetDir, targetEntry));
    }
  }

  // Write build-info.json last so an interrupted copy retries on the next launch.
  if (deferredBuildInfoSource) {
    copyFileOverwriting(
      deferredBuildInfoSource,
      join(targetDir, BUILD_INFO_FILE),
    );
  }
}

/**
 * Mirror the bundled Chrome Companion extension into the stable,
 * build-independent `<userData>/browser-extension` directory so upgrades and
 * reinstalls never invalidate Chrome's unpacked extension path.
 */
export function syncStableExtensionFolder(
  sourceDir: string,
  userDataDir: string,
): SyncStableExtensionResult {
  if (!isRegularFile(join(sourceDir, MANIFEST_FILE))) {
    return { directory: sourceDir, synced: false, usedFallback: true };
  }

  const targetDir = join(userDataDir, EXTENSION_DIR_NAME);
  if (resolve(sourceDir) === resolve(targetDir)) {
    return { directory: targetDir, synced: false, usedFallback: false };
  }

  try {
    const expectedFiles = collectRelativeFiles(sourceDir);
    const sourceInfo = readCompanionBuildInfo(sourceDir);
    const targetInfo = readCompanionBuildInfo(targetDir);

    const upToDate =
      sourceInfo !== null &&
      targetInfo !== null &&
      targetInfo.buildId === sourceInfo.buildId &&
      expectedFiles.every((relativePath) =>
        isRegularFile(join(targetDir, relativePath)),
      );

    if (upToDate) {
      return { directory: targetDir, synced: false, usedFallback: false };
    }

    mirrorDirectory(sourceDir, targetDir, true);
    return { directory: targetDir, synced: true, usedFallback: false };
  } catch {
    return { directory: sourceDir, synced: false, usedFallback: true };
  }
}
