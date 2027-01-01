import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SIDECAR_BINARY_NAME =
  process.platform === "win32"
    ? "resume_parser_sidecar.exe"
    : "resume_parser_sidecar";

const SIDECAR_PLATFORM_DIR = `${process.platform}-${process.arch}`;

export type SidecarCommandCandidate = {
  command: string;
  args: string[];
  label: string;
  env?: NodeJS.ProcessEnv;
};

type SidecarBundleManifest = {
  signature?: string;
  bundledRequirements?: string[];
  targets?: Record<
    string,
    {
      ready?: boolean;
      platform?: string;
      arch?: string;
      binaryPath?: string;
      pythonRoot?: string;
      pythonCommand?: string;
    }
  >;
};

function uniquePaths(values: readonly string[]): string[] {
  const seen = new Set<string>();

  return values.filter((value) => {
    const trimmed = value.trim();
    if (!trimmed) {
      return false;
    }

    const normalized =
      process.platform === "win32" ? trimmed.toLowerCase() : trimmed;

    if (seen.has(normalized)) {
      return false;
    }

    seen.add(normalized);
    return true;
  });
}

function getGeneratedSidecarRootCandidates(): string[] {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const resourcesPath =
    typeof process.resourcesPath === "string" ? process.resourcesPath : null;

  return uniquePaths(
    [
      path.join(currentDir, "..", "..", "dist", "resume-parser-sidecar"),
      path.join(process.cwd(), "dist", "resume-parser-sidecar"),
      path.join(process.cwd(), "../dist", "resume-parser-sidecar"),
      resourcesPath ? path.join(resourcesPath, "resume-parser-sidecar") : "",
    ].filter(Boolean),
  );
}

function readBundledSidecarManifest(): {
  manifestPath: string;
  manifest: SidecarBundleManifest;
} | null {
  for (const root of getGeneratedSidecarRootCandidates()) {
    const manifestPath = path.join(root, "manifest.json");

    if (!existsSync(manifestPath)) {
      continue;
    }

    try {
      return {
        manifestPath,
        manifest: JSON.parse(
          readFileSync(manifestPath, "utf8"),
        ) as SidecarBundleManifest,
      };
    } catch {
      continue;
    }
  }

  return null;
}

export function logBundledSidecarAvailability() {
  const manifestEntry = readBundledSidecarManifest();

  if (!manifestEntry) {
    console.warn(
      "[ResumeImport] No bundled resume parser sidecar manifest was found. The app may rely on Python fallback paths.",
    );
    return;
  }

  const targetKey = `${process.platform}-${process.arch}`;
  const currentTarget = manifestEntry.manifest.targets?.[targetKey];
  const availableTargets = Object.keys(manifestEntry.manifest.targets ?? {});

  if (currentTarget?.ready) {
    console.log(
      `[ResumeImport] Bundled resume parser sidecar ready for ${targetKey}. Available targets: ${availableTargets.join(", ") || "none"}`,
    );
    return;
  }

  console.warn(
    `[ResumeImport] Bundled resume parser sidecar is missing for ${targetKey}. Available targets: ${availableTargets.join(", ") || "none"}`,
  );
}

export const sidecarAvailability = { logged: false };

/** @internal — exported only for test reset */
export function _resetSidecarAvailabilityLogged(): void {
  sidecarAvailability.logged = false;
}

