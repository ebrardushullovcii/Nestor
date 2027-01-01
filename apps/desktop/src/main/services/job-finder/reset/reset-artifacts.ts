import {
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import type { Dirent } from "node:fs";
import path from "node:path";
import {
  getJobFinderResetIntentFilePath,
  getJobFinderResetInvalidIntentMarkerFilePath,
  getJobFinderResetTrashRootDirectory,
  getJobFinderUserDataDirectory,
} from "../paths";
import {
  JOB_FINDER_RESET_TRASH_DIRECTORY_PREFIX,
  isRecord,
  parseResetIntentMarker,
} from "../reset-intent-marker";
import {
  isNodeFileSystemNotFoundError,
  isNodeFileSystemNotDirectoryError,
  syncFilePath,
  syncDirectoryBestEffort,
} from "./reset-file-moves";

const RESET_TRASH_DIRECTORY_NAME_PATTERN =
  /^job-finder-reset-[a-zA-Z0-9-]{8,64}$/;

const RESET_MARKER_TEMP_FILE_NAME_PATTERN =
  /^job-finder-reset-intent\.json\.[a-zA-Z0-9-]{8,64}\.tmp$/;

const RESET_QUARANTINE_SIDECAR_SUFFIX = ".pending-trash.json";

const RESET_QUARANTINE_SIDECAR_VERSION = 1;

const RESET_QUARANTINE_SIDECAR_FILE_NAME_PATTERN = new RegExp(
  `^job-finder-reset-intent\\.invalid-.+\\.json${RESET_QUARANTINE_SIDECAR_SUFFIX}$`,
);

const RESET_QUARANTINE_SIDECAR_TEMP_FILE_NAME_PATTERN = new RegExp(
  `^job-finder-reset-intent\\.invalid-.+\\.json${RESET_QUARANTINE_SIDECAR_SUFFIX}\\.tmp$`,
);

const RESET_ARTIFACT_STALE_MS = 60 * 60 * 1000;

async function isStaleResetArtifactPath(targetPath: string): Promise<boolean> {
  try {
    const stats = await stat(targetPath);
    return Date.now() - stats.mtimeMs >= RESET_ARTIFACT_STALE_MS;
  } catch {
    return false;
  }
}

function warnSkippedStaleResetArtifact(artifactName: string, error: unknown) {
  console.warn(
    `[Desktop] A stale Job Finder reset artifact (${artifactName}) could not be cleaned up; it is left in place and nothing else was touched.`,
    error,
  );
}

interface ResetQuarantinePendingTrashSidecar {
  version: number;
  quarantinedAt: string;
  pendingTrashDirectoryNames: readonly string[];
}

async function readProtectedResetToken(): Promise<string | null> {
  try {
    const rawMarker = await readFile(getJobFinderResetIntentFilePath(), "utf8");
    return parseResetIntentMarker(rawMarker).token;
  } catch {
    return null;
  }
}

function getQuarantinePendingTrashSidecarFilePath(quarantinedFileName: string) {
  return path.join(
    getJobFinderUserDataDirectory(),
    `${quarantinedFileName}${RESET_QUARANTINE_SIDECAR_SUFFIX}`,
  );
}

function parsePendingTrashDirectoryNames(
  rawSidecar: string,
): readonly string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawSidecar);
  } catch {
    return [];
  }

  if (
    !isRecord(parsed) ||
    parsed.version !== RESET_QUARANTINE_SIDECAR_VERSION
  ) {
    return [];
  }

  if (!Array.isArray(parsed.pendingTrashDirectoryNames)) {
    return [];
  }

  return parsed.pendingTrashDirectoryNames.filter(
    (name): name is string =>
      typeof name === "string" && RESET_TRASH_DIRECTORY_NAME_PATTERN.test(name),
  );
}

async function listQuarantinePendingTrashDirents(): Promise<Dirent[]> {
  try {
    const dirents = await readdir(getJobFinderUserDataDirectory(), {
      withFileTypes: true,
    });
    return dirents.filter((dirent) =>
      RESET_QUARANTINE_SIDECAR_FILE_NAME_PATTERN.test(dirent.name),
    );
  } catch (error) {
    if (
      !isNodeFileSystemNotFoundError(error) &&
      !isNodeFileSystemNotDirectoryError(error)
    ) {
      console.warn(
        "[Desktop] Skipped reading quarantined Job Finder reset marker evidence.",
        error,
      );
    }
    return [];
  }
}

