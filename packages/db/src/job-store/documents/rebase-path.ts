import path from "node:path";
import {
  isPathInsideDirectory,
  hasUnsafeTraversal,
  extractSafeSegments,
  extractSafeFileName,
  isAbsoluteAnyOs,
  isForeignOsAbsolutePath,
} from "./path-text";
import {
  type RebasePathBatchContext,
  isRealPathInsideDirectory,
  cachedExistsSync,
  isExistingContainedFile,
} from "./file-checks";
import {
  type ExpectedSha256,
  parseExpectedSha256,
  matchesExpectedSha256,
  findFileBySha256InSubdirs,
} from "./file-digests";

const PROFILE_DOCUMENT_ROOTS = ["documents", "exports"] as const;

type ProfileDocumentRoot = (typeof PROFILE_DOCUMENT_ROOTS)[number];

/**
 * Subpaths that unambiguously belong to Nestor's managed profile layout.
 * When a stored path points inside one of these subpaths and the exact
 * relative file does not exist in the active profile, we must NOT collapse it
 * to a bare basename lookup (which could cross-wire a missing UUID-scoped
 * resume PDF to a different job's file of the same filename).
 */
const STRUCTURED_PROFILE_SUBPATHS: readonly string[] = [
  "documents/resumes/",
  "documents/candidate-assets/",
  "documents/application-documents/",
  "exports/",
];

const RESUME_PDF_FALLBACK_SUBDIRS: readonly string[] = [
  "documents/resumes/generated",
  "documents/resumes/applications",
  "documents/resumes",
  "exports",
  "documents",
];

interface RebaseProfileDocumentPathOptions {
  /**
   * Relative subdirectories under `dataDir` to search by basename when a dead
   * unstructured absolute path (such as `/tmp/...`) has no matching profile
   * subdirectory marker.
   */
  fallbackSubdirs?: readonly string[] | undefined;
  /**
   * Optional expected 64-hex SHA-256 digest. When provided, fallback resolution
   * inside `fallbackSubdirs` only accepts a file whose SHA-256 matches, never
   * cross-wiring to a different file that happens to share the same basename.
   */
  sha256?: string | null | undefined;
  /** Cleanup only: keep both paths while the original is inaccessible. */
  pathsInUse?: Set<string> | undefined;
  /** Override platform detection (primarily for cross-OS unit tests). */
  platform?: NodeJS.Platform | undefined;
  /** Optional per-batch cache sharing directory/realpath/SHA-256 work across rows. */
  batch?: RebasePathBatchContext | undefined;
}

export function originalExists(
  storedPath: string,
  expected: ExpectedSha256,
  batch?: RebasePathBatchContext,
): boolean | null {
  const exists = cachedExistsSync(storedPath, batch);
  // A copied profile may point into another account. A valid digest can
  // still prove identity without access to the original.
  if (exists === null && !expected.valid && batch) batch.incomplete = true;
  return exists;
}

interface RootMarkerMatch {
  root: ProfileDocumentRoot;
  index: number;
  subpath: string;
  isStructured: boolean;
}

export function findRootMarkerMatches(
  normalizedPath: string,
): RootMarkerMatch[] {
  const lowered = normalizedPath.toLowerCase();
  const matches: RootMarkerMatch[] = [];
  for (const root of PROFILE_DOCUMENT_ROOTS) {
    const marker = `/${root}/`;
    let searchFrom = lowered.length;
    while (searchFrom >= 0) {
      const index = lowered.lastIndexOf(marker, searchFrom);
      if (index === -1) break;
      const subpath = normalizedPath.slice(index + marker.length);
      const loweredRelative = `${root}/${subpath.toLowerCase()}`;
      const isStructured = STRUCTURED_PROFILE_SUBPATHS.some((prefix) =>
        loweredRelative.startsWith(prefix),
      );
      matches.push({ root, index, subpath, isStructured });
      searchFrom = index - 1;
    }
  }
  matches.sort((left, right) => right.index - left.index);
  return matches;
}

interface StoredPathContext {
  /** The stored path with `/` separators. */
  normalized: string;
  dataDir: string;
  batch: RebasePathBatchContext | undefined;
  expectedSha: ExpectedSha256;
}

/** A path that starts at a profile folder; null when it starts elsewhere. */
function rebaseRelativePath(
  storedPath: string,
  { normalized, dataDir, batch, expectedSha }: StoredPathContext,
): string | null {
  const resolvedDataDir = batch?.resolvedDataDir;
  const relativeCandidate = normalized.replace(/^(?:\.\/)+/u, "");
  const loweredRelative = relativeCandidate.toLowerCase();

  for (const root of PROFILE_DOCUMENT_ROOTS) {
    const prefix = `${root}/`;
    if (!loweredRelative.startsWith(prefix)) continue;
    const segments = extractSafeSegments(
      relativeCandidate.slice(prefix.length),
    );
    if (!segments) return storedPath;
    const rebased = path.join(dataDir, root, ...segments);
    if (!isPathInsideDirectory(dataDir, rebased, resolvedDataDir))
      return storedPath;
    const exists = cachedExistsSync(rebased, batch);
    if (exists === null) {
      if (batch) batch.incomplete = true;
      return storedPath;
    }
    if (exists) {
      if (!isRealPathInsideDirectory(dataDir, rebased, batch))
        return storedPath;
      if (!matchesExpectedSha256(rebased, expectedSha, batch))
        return storedPath;
    } else if (expectedSha.provided && !expectedSha.valid) {
      return storedPath;
    }
    return rebased;
  }
  return null;
}

