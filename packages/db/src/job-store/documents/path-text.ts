import path from "node:path";

export function isPathInsideDirectory(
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

export function hasUnsafeTraversal(normalizedPath: string): boolean {
  if (normalizedPath.includes("\0")) return true;
  return normalizedPath.split("/").some((segment) => segment === "..");
}

export function extractSafeSegments(subpath: string): string[] | null {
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

export function extractSafeFileName(
  value: string | null | undefined,
): string | null {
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

export function isAbsoluteAnyOs(storedPath: string): boolean {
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
