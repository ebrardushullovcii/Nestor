import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  getJobFinderResetIntentFilePath,
  getJobFinderResetTrashDirectory,
  resolveJobFinderWorkspaceRelativePath,
} from "../paths";
import {
  JOB_FINDER_RESET_TRASH_DIRECTORY_PREFIX,
  RESET_INTENT_MARKER_VERSION,
  listResetSourceRelativePaths,
  type JobFinderResetIntent,
  type JobFinderResetIntentEntry,
} from "../reset-intent-marker";

interface ResetIntentRollbackResult {
  restoredAll: boolean;
  markerRemoved: boolean;
  unrestoredSourcePaths: readonly string[];
}

export class JobFinderResetFileMoveError extends Error {
  readonly restoredAllMovedSources: boolean;
  readonly markerRemoved: boolean;
  readonly unrestoredSourcePathCount: number;

  constructor(input: {
    originalError: unknown;
    rollback: ResetIntentRollbackResult;
  }) {
    super(buildFailedResetFileMoveMessage(input), {
      cause: input.originalError,
    });
    this.name = "JobFinderResetFileMoveError";
    this.restoredAllMovedSources = input.rollback.restoredAll;
    this.markerRemoved = input.rollback.markerRemoved;
    this.unrestoredSourcePathCount =
      input.rollback.unrestoredSourcePaths.length;
  }
}

export function isNodeFileSystemNotFoundError(error: unknown): boolean {
  return isNodeErrorCode(error, "ENOENT");
}

export function isNodeFileSystemNotDirectoryError(error: unknown): boolean {
  return isNodeErrorCode(error, "ENOTDIR");
}

function isNodeErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

function describeUnknownError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function buildFailedResetFileMoveMessage(input: {
  originalError: unknown;
  rollback: ResetIntentRollbackResult;
}): string {
  const restorationDetail = input.rollback.restoredAll
    ? "all moved files were restored"
    : `${input.rollback.unrestoredSourcePaths.length} moved file(s) remain in the reset trash`;
  const markerDetail = input.rollback.markerRemoved
    ? "the pending reset marker was removed, so the next launch will not reset anything"
    : "the pending reset marker was retained, so the next launch completes the reset during startup recovery";

  return `[Desktop] Job Finder workspace reset stopped before completion (${describeUnknownError(input.originalError)}); ${restorationDetail}, and ${markerDetail}.`;
}

function buildResetIntentEntries(token: string): JobFinderResetIntentEntry[] {
  return listResetSourceRelativePaths().map((sourcePath) => ({
    sourcePath,
    trashPath: `trash/${JOB_FINDER_RESET_TRASH_DIRECTORY_PREFIX}${token}/${sourcePath}`,
  }));
}

