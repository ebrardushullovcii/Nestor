#!/usr/bin/env node

import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  readSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const defaultDesktopDir = path.resolve(currentDir, "..");
const defaultRepoRoot = path.resolve(defaultDesktopDir, "..", "..");

const USAGE = `Usage: node apps/desktop/scripts/install-desktop.mjs [options]

Options:
  --dry-run             Print the build and install plan without making changes
  --skip-build          Install an existing artifact from apps/desktop/release
  --silent              Windows only: run the NSIS installer silently (/S)
  --no-sign             Force CSC_IDENTITY_AUTO_DISCOVERY=false (default unless CSC_LINK is set)
  --sign                Allow code-signing certificate discovery
  --install-dir <path>  Override target install directory
  --without-dogfood     Override the required pnpm dogfood verdict check (prints warning)
  -h, --help            Show this help text
`;

export function parseInstallArgs(argv = []) {
  const options = {
    dryRun: false,
    skipBuild: false,
    silent: false,
    noSign: false,
    sign: false,
    installDir: null,
    withoutDogfood: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--skip-build") {
      options.skipBuild = true;
    } else if (arg === "--silent") {
      options.silent = true;
    } else if (arg === "--no-sign") {
      options.noSign = true;
    } else if (arg === "--sign") {
      options.sign = true;
    } else if (arg === "--without-dogfood") {
      options.withoutDogfood = true;
    } else if (arg === "-h" || arg === "--help") {
      options.help = true;
    } else if (arg === "--install-dir") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--install-dir requires a directory path.");
      }
      options.installDir = next;
      i += 1;
    } else if (arg.startsWith("--install-dir=")) {
      const value = arg.slice("--install-dir=".length).trim();
      if (!value) {
        throw new Error("--install-dir requires a directory path.");
      }
      options.installDir = value;
    } else {
      throw new Error(`Unknown option: ${arg}\n\n${USAGE}`);
    }
  }

  if (options.noSign && options.sign) {
    throw new Error("Cannot combine --sign and --no-sign.");
  }

  return options;
}

export function resolveSigningEnv(options = {}, env = process.env) {
  if (options.noSign) {
    return {
      env: { ...env, CSC_IDENTITY_AUTO_DISCOVERY: "false" },
      signingDisabled: true,
      reason: "--no-sign",
    };
  }
  if (options.sign) {
    return {
      env: { ...env },
      signingDisabled: false,
      reason: "--sign",
    };
  }
  if (String(env.CSC_LINK ?? "").trim()) {
    return {
      env: { ...env },
      signingDisabled: false,
      reason: "CSC_LINK is set",
    };
  }
  return {
    env: { ...env, CSC_IDENTITY_AUTO_DISCOVERY: "false" },
    signingDisabled: true,
    reason: "no CSC_LINK set (defaulting to unsigned local build)",
  };
}

export function resolvePackageCommand(
  packageScript,
  {
    env = process.env,
    platform = process.platform,
    nodeExecutable = process.execPath,
    repoRoot = defaultRepoRoot,
    fileExists = existsSync,
  } = {},
) {
  const pnpmArgs = ["--filter", "@nestor/desktop", packageScript];
  const rawExecPath = String(env.npm_execpath ?? "")
    .trim()
    .replace(/^"(.*)"$/, "$1");
  if (rawExecPath) {
    const candidate = path.isAbsolute(rawExecPath)
      ? rawExecPath
      : path.resolve(repoRoot, rawExecPath);
    const normalized = candidate.replaceAll("\\", "/").toLowerCase();
    const looksLikePnpm =
      /(?:^|\/)pnpm(?:[./]|$)/.test(normalized) ||
      normalized.includes("/pnpm/");
    const isJsEntryPoint = /\.(?:c|m)?js$/i.test(candidate);
    if (looksLikePnpm && isJsEntryPoint && fileExists(candidate)) {
      return {
        command: nodeExecutable,
        args: [candidate, ...pnpmArgs],
      };
    }
  }
  return {
    command: platform === "win32" ? "pnpm.cmd" : "pnpm",
    args: pnpmArgs,
  };
}

function normalizeArtifactEntries(entries) {
  return entries
    .map((entry) =>
      typeof entry === "string"
        ? { name: entry, mtimeMs: 0, isFile: true }
        : {
            name: String(entry.name ?? ""),
            mtimeMs: Number.isFinite(entry.mtimeMs) ? entry.mtimeMs : 0,
            isFile: entry.isFile !== false,
          },
    )
    .filter((entry) => entry.isFile && entry.name.length > 0);
}