async function readProtectedResetTrashDirectoryNames(): Promise<Set<string>> {
  const protectedNames = new Set<string>();

  const protectedToken = await readProtectedResetToken();
  if (protectedToken) {
    protectedNames.add(
      `${JOB_FINDER_RESET_TRASH_DIRECTORY_PREFIX}${protectedToken}`,
    );
  }

  for (const dirent of await listQuarantinePendingTrashDirents()) {
    try {
      const rawSidecar = await readFile(
        path.join(getJobFinderUserDataDirectory(), dirent.name),
        "utf8",
      );
      for (const name of parsePendingTrashDirectoryNames(rawSidecar)) {
        protectedNames.add(name);
      }
    } catch (error) {
      console.warn(
        "[Desktop] Skipped unreadable quarantined Job Finder reset marker evidence; its listed trash stays untouched only while readable.",
        error,
      );
    }
  }

  return protectedNames;
}

export async function sweepStaleJobFinderResetArtifacts(): Promise<void> {
  const protectedTrashDirectoryNames =
    await readProtectedResetTrashDirectoryNames();

  let trashDirents: Dirent[] = [];
  try {
    trashDirents = await readdir(getJobFinderResetTrashRootDirectory(), {
      withFileTypes: true,
    });
  } catch (error) {
    if (
      !isNodeFileSystemNotFoundError(error) &&
      !isNodeFileSystemNotDirectoryError(error)
    ) {
      console.warn(
        "[Desktop] Skipped scanning for stale Job Finder reset trash directories.",
        error,
      );
    }
  }

  for (const dirent of trashDirents) {
    if (!RESET_TRASH_DIRECTORY_NAME_PATTERN.test(dirent.name)) {
      continue;
    }

    if (protectedTrashDirectoryNames.has(dirent.name)) {
      continue;
    }

    const trashDirectoryPath = path.join(
      getJobFinderResetTrashRootDirectory(),
      dirent.name,
    );
    if (!(await isStaleResetArtifactPath(trashDirectoryPath))) {
      continue;
    }

    try {
      await rm(trashDirectoryPath, { recursive: true, force: true });
    } catch (error) {
      warnSkippedStaleResetArtifact(dirent.name, error);
    }
  }

  let userDataDirents: Dirent[] = [];
  try {
    userDataDirents = await readdir(getJobFinderUserDataDirectory(), {
      withFileTypes: true,
    });
  } catch (error) {
    if (
      !isNodeFileSystemNotFoundError(error) &&
      !isNodeFileSystemNotDirectoryError(error)
    ) {
      console.warn(
        "[Desktop] Skipped scanning for stale Job Finder reset marker temp files.",
        error,
      );
    }
  }

  for (const dirent of userDataDirents) {
    if (
      !RESET_MARKER_TEMP_FILE_NAME_PATTERN.test(dirent.name) &&
      !RESET_QUARANTINE_SIDECAR_TEMP_FILE_NAME_PATTERN.test(dirent.name)
    ) {
      continue;
    }

    const temporaryMarkerPath = path.join(
      getJobFinderUserDataDirectory(),
      dirent.name,
    );
    if (!(await isStaleResetArtifactPath(temporaryMarkerPath))) {
      continue;
    }

    try {
      await rm(temporaryMarkerPath, { recursive: true, force: true });
    } catch (error) {
      warnSkippedStaleResetArtifact(dirent.name, error);
    }
  }
}