export async function syncFilePath(filePath: string) {
  // Opened for update, not for reading: Windows refuses fsync on a read-only
  // handle with EPERM, which aborted every workspace reset there before a
  // single file had been moved. POSIX is happy either way.
  const handle = await open(filePath, "r+");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function syncDirectoryBestEffort(directoryPath: string) {
  try {
    const handle = await open(directoryPath, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // Directory flushing is unsupported on some platforms; the synced marker
    // file plus the atomic rename already bound the durability window.
  }
}

async function writeResetIntentMarker(intent: JobFinderResetIntent) {
  const markerPath = getJobFinderResetIntentFilePath();
  const temporaryMarkerPath = `${markerPath}.${intent.token}.tmp`;
  const markerPayload = {
    version: RESET_INTENT_MARKER_VERSION,
    token: intent.token,
    createdAt: new Date().toISOString(),
    entries: intent.entries.map((entry) => ({
      sourcePath: entry.sourcePath,
      trashPath: entry.trashPath,
    })),
  };

  await writeFile(
    temporaryMarkerPath,
    `${JSON.stringify(markerPayload)}\n`,
    "utf8",
  );
  await syncFilePath(temporaryMarkerPath);
  try {
    await rename(temporaryMarkerPath, markerPath);
  } catch (error) {
    await rm(temporaryMarkerPath, { force: true }).catch(() => undefined);
    throw error;
  }
  await syncDirectoryBestEffort(path.dirname(markerPath));
}

async function moveSingleResetIntentSourceToTrash(
  entry: JobFinderResetIntentEntry,
): Promise<boolean> {
  const sourceAbsolutePath = resolveJobFinderWorkspaceRelativePath(
    entry.sourcePath,
  );
  const trashAbsolutePath = resolveJobFinderWorkspaceRelativePath(
    entry.trashPath,
  );

  await mkdir(path.dirname(trashAbsolutePath), { recursive: true });
  try {
    await rename(sourceAbsolutePath, trashAbsolutePath);
  } catch (error) {
    if (isNodeFileSystemNotFoundError(error)) {
      return false;
    }
    throw error;
  }
  return true;
}

export async function moveResetIntentSourcesToTrash(
  intent: JobFinderResetIntent,
): Promise<readonly JobFinderResetIntentEntry[]> {
  const movedEntries: JobFinderResetIntentEntry[] = [];
  for (const entry of intent.entries) {
    const moved = await moveSingleResetIntentSourceToTrash(entry);
    if (moved) {
      movedEntries.push(entry);
    }
  }
  return movedEntries;
}

async function restoreMovedResetIntentSources(
  movedEntries: readonly JobFinderResetIntentEntry[],
): Promise<Omit<ResetIntentRollbackResult, "markerRemoved">> {
  const unrestoredSourcePaths: string[] = [];

  for (const entry of [...movedEntries].reverse()) {
    try {
      await rename(
        resolveJobFinderWorkspaceRelativePath(entry.trashPath),
        resolveJobFinderWorkspaceRelativePath(entry.sourcePath),
      );
    } catch (error) {
      if (!isNodeFileSystemNotFoundError(error)) {
        unrestoredSourcePaths.push(entry.sourcePath);
      }
    }
  }

  return {
    restoredAll: unrestoredSourcePaths.length === 0,
    unrestoredSourcePaths,
  };
}

async function compensateFailedResetFileMoves(
  originalError: unknown,
  movedEntries: readonly JobFinderResetIntentEntry[],
): Promise<JobFinderResetFileMoveError> {
  const rollback = await restoreMovedResetIntentSources(movedEntries);

  let markerRemoved = false;
  if (rollback.restoredAll) {
    try {
      await removeResetIntentMarker();
      markerRemoved = true;
    } catch (markerRemovalError) {
      console.warn(
        "[Desktop] The Job Finder workspace files were restored, but the pending reset marker could not be removed; startup recovery completes the reset on the next launch.",
        markerRemovalError,
      );
    }
  } else {
    console.warn(
      `[Desktop] ${rollback.unrestoredSourcePaths.length} moved Job Finder location(s) could not be restored after a failed reset; retaining the pending reset marker so the next startup completes the reset.`,
      originalError,
    );
  }

  return new JobFinderResetFileMoveError({
    originalError,
    rollback: { ...rollback, markerRemoved },
  });
}

export async function removeResetIntentMarker() {
  await rm(getJobFinderResetIntentFilePath(), { force: true });
  await syncDirectoryBestEffort(
    path.dirname(getJobFinderResetIntentFilePath()),
  );
}

export async function removeResetTrashDirectory(token: string) {
  try {
    await rm(getJobFinderResetTrashDirectory(token), {
      recursive: true,
      force: true,
    });
  } catch (error) {
    console.warn(
      "[Desktop] Failed to clean the Job Finder reset trash directory; the workspace reset itself already succeeded.",
      error,
    );
  }
}

export async function beginJobFinderWorkspaceResetFileMoves(): Promise<JobFinderResetIntent> {
  const token = randomUUID();
  const intent: JobFinderResetIntent = {
    token,
    entries: buildResetIntentEntries(token),
  };

  await writeResetIntentMarker(intent);

  const movedEntries: JobFinderResetIntentEntry[] = [];
  try {
    for (const entry of intent.entries) {
      const moved = await moveSingleResetIntentSourceToTrash(entry);
      if (moved) {
        movedEntries.push(entry);
      }
    }
  } catch (error) {
    throw await compensateFailedResetFileMoves(error, movedEntries);
  }

  return intent;
}