export function selectInstallerArtifact(
  entries,
  { platform = process.platform, arch, version = null } = {},
) {
  if (platform !== "darwin" && platform !== "win32") return null;

  const isWin = platform === "win32";
  const ext = isWin ? ".exe" : ".dmg";
  const targetArch = (arch || (isWin ? "x64" : "arm64")).toLowerCase();
  const exactName = version
    ? `nestor-${version}-${targetArch}${ext}`.toLowerCase()
    : null;
  const archSuffix = `-${targetArch}${ext}`;

  const candidates = normalizeArtifactEntries(entries)
    .filter((entry) => {
      const lower = entry.name.toLowerCase();
      if (!lower.startsWith("nestor") || !lower.endsWith(ext)) return false;
      return !isWin || (!lower.includes("portable") && !lower.includes("uninstall"));
    })
    .map((entry) => {
      const lower = entry.name.toLowerCase();
      const tier =
        exactName && lower === exactName
          ? 0
          : lower.endsWith(archSuffix)
            ? 1
            : 2;
      return { ...entry, tier };
    })
    .sort(
      (left, right) =>
        left.tier - right.tier ||
        right.mtimeMs - left.mtimeMs ||
        right.name.localeCompare(left.name),
    );

  return candidates[0]?.name ?? null;
}

export function findRunningMacAppPids(psOutput, appBundlePath) {
  const normalizedBase = path.posix
    .resolve(appBundlePath)
    .replace(/\/+$/, "");
  const contentsPrefix = `${normalizedBase}/Contents/`;
  const pids = [];
  for (const rawLine of String(psOutput ?? "").split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(.+)$/.exec(rawLine);
    if (!match) continue;
    const pid = Number(match[1]);
    const command = match[2].trim();
    if (Number.isFinite(pid) && command.startsWith(contentsPrefix)) {
      pids.push(pid);
    }
  }
  return pids;
}

export function findRunningWindowsPids(
  tasklistOutput,
  executableName = "Nestor.exe",
) {
  const expected = executableName.toLowerCase();
  const pids = [];
  for (const rawLine of String(tasklistOutput ?? "").split(/\r?\n/)) {
    const match = /^"([^"]+)","(\d+)"/.exec(rawLine.trim());
    if (!match) continue;
    if (match[1].toLowerCase() !== expected) continue;
    const pid = Number(match[2]);
    if (Number.isFinite(pid)) {
      pids.push(pid);
    }
  }
  return pids;
}

function decodeXmlEntities(text) {
  return text
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'");
}

export function parseHdiutilMountPoint(output) {
  const raw = String(output ?? "");
  const plistMatch = /<key>mount-point<\/key>\s*<string>([^<]+)<\/string>/i.exec(
    raw,
  );
  if (plistMatch) {
    return decodeXmlEntities(plistMatch[1].trim());
  }
  for (const line of raw.split(/\r?\n/)) {
    const columns = line.split("\t").map((column) => column.trim());
    const volume = columns.find((column) => column.startsWith("/Volumes/"));
    if (volume) return volume;
  }
  return null;
}

export function parseWindowsUninstallInstallLocation(regOutput) {
  const blocks = String(regOutput ?? "").split(/\r?\n[ \t]*\r?\n/);
  for (const block of blocks) {
    if (!/DisplayName\s+REG_\w+\s+Nestor\b/i.test(block)) continue;
    const locationMatch = /InstallLocation\s+REG_\w+\s+(.+)$/im.exec(block);
    if (locationMatch) {
      const value = locationMatch[1].trim().replace(/[\\/]+$/, "");
      if (value) return value;
    }
    const uninstallMatch = /UninstallString\s+REG_\w+\s+(.+)$/im.exec(block);
    if (uninstallMatch) {
      const raw = uninstallMatch[1].trim();
      const quoted = /^"([^"]+)"/.exec(raw);
      const exePath = quoted ? quoted[1] : raw.split(/\s+/)[0];
      if (exePath) {
        return path.win32.dirname(exePath);
      }
    }
  }
  return null;
}