/**
 * A path with a profile folder somewhere in it; null when it has none. A path
 * inside Nestor's own layout whose file is missing here stays as it was.
 */
function rebaseAtFolderName(
  storedPath: string,
  { normalized, dataDir, batch }: StoredPathContext,
  {
    foreignOs,
    isMatch,
  }: { foreignOs: boolean; isMatch: (candidate: string) => boolean },
): string | null {
  const resolvedDataDir = batch?.resolvedDataDir;
  const matches = findRootMarkerMatches(normalized);
  let matchedStructuredRoot = false;

  for (const match of matches) {
    if (match.isStructured) matchedStructuredRoot = true;
    const segments = extractSafeSegments(match.subpath);
    if (!segments) continue;
    const rebased = path.join(dataDir, match.root, ...segments);
    if (!isPathInsideDirectory(dataDir, rebased, resolvedDataDir)) continue;
    if (!foreignOs && path.resolve(storedPath) === path.resolve(rebased)) {
      return storedPath;
    }
    if (isMatch(rebased)) return rebased;
  }

  if (matchedStructuredRoot) return storedPath;
  return null;
}

/** The same file name in one of the folders, else the same content. */
function findInSubdirs(
  fallbackSubdirs: readonly string[],
  { normalized, dataDir, batch, expectedSha }: StoredPathContext,
  matchesCandidate: (candidate: string) => boolean,
): string | null {
  const baseName = extractSafeFileName(normalized);
  if (baseName) {
    for (const subdir of fallbackSubdirs) {
      const candidate = path.join(dataDir, ...subdir.split("/"), baseName);
      if (matchesCandidate(candidate)) return candidate;
    }
  }
  if (expectedSha.valid) {
    const shaMatch = findFileBySha256InSubdirs(
      dataDir,
      fallbackSubdirs,
      expectedSha.valid,
      batch,
    );
    if (shaMatch) return shaMatch;
  }
  return null;
}

/**
 * Resolves a stored profile document path against the active profile directory
 * (`dataDir`) across OS and profile relocations.
 *
 * - Relative paths under `documents/...` or `exports/...` (with `/` or `\`
 *   separators) always resolve into `dataDir` when traversal-free.
 * - Absolute paths (POSIX or Windows) containing `/documents/...` or
 *   `/exports/...` resolve into `dataDir` when the original path is from
 *   another OS or no longer exists on disk and the active profile copy exists.
 * - Dead unstructured absolute paths (such as `/tmp/...`, `/private/tmp/...`,
 *   `/var/folders/...`, or temp/external paths) fall back to basename lookup
 *   inside `options.fallbackSubdirs`.
 * - Path traversal (`..`), null bytes, embedded drive prefixes, and symlinks
 *   escaping `dataDir` are always rejected (returning `storedPath` unchanged).
 */
export function rebaseProfileDocumentPath(
  storedPath: string,
  dataDir: string | null,
  options: RebaseProfileDocumentPathOptions = {},
): string {
  if (!dataDir || !storedPath) return storedPath;
  const normalized = storedPath.replaceAll("\\", "/");
  if (hasUnsafeTraversal(normalized)) return storedPath;

  const platform = options.platform ?? process.platform;
  const batch =
    options.batch && options.batch.dataDir === dataDir
      ? options.batch
      : undefined;
  const expectedSha = parseExpectedSha256(options.sha256);
  const context = { normalized, dataDir, batch, expectedSha };
  const relative = rebaseRelativePath(storedPath, context);
  if (relative !== null) return relative;

  const foreignOs = isForeignOsAbsolutePath(storedPath, platform);
  // Check lazily: active-profile paths need no stat of the original.
  let exists: boolean | null | undefined = foreignOs ? false : undefined;
  const canSearch = () => {
    if (exists === undefined)
      exists = originalExists(storedPath, expectedSha, batch);
    if (exists !== null) return !exists;
    options.pathsInUse?.add(storedPath);
    return !!expectedSha.valid || !!options.pathsInUse;
  };
  const matchesCandidate = (candidate: string) => {
    if (!isExistingContainedFile(dataDir, candidate, batch)) return false;
    if (exists === null) {
      options.pathsInUse?.add(candidate);
      if (!expectedSha.valid) return false;
    }
    return matchesExpectedSha256(candidate, expectedSha, batch);
  };
  const atMarker = rebaseAtFolderName(storedPath, context, {
    foreignOs,
    isMatch: (candidate) => canSearch() && matchesCandidate(candidate),
  });
  if (atMarker !== null) return atMarker;

  const fallbackSubdirs = options.fallbackSubdirs ?? [];
  if (
    fallbackSubdirs.length > 0 &&
    isAbsoluteAnyOs(storedPath) &&
    canSearch()
  ) {
    const found = findInSubdirs(fallbackSubdirs, context, matchesCandidate);
    if (found) return found;
  }

  return storedPath;
}

/**
 * Resolves a stored resume PDF path against the active profile data directory
 * across OS moves, relocated `/documents/...` or `/exports/...` paths, and
 * legacy `/tmp/...` paths whose original location no longer exists on disk.
 */
export function rebaseResumePdfPath(
  storedPath: string,
  dataDir: string | null,
  options: Pick<
    RebaseProfileDocumentPathOptions,
    "platform" | "sha256" | "batch" | "pathsInUse"
  > = {},
): string {
  return rebaseProfileDocumentPath(storedPath, dataDir, {
    fallbackSubdirs: RESUME_PDF_FALLBACK_SUBDIRS,
    pathsInUse: options.pathsInUse,
    ...(options.sha256 !== undefined ? { sha256: options.sha256 } : {}),
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.batch ? { batch: options.batch } : {}),
  });
}