function buildQuarantineTimestampSuffix(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

async function listValidatedResetTrashDirectoryNames(): Promise<
  readonly string[]
> {
  let trashDirents: Dirent[];
  try {
    trashDirents = await readdir(getJobFinderResetTrashRootDirectory(), {
      withFileTypes: true,
    });
  } catch (error) {
    if (
      !isNodeFileSystemNotFoundError(error) &&
      !isNodeFileSystemNotDirectoryError(error)
    ) {
      console.warn(
        "[Desktop] Skipped enumerating Job Finder reset trash directories before quarantining an invalid marker.",
        error,
      );
    }
    return [];
  }

  return trashDirents
    .filter(
      (dirent) =>
        dirent.isDirectory() &&
        RESET_TRASH_DIRECTORY_NAME_PATTERN.test(dirent.name),
    )
    .map((dirent) => dirent.name);
}

async function retainPendingResetTrashDirectories(
  pendingTrashDirectoryNames: readonly string[],
): Promise<void> {
  for (const directoryName of pendingTrashDirectoryNames) {
    const originalPath = path.join(
      getJobFinderResetTrashRootDirectory(),
      directoryName,
    );
    const retainedPath = `${originalPath}.held`;
    try {
      await rename(originalPath, retainedPath);
    } catch (error) {
      console.warn(
        "[Desktop] Pending Job Finder reset trash could not be renamed out of the sweepable namespace; it stays in place, nothing deletes it in this session, and support should preserve it.",
        error,
      );
    }
  }
}

async function writeQuarantinePendingTrashSidecar(input: {
  quarantinedFileName: string;
  pendingTrashDirectoryNames: readonly string[];
}): Promise<boolean> {
  const sidecarPath = getQuarantinePendingTrashSidecarFilePath(
    input.quarantinedFileName,
  );
  const temporarySidecarPath = `${sidecarPath}.tmp`;
  const sidecarPayload: ResetQuarantinePendingTrashSidecar = {
    version: RESET_QUARANTINE_SIDECAR_VERSION,
    quarantinedAt: new Date().toISOString(),
    pendingTrashDirectoryNames: [...input.pendingTrashDirectoryNames],
  };

  try {
    await writeFile(
      temporarySidecarPath,
      `${JSON.stringify(sidecarPayload)}\n`,
      "utf8",
    );
    await syncFilePath(temporarySidecarPath);
    try {
      await rename(temporarySidecarPath, sidecarPath);
    } catch (error) {
      await rm(temporarySidecarPath, { force: true }).catch(() => undefined);
      throw error;
    }
    await syncDirectoryBestEffort(path.dirname(sidecarPath));
    return true;
  } catch (error) {
    console.warn(
      "[Desktop] The set-aside Job Finder reset files discovered next to an invalid marker could not be recorded durably; renaming them out of the sweepable namespace instead.",
      error,
    );
    await retainPendingResetTrashDirectories(input.pendingTrashDirectoryNames);
    return false;
  }
}

interface QuarantineInvalidResetIntentMarkerResult {
  quarantinedFileName: string | null;
  pendingTrashDirectoryNames: readonly string[];
}

export async function quarantineInvalidResetIntentMarker(
  reason: "malformed" | "oversized",
): Promise<QuarantineInvalidResetIntentMarkerResult> {
  const pendingTrashDirectoryNames =
    await listValidatedResetTrashDirectoryNames();
  const hasPendingTrash = pendingTrashDirectoryNames.length > 0;
  const markerPath = getJobFinderResetIntentFilePath();
  const quarantinePath = getJobFinderResetInvalidIntentMarkerFilePath(
    buildQuarantineTimestampSuffix(),
  );

  try {
    await rename(markerPath, quarantinePath);
  } catch (error) {
    console.warn(
      `[Desktop] An invalid Job Finder reset intent marker (${reason}) could not be quarantined; startup continues without applying any reset, no data paths were modified${
        hasPendingTrash
          ? ", and any previously set-aside reset files stay retained in the reset trash"
          : ""
      }.`,
      error,
    );
    return { quarantinedFileName: null, pendingTrashDirectoryNames };
  }

  const quarantinedFileName: string | null = path.basename(quarantinePath);
  if (hasPendingTrash) {
    await writeQuarantinePendingTrashSidecar({
      quarantinedFileName,
      pendingTrashDirectoryNames,
    });
    console.warn(
      `[Desktop] Quarantined an invalid Job Finder reset intent marker (${reason}) as ${path.basename(quarantinePath)}; ${
        pendingTrashDirectoryNames.length
      } set-aside reset trash location(s) were found and are being retained. Recovery is paused, nothing will be deleted automatically, and no further reset work was applied.`,
    );
  } else {
    console.warn(
      `[Desktop] Quarantined an invalid Job Finder reset intent marker (${reason}) as ${path.basename(quarantinePath)}; startup continues without applying any reset and no data paths were modified.`,
    );
  }

  return { quarantinedFileName, pendingTrashDirectoryNames };
}