export function readDesktopVersion(desktopDir = defaultDesktopDir) {
  const pkgPath = path.join(desktopDir, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  return typeof pkg.version === "string" && pkg.version.trim()
    ? pkg.version.trim()
    : "0.1.0";
}

export function readGitHeadSha(repoRoot = defaultRepoRoot) {
  try {
    return execFileSync("git", ["-C", repoRoot, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export function readGitWorktreeDirty(repoRoot = defaultRepoRoot) {
  try {
    const status = execFileSync("git", ["-C", repoRoot, "status", "--porcelain"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return status.length > 0;
  } catch {
    return null;
  }
}

function defaultDogfoodSearchDirs({
  env = process.env,
  homeDir = os.homedir(),
  platform = process.platform,
} = {}) {
  const dirs = [];
  const workEnv = String(env.NESTOR_VERIFY_WORK ?? "").trim();
  if (workEnv) {
    dirs.push(path.join(workEnv, "dogfood"));
  } else {
    dirs.push(path.join(homeDir, "Projects", "nestor-agent-work", "dogfood"));
    if (platform === "win32") {
      dirs.push("D:\\Projects-Personal\\nestor-agent-work\\dogfood");
    }
  }
  return [...new Set(dirs)];
}

function collectVerdictCandidates({
  env = process.env,
  homeDir = os.homedir(),
  platform = process.platform,
  searchDirs = null,
} = {}) {
  const explicit = String(env.NESTOR_DOGFOOD_VERDICT ?? "").trim();
  if (explicit) {
    return {
      explicitPath: explicit,
      searchedLocations: [explicit],
      files: existsSync(explicit) ? [explicit] : [],
    };
  }

  const dirs =
    searchDirs ?? defaultDogfoodSearchDirs({ env, homeDir, platform });
  const files = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    const direct = path.join(dir, "verdict.json");
    if (existsSync(direct)) files.push(direct);
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const nested = path.join(dir, entry.name, "verdict.json");
        if (existsSync(nested)) files.push(nested);
      }
    } catch {
      /* Ignore unreadable directory. */
    }
  }
  return {
    explicitPath: null,
    searchedLocations: dirs,
    files,
  };
}

function hasDisqualifyingSummary(verdict) {
  const s = verdict?.summary;
  if (!s || typeof s !== "object") return false;
  return (
    Number(s.FAIL ?? 0) > 0 ||
    Number(s.HARNESS_ERROR ?? 0) > 0 ||
    Number(s.INCONCLUSIVE ?? 0) > 0
  );
}

export function findDogfoodVerdict({
  headSha,
  platform = process.platform,
  requiredMode = "full",
  env = process.env,
  homeDir = os.homedir(),
  searchDirs = null,
} = {}) {
  const { searchedLocations, files } = collectVerdictCandidates({
    env,
    homeDir,
    platform,
    searchDirs,
  });

  const matching = [];
  for (const filePath of files) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      if (!parsed || typeof parsed !== "object") continue;
      if (parsed.sha !== headSha || parsed.platform !== platform) continue;
      const finishedMs = Date.parse(String(parsed.finishedAt ?? "")) || 0;
      let mtimeMs = 0;
      try {
        mtimeMs = statSync(filePath).mtimeMs;
      } catch {
        /* Ignore stat failure. */
      }
      matching.push({
        filePath,
        verdict: parsed,
        sortKey: finishedMs || mtimeMs,
      });
    } catch {
      /* Ignore malformed JSON. */
    }
  }

  matching.sort((a, b) => b.sortKey - a.sortKey);

  if (matching.length === 0) {
    return {
      ok: false,
      verdictPath: null,
      verdict: null,
      reason: `No passing "${requiredMode ?? "any"}" verdict.json found for commit ${headSha} on ${platform}.`,
      searchedLocations,
    };
  }

  // NEVER accept an older PASS if the latest verdict for this commit + platform FAILED
  // in ANY scope (including targeted `--area` or `--quick` runs)!
  const latestAny = matching[0];
  if (
    latestAny.verdict.passed !== true ||
    hasDisqualifyingSummary(latestAny.verdict)
  ) {
    const failScope =
      latestAny.verdict.scope ?? latestAny.verdict.mode ?? "unknown";
    const failAreas =
      Array.isArray(latestAny.verdict.areas) && latestAny.verdict.areas.length > 0
        ? ` areas=[${latestAny.verdict.areas.join(",")}]`
        : "";
    return {
      ok: false,
      verdictPath: latestAny.filePath,
      verdict: latestAny.verdict,
      reason: `Latest matching verdict FAILED (mode="${latestAny.verdict.mode ?? "unknown"}", scope="${failScope}"${failAreas}, ${latestAny.filePath}); an older PASS cannot override a newer FAIL.`,
      searchedLocations,
    };
  }

  const modeMatching = requiredMode
    ? matching.filter((entry) => entry.verdict.mode === requiredMode)
    : matching;

  if (modeMatching.length === 0) {
    const latestMode = latestAny.verdict.mode ?? "unknown";
    const latestScope = latestAny.verdict.scope ?? latestMode;
    const scopeHint =
      latestMode === "targeted" || latestScope === "targeted"
        ? `Targeted --area runs (${(latestAny.verdict.areas ?? []).join(", ") || "subset"}) are never install-eligible; run full dogfood before installing.`
        : latestMode === "quick" || latestScope === "quick"
          ? "--quick smoke runs are never install-eligible; run full dogfood before installing."
          : `latest verdict was mode="${latestMode}".`;
    return {
      ok: false,
      verdictPath: latestAny.filePath,
      verdict: latestAny.verdict,
      reason: `No "${requiredMode}" verdict.json found for commit ${headSha} on ${platform} (${scopeHint})`,
      searchedLocations,
    };
  }

  const latestRequired = modeMatching[0];
  if (
    latestRequired.verdict.passed !== true ||
    hasDisqualifyingSummary(latestRequired.verdict)
  ) {
    return {
      ok: false,
      verdictPath: latestRequired.filePath,
      verdict: latestRequired.verdict,
      reason: `Latest "${requiredMode}" verdict FAILED (${latestRequired.filePath}).`,
      searchedLocations,
    };
  }

  if (latestRequired.verdict.dirty !== false) {
    return {
      ok: false,
      verdictPath: latestRequired.filePath,
      verdict: latestRequired.verdict,
      reason: `Latest "${requiredMode}" verdict was recorded on a dirty worktree (dirty=${String(latestRequired.verdict.dirty)}, ${latestRequired.filePath}). Commit changes and re-run dogfood.`,
      searchedLocations,
    };
  }

  if (
    latestRequired.verdict.scope === "targeted" ||
    latestRequired.verdict.scope === "quick"
  ) {
    return {
      ok: false,
      verdictPath: latestRequired.filePath,
      verdict: latestRequired.verdict,
      reason: `Latest verdict has non-installable scope="${latestRequired.verdict.scope}" (${latestRequired.filePath}). Targeted and quick runs are never install-eligible.`,
      searchedLocations,
    };
  }

  if (latestRequired.verdict.allAreasCovered === false) {
    return {
      ok: false,
      verdictPath: latestRequired.filePath,
      verdict: latestRequired.verdict,
      reason: `Latest "${requiredMode}" verdict did not cover all canonical areas (allAreasCovered=false, ${latestRequired.filePath}). Run full dogfood across all areas.`,
      searchedLocations,
    };
  }

  if (latestRequired.verdict.videoIncluded === false) {
    return {
      ok: false,
      verdictPath: latestRequired.filePath,
      verdict: latestRequired.verdict,
      reason: `Latest "${requiredMode}" verdict excluded 30fps smoothness video (videoIncluded=false / --no-video, ${latestRequired.filePath}). Re-run \`pnpm dogfood --full\` with video enabled.`,
      searchedLocations,
    };
  }

  if (latestRequired.verdict.installEligible === false) {
    return {
      ok: false,
      verdictPath: latestRequired.filePath,
      verdict: latestRequired.verdict,
      reason: `Latest "${requiredMode}" verdict is marked installEligible=false (${latestRequired.filePath}). Re-run a clean full dogfood with video enabled.`,
      searchedLocations,
    };
  }

  return {
    ok: true,
    verdictPath: latestRequired.filePath,
    verdict: latestRequired.verdict,
    searchedLocations,
  };
}

export function verifyDogfoodGate({
  options = {},
  headSha,
  isDirty = false,
  platform = process.platform,
  requiredMode = "full",
  env = process.env,
  homeDir = os.homedir(),
  searchDirs = null,
  stderr = process.stderr,
} = {}) {
  if (options.withoutDogfood) {
    stderr.write(
      [
        "========================================================================",
        "WARNING: Installing Nestor WITHOUT a passing pnpm dogfood verdict",
        "(--without-dogfood override active). Do NOT call this build ready.",
        "========================================================================",
        "",
      ].join("\n"),
    );
    return { bypassed: true, verdictPath: null };
  }

  if (!headSha) {
    throw new Error(
      [
        "Cannot verify pnpm dogfood receipt: unable to determine git HEAD SHA.",
        "Run `pnpm dogfood --full --data <real-profile-copy>` first, or pass --without-dogfood to override.",
      ].join("\n"),
    );
  }

  if (isDirty) {
    throw new Error(
      [
        "Install blocked: git working tree has uncommitted changes (git status --porcelain is non-empty).",
        "An uncommitted edit cannot reuse an older commit's PASS receipt.",
        "Commit your changes and run `pnpm dogfood --full --data <real-profile-copy>` on the clean commit,",
        "or pass --without-dogfood to override locally with a warning.",
      ].join("\n"),
    );
  }

  const result = findDogfoodVerdict({
    headSha,
    platform,
    requiredMode,
    env,
    homeDir,
    searchDirs,
  });
  if (!result.ok) {
    throw new Error(
      [
        `Install blocked: ${result.reason}`,
        `Searched: ${result.searchedLocations.join(", ")}`,
        `Required: latest clean verdict.json with sha="${headSha}", platform="${platform}", mode="${requiredMode}", scope="full", allAreasCovered=true, videoIncluded=true, installEligible=true, passed=true.`,
        "Run:",
        "  pnpm dogfood --full --data <real-profile-copy>",
        "  (video is ON by default for --full; or set NESTOR_DOGFOOD_VERDICT=<path> to a matching full PASS receipt)",
        "To bypass locally with a loud warning, re-run with --without-dogfood.",
      ].join("\n"),
    );
  }

  return { bypassed: false, verdictPath: result.verdictPath, verdict: result.verdict };
}

export function buildInstallPlan({
  platform = process.platform,
  arch,
  version = "0.1.0",
  repoRoot = defaultRepoRoot,
  desktopDir = defaultDesktopDir,
  releaseDir,
  env = process.env,
  homeDir = os.homedir(),
  options = {},
  existingArtifact = null,
  nodeExecutable = process.execPath,
  fileExists = existsSync,
} = {}) {
  if (platform !== "darwin" && platform !== "win32") {
    throw new Error(
      `Unsupported platform "${platform}". install-desktop supports macOS (darwin) and Windows (win32).`,
    );
  }

  const isWin = platform === "win32";
  const pathApi = isWin ? path.win32 : path.posix;
  const targetArch = arch || (isWin ? "x64" : "arm64");
  const resolvedReleaseDir =
    releaseDir ?? pathApi.join(desktopDir, "release");
  const packageScript = isWin ? "package:win" : "package:mac";
  const signing = resolveSigningEnv(options, env);
  const expectedArtifactName = isWin
    ? `Nestor-${version}-${targetArch}.exe`
    : `Nestor-${version}-${targetArch}.dmg`;
  const artifactName = existingArtifact ?? expectedArtifactName;
  const artifactPath = pathApi.join(resolvedReleaseDir, artifactName);

  const buildCommand = options.skipBuild
    ? null
    : resolvePackageCommand(packageScript, {
        env,
        platform,
        nodeExecutable,
        repoRoot,
        fileExists,
      });

  if (!isWin) {
    const installTarget = options.installDir
      ? options.installDir.endsWith(".app")
        ? options.installDir
        : pathApi.join(options.installDir, "Nestor.app")
      : "/Applications/Nestor.app";
    const extensionBuildInfoPath = pathApi.join(
      installTarget,
      "Contents",
      "Resources",
      "browser-extension",
      "build-info.json",
    );
    const steps = [
      `Check that ${installTarget} is not currently running`,
      options.skipBuild
        ? `Skip build (--skip-build); locate ${expectedArtifactName} in ${resolvedReleaseDir}`
        : `Build macOS installer via ${packageScript} (${signing.signingDisabled ? "CSC_IDENTITY_AUTO_DISCOVERY=false" : "code signing enabled"})`,
      `Mount ${artifactPath} read-only via hdiutil attach -nobrowse -readonly`,
      `Copy Nestor.app safely into ${installTarget} and detach DMG`,
      `Verify ${extensionBuildInfoPath}`,
    ];

    return {
      platform,
      arch: targetArch,
      version,
      repoRoot,
      desktopDir,
      releaseDir: resolvedReleaseDir,
      packageScript,
      buildCommand,
      signingDisabled: signing.signingDisabled,
      signingReason: signing.reason,
      expectedArtifactName,
      artifactPath,
      installTarget,
      installerArgs: [],
      verifyPaths: [extensionBuildInfoPath],
      steps,
    };
  }

  const localAppData =
    String(env.LOCALAPPDATA ?? "").trim() ||
    pathApi.join(homeDir, "AppData", "Local");
  const installTarget =
    options.installDir ?? pathApi.join(localAppData, "Programs", "Nestor");
  const installerArgs = options.silent
    ? options.installDir
      ? ["/S", `/D=${installTarget}`]
      : ["/S"]
    : [];
  const exePath = pathApi.join(installTarget, "Nestor.exe");
  const extensionBuildInfoPath = pathApi.join(
    installTarget,
    "resources",
    "browser-extension",
    "build-info.json",
  );
  const steps = [
    "Check that Nestor.exe is not currently running",
    options.skipBuild
      ? `Skip build (--skip-build); locate ${expectedArtifactName} (excluding portable) in ${resolvedReleaseDir}`
      : `Build Windows installer via ${packageScript} (${signing.signingDisabled ? "CSC_IDENTITY_AUTO_DISCOVERY=false" : "code signing enabled"})`,
    options.silent
      ? `Run NSIS installer silently (${installerArgs.join(" ")}): ${artifactPath}`
      : `Launch NSIS installer: ${artifactPath}`,
    `Verify ${exePath} and ${extensionBuildInfoPath}`,
  ];

  return {
    platform,
    arch: targetArch,
    version,
    repoRoot,
    desktopDir,
    releaseDir: resolvedReleaseDir,
    packageScript,
    buildCommand,
    signingDisabled: signing.signingDisabled,
    signingReason: signing.reason,
    expectedArtifactName,
    artifactPath,
    installTarget,
    installerArgs,
    verifyPaths: [exePath, extensionBuildInfoPath],
    steps,
  };
}

export function formatDryRunPlan(plan) {
  const lines = [
    `Nestor desktop install plan (${plan.platform}/${plan.arch}, v${plan.version}) [dry-run]`,
    `Signing: ${plan.signingDisabled ? `disabled (${plan.signingReason})` : `enabled (${plan.signingReason})`}`,
    `Artifact: ${plan.artifactPath}`,
    `Target: ${plan.installTarget}`,
    "Steps:",
    ...plan.steps.map((step, index) => `  ${index + 1}. ${step}`),
  ];
  return lines.join("\n");
}

function safeRealPath(filePath) {
  try {
    return realpathSync(filePath);
  } catch {
    return null;
  }
}

function readReleaseEntries(releaseDir) {
  if (!existsSync(releaseDir)) return [];
  return readdirSync(releaseDir, { withFileTypes: true }).map((entry) => {
    const fullPath = path.join(releaseDir, entry.name);
    let mtimeMs = 0;
    try {
      mtimeMs = statSync(fullPath).mtimeMs;
    } catch {
      /* Ignore transient stat failures. */
    }
    return {
      name: entry.name,
      mtimeMs,
      isFile: entry.isFile(),
    };
  });
}

function assertNotRunning(platform, installTarget) {
  if (platform === "darwin") {
    const psOutput = execFileSync("ps", ["-axo", "pid=,comm="], {
      encoding: "utf8",
    });
    const candidates = new Set([installTarget]);
    const resolved = safeRealPath(installTarget);
    if (resolved) candidates.add(resolved);
    const pids = new Set();
    for (const candidate of candidates) {
      for (const pid of findRunningMacAppPids(psOutput, candidate)) {
        pids.add(pid);
      }
    }
    if (pids.size > 0) {
      throw new Error(
        `Nestor is currently running at ${installTarget} (PID ${[...pids].join(", ")}). Quit Nestor first, then re-run this installer.`,
      );
    }
    return;
  }

  if (platform === "win32") {
    const output = execFileSync(
      "tasklist",
      ["/FI", "IMAGENAME eq Nestor.exe", "/FO", "CSV", "/NH"],
      { encoding: "utf8", windowsHide: true },
    );
    const pids = findRunningWindowsPids(output, "Nestor.exe");
    if (pids.length > 0) {
      throw new Error(
        `Nestor.exe is currently running (PID ${pids.join(", ")}). Quit Nestor first, then re-run this installer.`,
      );
    }
  }
}

function isShebanglessTextScript(filePath) {
  let fd;
  try {
    fd = openSync(filePath, "r");
    const header = Buffer.alloc(4);
    const bytesRead = readSync(fd, header, 0, 4, 0);
    if (bytesRead < 2) return false;
    // Direct shebang script (`#!`)
    if (header[0] === 0x23 && header[1] === 0x21) return false;
    // ELF binary (`\x7fELF`)
    if (
      bytesRead >= 4 &&
      header[0] === 0x7f &&
      header[1] === 0x45 &&
      header[2] === 0x4c &&
      header[3] === 0x46
    ) {
      return false;
    }
    // Mach-O / fat universal binary magics
    if (bytesRead >= 4) {
      const magicBe = header.readUInt32BE(0);
      if (
        magicBe === 0xfeedface ||
        magicBe === 0xfeedfacf ||
        magicBe === 0xcefaedfe ||
        magicBe === 0xcffaedfe ||
        magicBe === 0xcafebabe ||
        magicBe === 0xbebafeca
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* Ignore close error. */
      }
    }
  }
}

function findCommandOnPath(commandName, pathValue) {
  for (const dir of String(pathValue ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, commandName);
    try {
      if (statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      /* Entry missing or unreadable. */
    }
  }
  return null;
}

/**
 * pnpm 11's fallback bin shim is intentionally shebang-less so native binaries
 * can replace it cleanly, but macOS execve() returns ENOEXEC when spawned
 * directly without a shell (affecting both this script and electron-builder's
 * PnpmNodeModulesCollector). Wrap it in a temporary #!/bin/sh launcher on PATH.
 */
export function prepareExecutablePnpmShim(
  env = process.env,
  { platform = process.platform } = {},
) {
  const noop = { env, shimmed: false, cleanup: () => {} };
  if (platform === "win32") return noop;

  const pnpmPath = findCommandOnPath("pnpm", env.PATH);
  if (!pnpmPath || !isShebanglessTextScript(pnpmPath)) return noop;

  const shimDir = mkdtempSync(path.join(os.tmpdir(), "nestor-pnpm-shim-"));
  const shimPath = path.join(shimDir, "pnpm");
  const escaped = pnpmPath.replaceAll("'", "'\\''");
  writeFileSync(shimPath, `#!/bin/sh\nexec /bin/sh '${escaped}' "$@"\n`, "utf8");
  chmodSync(shimPath, 0o755);

  return {
    env: {
      ...env,
      PATH: env.PATH ? `${shimDir}${path.delimiter}${env.PATH}` : shimDir,
    },
    shimmed: true,
    shimPath,
    cleanup: () => {
      rmSync(shimDir, { recursive: true, force: true });
    },
  };
}

async function runProcess(command, args, options = {}) {
  const needsShell =
    process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command);
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: "inherit",
      shell: needsShell,
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new Error(
          `${command} ${args.join(" ")} exited with code ${code ?? "unknown"}.`,
        ),
      );
    });
  });
}

