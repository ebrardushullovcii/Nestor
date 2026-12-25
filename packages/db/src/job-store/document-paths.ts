import { createHash } from "node:crypto";
import {
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  type Dirent,
} from "node:fs";
import path from "node:path";

import type { JobStore } from "./job-store";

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

const RESUME_SOURCE_FALLBACK_SUBDIRS: readonly string[] = [
  "documents/resumes",
  "documents",
  "exports",
  "documents/resumes/generated",
];

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/iu;

const rebasedResumeStores = new WeakSet<JobStore>();
const rebasedArtifactStores = new WeakSet<JobStore>();
const rebasedProfileStores = new WeakSet<JobStore>();
const rebasedProfileHistoryStores = new WeakSet<JobStore>();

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

export interface RebaseProfileDocumentPathOptions {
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

export interface ProfileResumeSourcePathMetadata {
  sourceId?: string | null | undefined;
  fileName?: string | null | undefined;
  sha256?: string | null | undefined;
  /** Override platform detection (primarily for cross-OS unit tests). */
  platform?: NodeJS.Platform | undefined;
  /** Optional per-batch cache sharing directory/realpath/SHA-256 work across rows. */
  batch?: RebasePathBatchContext | undefined;
}

export function profileDataDirectory(store: JobStore): string | null {
  const rows = store.sql("PRAGMA database_list").all() as {
    name: string;
    file: string;
  }[];
  const mainFile = rows.find((row) => row.name === "main")?.file;
  return mainFile ? path.dirname(mainFile) : null;
}

function isPathInsideDirectory(
  rootDir: string,
  targetPath: string,
  resolvedRoot = path.resolve(rootDir),
): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  return (
    relative.length > 0 &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/** Only a genuine miss can be remembered as a completed relocation. */
function recordReadFailure(error: unknown, batch?: RebasePathBatchContext): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOENT" || code === "ENOTDIR") return false;
  if (batch) batch.incomplete = true;
  return true;
}

function isRealPathInsideDirectory(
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

function cachedExistsSync(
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

function originalExists(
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

function isExistingContainedFile(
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

function hasUnsafeTraversal(normalizedPath: string): boolean {
  if (normalizedPath.includes("\0")) return true;
  return normalizedPath.split("/").some((segment) => segment === "..");
}

function extractSafeSegments(subpath: string): string[] | null {
  if (subpath.includes("\0")) return null;
  const rawSegments = subpath.split("/").filter(Boolean);
  if (rawSegments.length === 0) return null;
  const segments: string[] = [];
  for (const segment of rawSegments) {
    if (segment === ".." || segment === ".") return null;
    // Reject Windows drive specifiers embedded inside a relative subpath.
    if (/^[A-Za-z]:/u.test(segment)) return null;
    segments.push(segment);
  }
  return segments.length > 0 ? segments : null;
}

function extractSafeFileName(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes("\0")) return null;
  const normalized = trimmed.replaceAll("\\", "/");
  if (hasUnsafeTraversal(normalized)) return null;
  const baseName = path.posix.basename(normalized);
  if (
    !baseName ||
    baseName === "." ||
    baseName === ".." ||
    /^[A-Za-z]:/u.test(baseName)
  ) {
    return null;
  }
  return baseName;
}

function isAbsoluteAnyOs(storedPath: string): boolean {
  return (
    storedPath.startsWith("/") ||
    storedPath.startsWith("\\\\") ||
    /^[A-Za-z]:[\\/]/u.test(storedPath)
  );
}

/**
 * True when `storedPath` is an absolute path written in another OS's syntax
 * (e.g., POSIX `/Users/...` on Windows, or Windows `C:\...` / `\\server\...` on
 * macOS/Linux). On Windows, Node's `existsSync("/Users/...")` resolves against
 * the current drive root; treating foreign-OS absolute paths as non-native
 * guarantees they always rebase into the active profile when present.
 */
export function isForeignOsAbsolutePath(
  storedPath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === "win32") {
    return storedPath.startsWith("/") && !storedPath.startsWith("//");
  }
  return /^[A-Za-z]:[\\/]/u.test(storedPath) || storedPath.startsWith("\\\\");
}

interface RootMarkerMatch {
  root: ProfileDocumentRoot;
  index: number;
  subpath: string;
  isStructured: boolean;
}

function findRootMarkerMatches(normalizedPath: string): RootMarkerMatch[] {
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

interface ExpectedSha256 {
  provided: boolean;
  valid: string | null;
}

function parseExpectedSha256(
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

function matchesExpectedSha256(
  filePath: string,
  expected: ExpectedSha256,
  batch?: RebasePathBatchContext,
): boolean {
  if (!expected.provided) return true;
  if (!expected.valid) return false;
  return sha256OfFile(filePath, batch) === expected.valid;
}

function sha256OfFile(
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

function findFileBySha256InSubdirs(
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
        subdirIndex = new Map<string, string>();
        const folder = path.join(dataDir, ...subdir.split("/"));
        if (
          isPathInsideDirectory(dataDir, folder, activeBatch.resolvedDataDir)
        ) {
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
        }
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
  const resolvedDataDir = batch?.resolvedDataDir;
  const expectedSha = parseExpectedSha256(options.sha256);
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
    if (canSearch() && matchesCandidate(rebased)) return rebased;
  }

  if (matchedStructuredRoot) return storedPath;

  const fallbackSubdirs = options.fallbackSubdirs ?? [];
  if (
    fallbackSubdirs.length > 0 &&
    isAbsoluteAnyOs(storedPath) &&
    canSearch()
  ) {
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

  if (!isAbsoluteAnyOs(storedPath)) return storedPath;
  const foreignOs = isForeignOsAbsolutePath(storedPath, platform);
  if (!foreignOs) {
    const exists = originalExists(storedPath, expectedSha, batch);
    if (exists || (exists === null && !expectedSha.valid)) return storedPath;
  }

  // Preserve missing-file behavior when an already-structured profile path is absent.
  const matches = findRootMarkerMatches(normalized);
  if (matches.some((match) => match.isStructured)) return storedPath;

  if (expectedSha.provided && !expectedSha.valid) return storedPath;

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

type AssetSha256Lookup = (
  jobId: number | null,
  pdfPath: string,
  approvedAt: number | null,
) => string | null;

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
      typeof parsed.approved_at === "number" && Number.isFinite(parsed.approved_at)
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
      try {
        const previous = JSON.parse(parsed.previous_json) as Record<
          string,
          unknown
        >;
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
            parsed.previous_json = JSON.stringify(previous);
            changed = true;
          }
        }
      } catch {
        // Leave malformed legacy nested JSON untouched.
      }
    }
    return changed ? JSON.stringify(parsed) : rawJson;
  } catch {
    return rawJson;
  }
}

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

const REBASED_DATA_DIR_META_KEY = "rebased_data_dir";

function readRebasedDataDir(store: JobStore): string | null {
  try {
    const row = store
      .sql(
        "SELECT value FROM job_store_maintenance_meta WHERE key = ?",
      )
      .get(REBASED_DATA_DIR_META_KEY) as { value: string } | undefined;
    return row?.value ?? null;
  } catch {
    return null;
  }
}

function writeRebasedDataDir(store: JobStore, dataDir: string): void {
  try {
    store.transaction(() => {
      store
        .sql(
          "INSERT OR REPLACE INTO job_store_maintenance_meta (key, value) VALUES (?, ?)",
        )
        .run(REBASED_DATA_DIR_META_KEY, dataDir);
    });
  } catch {
    // Non-fatal if metadata table is unavailable in an isolated unit fixture.
  }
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

  const assetShaByKey = new Map<string, string>();
  const assetShasByJobApproved = new Map<string, Set<string>>();
  for (const row of assetRows) {
    assetShaByKey.set(`${row.job_id}\0${row.approved_at}\0${row.path}`, row.sha256);
    const jaKey = `${row.job_id}\0${row.approved_at}`;
    let set = assetShasByJobApproved.get(jaKey);
    if (!set) {
      set = new Set();
      assetShasByJobApproved.set(jaKey, set);
    }
    set.add(row.sha256);
  }
  const lookupAssetSha256: AssetSha256Lookup = (jobId, pdfPath, approvedAt) => {
    if (jobId === null || approvedAt === null) return null;
    const exact = assetShaByKey.get(`${jobId}\0${approvedAt}\0${pdfPath}`);
    if (exact) return exact;
    const candidates = assetShasByJobApproved.get(`${jobId}\0${approvedAt}`);
    return candidates && candidates.size === 1
      ? ([...candidates][0] ?? null)
      : null;
  };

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

/**
 * Re-homes relocated paths inside `application_details.resume_artifact_json`
 * and `application_resume_archive.resume_artifact_json`, preserving valid JSON.
 */
export function rebaseApplicationResumeArtifacts(
  store: JobStore,
  batch?: RebasePathBatchContext,
): void {
  const dataDir = profileDataDirectory(store);
  if (!dataDir || (!batch && rebasedArtifactStores.has(store))) return;
  rebasedArtifactStores.add(store);
  const activeBatch =
    batch && batch.dataDir === dataDir
      ? batch
      : createRebasePathBatchContext(dataDir);
  const { sql } = store;

  const detailRows = sql(
    `SELECT application_id,
            json_extract(resume_artifact_json, '$.filePath') AS file_path,
            json_extract(resume_artifact_json, '$.sha256') AS sha256,
            json_extract(resume_artifact_json, '$.docx.filePath') AS docx_file_path,
            json_extract(resume_artifact_json, '$.docx.sha256') AS docx_sha256
     FROM application_details
     WHERE json_valid(resume_artifact_json)
       AND (
         json_extract(resume_artifact_json, '$.filePath') IS NOT NULL
         OR json_extract(resume_artifact_json, '$.docx.filePath') IS NOT NULL
       )`,
  ).all() as {
    application_id: number;
    file_path: string | null;
    sha256: string | null;
    docx_file_path: string | null;
    docx_sha256: string | null;
  }[];
  const detailUpdates = detailRows
    .map((row) => {
      const rebasedFilePath =
        typeof row.file_path === "string"
          ? rebaseResumePdfPath(row.file_path, dataDir, {
              sha256: typeof row.sha256 === "string" ? row.sha256 : null,
              batch: activeBatch,
            })
          : null;
      const rebasedDocxPath =
        typeof row.docx_file_path === "string"
          ? rebaseResumePdfPath(row.docx_file_path, dataDir, {
              sha256:
                typeof row.docx_sha256 === "string" ? row.docx_sha256 : null,
              batch: activeBatch,
            })
          : null;
      return {
        applicationId: row.application_id,
        filePathChanged:
          rebasedFilePath !== null && rebasedFilePath !== row.file_path,
        rebasedFilePath,
        docxPathChanged:
          rebasedDocxPath !== null && rebasedDocxPath !== row.docx_file_path,
        rebasedDocxPath,
      };
    })
    .filter((entry) => entry.filePathChanged || entry.docxPathChanged);

  const archiveRows = sql(
    `SELECT application_id,
            attempt,
            json_extract(resume_artifact_json, '$.filePath') AS file_path,
            json_extract(resume_artifact_json, '$.sha256') AS sha256,
            json_extract(resume_artifact_json, '$.docx.filePath') AS docx_file_path,
            json_extract(resume_artifact_json, '$.docx.sha256') AS docx_sha256
     FROM application_resume_archive
     WHERE json_valid(resume_artifact_json)
       AND (
         json_extract(resume_artifact_json, '$.filePath') IS NOT NULL
         OR json_extract(resume_artifact_json, '$.docx.filePath') IS NOT NULL
       )`,
  ).all() as {
    application_id: number;
    attempt: number;
    file_path: string | null;
    sha256: string | null;
    docx_file_path: string | null;
    docx_sha256: string | null;
  }[];
  const archiveUpdates = archiveRows
    .map((row) => {
      const rebasedFilePath =
        typeof row.file_path === "string"
          ? rebaseResumePdfPath(row.file_path, dataDir, {
              sha256: typeof row.sha256 === "string" ? row.sha256 : null,
              batch: activeBatch,
            })
          : null;
      const rebasedDocxPath =
        typeof row.docx_file_path === "string"
          ? rebaseResumePdfPath(row.docx_file_path, dataDir, {
              sha256:
                typeof row.docx_sha256 === "string" ? row.docx_sha256 : null,
              batch: activeBatch,
            })
          : null;
      return {
        applicationId: row.application_id,
        attempt: row.attempt,
        filePathChanged:
          rebasedFilePath !== null && rebasedFilePath !== row.file_path,
        rebasedFilePath,
        docxPathChanged:
          rebasedDocxPath !== null && rebasedDocxPath !== row.docx_file_path,
        rebasedDocxPath,
      };
    })
    .filter((entry) => entry.filePathChanged || entry.docxPathChanged);

  if (detailUpdates.length === 0 && archiveUpdates.length === 0) return;

  store.transaction(() => {
    for (const update of detailUpdates) {
      if (update.filePathChanged && update.docxPathChanged) {
        sql(
          `UPDATE application_details
           SET resume_artifact_json = json_set(resume_artifact_json, '$.filePath', ?, '$.docx.filePath', ?)
           WHERE application_id = ?`,
        ).run(
          update.rebasedFilePath,
          update.rebasedDocxPath,
          update.applicationId,
        );
      } else if (update.filePathChanged) {
        sql(
          `UPDATE application_details
           SET resume_artifact_json = json_set(resume_artifact_json, '$.filePath', ?)
           WHERE application_id = ?`,
        ).run(update.rebasedFilePath, update.applicationId);
      } else if (update.docxPathChanged) {
        sql(
          `UPDATE application_details
           SET resume_artifact_json = json_set(resume_artifact_json, '$.docx.filePath', ?)
           WHERE application_id = ?`,
        ).run(update.rebasedDocxPath, update.applicationId);
      }
    }
    for (const update of archiveUpdates) {
      if (update.filePathChanged && update.docxPathChanged) {
        sql(
          `UPDATE application_resume_archive
           SET resume_artifact_json = json_set(resume_artifact_json, '$.filePath', ?, '$.docx.filePath', ?)
           WHERE application_id = ? AND attempt = ?`,
        ).run(
          update.rebasedFilePath,
          update.rebasedDocxPath,
          update.applicationId,
          update.attempt,
        );
      } else if (update.filePathChanged) {
        sql(
          `UPDATE application_resume_archive
           SET resume_artifact_json = json_set(resume_artifact_json, '$.filePath', ?)
           WHERE application_id = ? AND attempt = ?`,
        ).run(update.rebasedFilePath, update.applicationId, update.attempt);
      } else if (update.docxPathChanged) {
        sql(
          `UPDATE application_resume_archive
           SET resume_artifact_json = json_set(resume_artifact_json, '$.docx.filePath', ?)
           WHERE application_id = ? AND attempt = ?`,
        ).run(update.rebasedDocxPath, update.applicationId, update.attempt);
      }
    }
  });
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

/**
 * Re-homes every stored document path across all Job Finder SQLite tables into
 * the active profile folder. Idempotent and guarded per `JobStore` instance
 * and persisted `userDataDir` stamp so unchanged launches skip full-table JSON
 * scans while relocated profiles rebase automatically.
 */
export function rebaseStoredDocumentPaths(store: JobStore): void {
  const dataDir = profileDataDirectory(store);
  if (!dataDir) return;
  if (readRebasedDataDir(store) === dataDir) {
    rebasedResumeStores.add(store);
    rebasedArtifactStores.add(store);
    rebasedProfileStores.add(store);
    rebasedProfileHistoryStores.add(store);
    return;
  }
  // A standalone reader may already have attempted one table. Only this
  // shared batch can certify that every table finished without I/O errors.
  const batch = createRebasePathBatchContext(dataDir);
  // Each helper opens a write transaction only when it actually has rows to
  // update, avoiding unnecessary write locks/fsyncs on steady-state opens.
  rebaseResumeTablePaths(store, batch);
  rebaseApplicationResumeArtifacts(store, batch);
  rebaseProfileResumeSource(store, batch);
  rebaseProfileHistoryPaths(store, batch);
  if (batch.incomplete) {
    rebasedResumeStores.delete(store);
    rebasedArtifactStores.delete(store);
    rebasedProfileStores.delete(store);
    rebasedProfileHistoryStores.delete(store);
    return;
  }
  writeRebasedDataDir(store, dataDir);
}