export function getBundledSidecarBinaryPath(): string | null {
  const override = process.env.NESTOR_RESUME_PARSER_SIDECAR_BINARY_PATH?.trim();
  const candidates = uniquePaths([
    override ?? "",
    ...getGeneratedSidecarRootCandidates().map((root) =>
      path.join(root, "bin", SIDECAR_PLATFORM_DIR, SIDECAR_BINARY_NAME),
    ),
  ]);

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

function getPythonPathEntriesForScript(scriptPath: string): string[] {
  const override = process.env.NESTOR_RESUME_PARSER_PYTHONPATH?.trim();
  const scriptDir = path.dirname(scriptPath);

  return uniquePaths(
    [
      override ?? "",
      path.join(scriptDir, "site-packages"),
      path.join(scriptDir, ".python-packages"),
    ].filter((candidate) => Boolean(candidate) && existsSync(candidate)),
  );
}

function buildCandidateEnv(
  extraPythonPaths: readonly string[] = [],
): NodeJS.ProcessEnv | undefined {
  if (extraPythonPaths.length === 0) {
    return undefined;
  }

  const combinedPythonPath = uniquePaths(
    [...extraPythonPaths, process.env.PYTHONPATH ?? ""].filter(Boolean),
  ).join(path.delimiter);

  return {
    ...process.env,
    PYTHONPATH: combinedPythonPath,
  };
}

function buildPythonCommandCandidate(
  command: string,
  scriptPath: string,
): SidecarCommandCandidate {
  const trimmed = command.trim();
  const env = buildCandidateEnv(getPythonPathEntriesForScript(scriptPath));

  if (trimmed.toLowerCase() === "py") {
    const candidate: SidecarCommandCandidate = {
      command: trimmed,
      args: ["-3", scriptPath],
      label: `${trimmed} -3`,
      ...(env ? { env } : {}),
    };

    return candidate;
  }

  const candidate: SidecarCommandCandidate = {
    command: trimmed,
    args: [scriptPath],
    label: trimmed,
    ...(env ? { env } : {}),
  };

  return candidate;
}

export function getResumeParserSidecarScriptPath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const builtCandidate = path.join(
    currentDir,
    "scripts",
    "resume_parser_sidecar.py",
  );
  const generatedCandidates = getGeneratedSidecarRootCandidates().map((root) =>
    path.join(root, "python", "resume_parser_sidecar.py"),
  );
  const repoCandidateA = path.join(
    process.cwd(),
    "src/main/adapters/scripts/resume_parser_sidecar.py",
  );
  const repoCandidateB = path.join(
    process.cwd(),
    "../src/main/adapters/scripts/resume_parser_sidecar.py",
  );
  const overrideCandidate =
    process.env.NESTOR_RESUME_PARSER_SIDECAR_PATH?.trim();

  const candidates = [
    overrideCandidate,
    ...generatedCandidates,
    builtCandidate,
    repoCandidateA,
    repoCandidateB,
  ].filter((value): value is string => Boolean(value));

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Python resume parser sidecar script not found. Tried: ${candidates.join(", ")}`,
  );
}

export function resolveBundledScriptPathFromManifest(): string | null {
  const manifestEntry = readBundledSidecarManifest();
  const currentTarget = manifestEntry?.manifest.targets?.[SIDECAR_PLATFORM_DIR];
  const pythonRoot =
    typeof currentTarget?.pythonRoot === "string"
      ? currentTarget.pythonRoot
      : null;

  if (!manifestEntry || !pythonRoot) {
    return null;
  }

  const manifestRoot = path.dirname(manifestEntry.manifestPath);
  const resolvedPythonRoot = path.isAbsolute(pythonRoot)
    ? pythonRoot
    : path.resolve(manifestRoot, pythonRoot);
  const relativePythonRoot = path.relative(manifestRoot, resolvedPythonRoot);
  if (
    !path.isAbsolute(pythonRoot) &&
    (relativePythonRoot === ".." ||
      relativePythonRoot.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relativePythonRoot))
  ) {
    return null;
  }
  const candidate = path.join(resolvedPythonRoot, "resume_parser_sidecar.py");
  return existsSync(candidate) ? candidate : null;
}

export function getSidecarCommandCandidates(
  scriptPath: string,
): SidecarCommandCandidate[] {
  const override = process.env.NESTOR_RESUME_PARSER_PYTHON?.trim();
  const bundledBinaryPath = getBundledSidecarBinaryPath();
  const candidates: SidecarCommandCandidate[] = [];

  if (bundledBinaryPath) {
    candidates.push({
      command: bundledBinaryPath,
      args: [],
      label: path.basename(bundledBinaryPath),
    });
  }

  if (override) {
    candidates.push(buildPythonCommandCandidate(override, scriptPath));
    return candidates;
  }

  const commands =
    process.platform === "win32"
      ? ["py", "python", "python3"]
      : ["python3", "python", "py"];

  candidates.push(
    ...commands.map((command) =>
      buildPythonCommandCandidate(command, scriptPath),
    ),
  );
  return candidates;
}