function verifyExtensionBuildInfo(buildInfoPath) {
  if (!existsSync(buildInfoPath)) {
    throw new Error(
      `Verification failed: missing bundled Chrome Companion metadata at ${buildInfoPath}.`,
    );
  }
  const parsed = JSON.parse(readFileSync(buildInfoPath, "utf8"));
  if (!parsed || typeof parsed.buildId !== "string" || !parsed.buildId.trim()) {
    throw new Error(
      `Verification failed: invalid build-info.json at ${buildInfoPath}.`,
    );
  }
  return {
    buildId: parsed.buildId,
    extensionVersion:
      typeof parsed.extensionVersion === "string"
        ? parsed.extensionVersion
        : "unknown",
  };
}

function detachDmg(mountPoint) {
  try {
    execFileSync("hdiutil", ["detach", mountPoint], { stdio: "pipe" });
  } catch {
    try {
      execFileSync("hdiutil", ["detach", "-force", mountPoint], {
        stdio: "pipe",
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      process.stderr.write(
        `Warning: could not detach DMG at ${mountPoint}: ${detail}\n`,
      );
    }
  }
}

function installOnMac(plan, artifactPath) {
  const attachOutput = execFileSync(
    "hdiutil",
    ["attach", "-nobrowse", "-readonly", "-plist", artifactPath],
    { encoding: "utf8" },
  );
  const mountPoint = parseHdiutilMountPoint(attachOutput);
  if (!mountPoint) {
    throw new Error(
      `Could not determine mount point after attaching ${artifactPath}.`,
    );
  }

  const targetDir = path.dirname(plan.installTarget);
  const stagingPath = path.join(targetDir, `.Nestor.app.staging-${process.pid}`);
  const backupPath = path.join(targetDir, `.Nestor.app.backup-${process.pid}`);
  let movedBackup = false;

  try {
    const mountedApp = path.join(mountPoint, "Nestor.app");
    if (!existsSync(mountedApp)) {
      throw new Error(`Expected Nestor.app inside mounted volume ${mountPoint}.`);
    }

    assertNotRunning("darwin", plan.installTarget);

    mkdirSync(targetDir, { recursive: true });
    rmSync(stagingPath, { recursive: true, force: true });
    execFileSync("ditto", [mountedApp, stagingPath], { stdio: "inherit" });

    verifyExtensionBuildInfo(
      path.join(
        stagingPath,
        "Contents",
        "Resources",
        "browser-extension",
        "build-info.json",
      ),
    );

    if (existsSync(plan.installTarget)) {
      rmSync(backupPath, { recursive: true, force: true });
      renameSync(plan.installTarget, backupPath);
      movedBackup = true;
    }

    try {
      renameSync(stagingPath, plan.installTarget);
    } catch (error) {
      if (movedBackup && existsSync(backupPath)) {
        renameSync(backupPath, plan.installTarget);
        movedBackup = false;
      }
      throw error;
    }

    if (movedBackup) {
      rmSync(backupPath, { recursive: true, force: true });
      movedBackup = false;
    }

    const buildInfo = verifyExtensionBuildInfo(plan.verifyPaths[0]);
    process.stdout.write(
      `Installed Nestor to ${plan.installTarget} (extension buildId ${buildInfo.buildId}).\n`,
    );
  } finally {
    if (existsSync(stagingPath)) {
      rmSync(stagingPath, { recursive: true, force: true });
    }
    detachDmg(mountPoint);
  }
}

function queryWindowsInstallLocation() {
  try {
    const output = execFileSync(
      "reg",
      [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
        "/s",
      ],
      { encoding: "utf8", windowsHide: true },
    );
    return parseWindowsUninstallInstallLocation(output);
  } catch {
    return null;
  }
}

async function installOnWindows(plan, artifactPath, options) {
  assertNotRunning("win32", plan.installTarget);
  await runProcess(artifactPath, plan.installerArgs, {
    cwd: plan.desktopDir,
    env: process.env,
  });

  let resolvedInstallDir = plan.installTarget;
  if (
    !existsSync(path.win32.join(resolvedInstallDir, "Nestor.exe")) &&
    !options.silent &&
    !options.installDir
  ) {
    const detected = queryWindowsInstallLocation();
    if (detected && existsSync(path.win32.join(detected, "Nestor.exe"))) {
      resolvedInstallDir = detected;
    }
  }

  const exePath = path.win32.join(resolvedInstallDir, "Nestor.exe");
  if (!existsSync(exePath)) {
    throw new Error(
      `Verification failed: ${exePath} was not found after running the installer. If you chose a different folder, re-verify with --install-dir <path>.`,
    );
  }

  const buildInfoPath = path.win32.join(
    resolvedInstallDir,
    "resources",
    "browser-extension",
    "build-info.json",
  );
  const buildInfo = verifyExtensionBuildInfo(buildInfoPath);
  process.stdout.write(
    `Installed Nestor to ${exePath} (extension buildId ${buildInfo.buildId}).\n`,
  );
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseInstallArgs(argv);
  if (options.help) {
    process.stdout.write(USAGE);
    return;
  }

  const version = readDesktopVersion(defaultDesktopDir);
  const releaseDir = path.join(defaultDesktopDir, "release");
  const preExistingArtifact = options.skipBuild
    ? selectInstallerArtifact(readReleaseEntries(releaseDir), {
        platform: process.platform,
        version,
      })
    : null;

  const plan = buildInstallPlan({
    platform: process.platform,
    version,
    repoRoot: defaultRepoRoot,
    desktopDir: defaultDesktopDir,
    releaseDir,
    env: process.env,
    options,
    existingArtifact: preExistingArtifact,
  });

  if (options.dryRun) {
    process.stdout.write(`${formatDryRunPlan(plan)}\n`);
    return;
  }

  const dogfoodCheck = verifyDogfoodGate({
    options,
    headSha: readGitHeadSha(plan.repoRoot),
    isDirty: readGitWorktreeDirty(plan.repoRoot) === true,
    platform: plan.platform,
    requiredMode: "full",
    env: process.env,
  });
  if (!dogfoodCheck.bypassed && dogfoodCheck.verdictPath) {
    process.stdout.write(
      `Verified passing dogfood receipt: ${dogfoodCheck.verdictPath}\n`,
    );
  }

  assertNotRunning(plan.platform, plan.installTarget);

  if (plan.buildCommand) {
    const signing = resolveSigningEnv(options, process.env);
    const pnpmShim = prepareExecutablePnpmShim(signing.env, {
      platform: plan.platform,
    });
    process.stdout.write(
      `Building Nestor via ${plan.packageScript} (${signing.signingDisabled ? "unsigned local build" : "signing enabled"})...\n`,
    );
    try {
      await runProcess(plan.buildCommand.command, plan.buildCommand.args, {
        cwd: plan.repoRoot,
        env: pnpmShim.env,
      });
    } finally {
      pnpmShim.cleanup();
    }
  }

  const selectedArtifact = selectInstallerArtifact(
    readReleaseEntries(plan.releaseDir),
    {
      platform: plan.platform,
      arch: plan.arch,
      version: plan.version,
    },
  );
  if (!selectedArtifact) {
    throw new Error(
      `No matching installer artifact (${plan.expectedArtifactName}) found in ${plan.releaseDir}. Run without --skip-build to package Nestor first.`,
    );
  }
  const artifactPath = path.join(plan.releaseDir, selectedArtifact);

  if (plan.platform === "darwin") {
    installOnMac(plan, artifactPath);
  } else {
    await installOnWindows(plan, artifactPath, options);
  }
}

const invokedDirectly = (() => {
  const entryPath = process.argv[1];
  if (!entryPath) return false;
  const modulePath = safeRealPath(fileURLToPath(import.meta.url));
  return modulePath !== null && modulePath === safeRealPath(entryPath);
})();

if (invokedDirectly) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
