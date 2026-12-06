import fs from "node:fs/promises";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(import.meta.dirname, "..");

const sourceExtensions = new Set([".ts", ".tsx", ".js", ".jsx"]);
const ignoredPathParts = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "out",
  "test-artifacts",
  "playwright-report",
  ".next",
]);

const budgets = {
  generalWarn: 800,
  hardFail: 1200,
  indexWarn: 200,
  rendererComponentWarn: 400,
  monolithLineFloor: 2000,
  monolithMaxNetGrowth: 100,
  minExtractedModuleLines: 20,
};

function shouldIgnore(relativePath) {
  return relativePath
    .split("/")
    .some((segment) => ignoredPathParts.has(segment));
}

function toPosixPath(relativePath) {
  return relativePath.replace(/\\/g, "/");
}

/** Exact line count handling a trailing newline cleanly without off-by-one inflation. */
export function countTextLines(content) {
  if (!content) return 0;
  const trimmed = content.endsWith("\n")
    ? content.slice(0, content.endsWith("\r\n") ? -2 : -1)
    : content;
  if (!trimmed) return 0;
  return trimmed.split(/\r?\n/).length;
}

export function isProductionSourceFile(relativePath) {
  const normalized = toPosixPath(relativePath);
  if (shouldIgnore(normalized)) return false;
  if (!sourceExtensions.has(path.extname(normalized))) return false;
  if (/\.(?:test|spec)\.(?:ts|tsx|js|jsx)$/.test(normalized)) return false;
  if (
    /(?:^|\/)(?:test-fixtures|__tests__|__mocks__|test-helpers)\//.test(
      normalized,
    )
  ) {
    return false;
  }
  if (/(?:^|\/)test-fixtures\.(?:ts|tsx|js|jsx)$/.test(normalized)) {
    return false;
  }
  if (/^packages\/ai-evals\/scripts\//.test(normalized)) return false;
  return /^(?:apps|packages)\/[^/]+\/src\//.test(normalized);
}

/**
 * Parse NUL-delimited `git diff -z --no-renames --numstat` output
 * (also accepts newline-delimited numstat when no NUL bytes are present).
 */
export function parseNumstat(output) {
  const records = output.includes("\0")
    ? output.split("\0")
    : output.split(/\r?\n/);
  const entries = [];
  for (const rawRecord of records) {
    if (!rawRecord) continue;
    const parts = rawRecord.split("\t");
    if (parts.length < 3) continue;
    const [addedRaw, deletedRaw, ...pathParts] = parts;
    if (addedRaw === "-" || deletedRaw === "-") continue;
    const added = Number(addedRaw);
    const deleted = Number(deletedRaw);
    const filePath = toPosixPath(pathParts.join("\t"));
    if (!filePath || !Number.isFinite(added) || !Number.isFinite(deleted)) {
      continue;
    }
    entries.push({ path: filePath, added, deleted, netDelta: added - deleted });
  }
  return entries;
}

/** Parse NUL-delimited `git diff -z --no-renames --name-status --diff-filter=A` output. */
export function parseAddedNameStatusZ(output) {
  const files = new Set();
  if (!output) return files;
  const tokens = output.split("\0");
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const status = tokens[i];
    const filePath = toPosixPath(tokens[i + 1]);
    if (status && status.startsWith("A") && filePath) {
      files.add(filePath);
    }
  }
  return files;
}

export function isSameSubsystemExtraction(monolithPath, addedPath) {
  const monolithDir = path.posix.dirname(toPosixPath(monolithPath));
  const addedDir = path.posix.dirname(toPosixPath(addedPath));
  return addedDir === monolithDir || addedDir.startsWith(`${monolithDir}/`);
}

export function evaluateMonolithRatchet({
  diffEntries,
  addedFiles,
  getBaseLineCount,
  getAddedLineCount = () => budgets.minExtractedModuleLines,
  lineFloor = budgets.monolithLineFloor,
  maxNetGrowth = budgets.monolithMaxNetGrowth,
  minExtractedModuleLines = budgets.minExtractedModuleLines,
}) {
  const substantialAddedModules = [];
  for (const filePath of addedFiles) {
    if (!isProductionSourceFile(filePath)) continue;
    const lines = getAddedLineCount(filePath);
    if (lines !== null && lines >= minExtractedModuleLines) {
      substantialAddedModules.push(toPosixPath(filePath));
    }
  }

  const violations = [];
  const excusedByExtraction = [];

  for (const entry of diffEntries) {
    if (!isProductionSourceFile(entry.path)) continue;
    if (entry.netDelta <= maxNetGrowth) continue;
    const baseLines = getBaseLineCount(entry.path);
    if (baseLines === null || baseLines <= lineFloor) continue;

    const extracted = substantialAddedModules.find((addedPath) =>
      isSameSubsystemExtraction(entry.path, addedPath),
    );
    if (extracted) {
      excusedByExtraction.push({
        ...entry,
        baseLines,
        extractedModule: extracted,
      });
    } else {
      violations.push({
        ...entry,
        baseLines,
        subsystemDir: path.posix.dirname(toPosixPath(entry.path)),
      });
    }
  }

  return { violations, excusedByExtraction };
}

function runGit(args, cwd = rootDir) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

export function parseBaseArg(argv = []) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--base" && argv[i + 1]) return argv[i + 1];
    if (arg.startsWith("--base=") && arg.length > 7) return arg.slice(7);
  }
  return null;
}

export function isPullRequestCi(env = process.env) {
  const inCi = env.GITHUB_ACTIONS === "true" || env.CI === "true";
  const isPr =
    env.GITHUB_EVENT_NAME === "pull_request" ||
    env.GITHUB_EVENT_NAME === "pull_request_target" ||
    Boolean(env.GITHUB_BASE_REF);
  return inCi && isPr;
}

export function resolveDiffMode(
  argv = process.argv.slice(2),
  cwd = rootDir,
  env = process.env,
  gitRunner = runGit,
) {
  const cliBase = parseBaseArg(argv);
  const stagedFlag = argv.includes("--staged") || argv.includes("--cached");

  if (stagedFlag) {
    return { mode: "staged", baseRef: "HEAD", label: "staged changes vs HEAD" };
  }

  const candidates = [
    cliBase,
    env.STRUCTURE_CHECK_BASE_REF,
    env.GITHUB_BASE_REF ? `origin/${env.GITHUB_BASE_REF}` : null,
    env.GITHUB_BASE_REF || null,
    "origin/main",
  ].filter(Boolean);

  for (const candidate of candidates) {
    const verified = gitRunner(
      ["rev-parse", "--verify", `${candidate}^{commit}`],
      cwd,
    );
    if (!verified) continue;
    const mergeBase = gitRunner(["merge-base", candidate, "HEAD"], cwd)?.trim();
    if (mergeBase) {
      return {
        mode: "base",
        baseRef: mergeBase,
        label: `working tree vs merge-base(${candidate}, HEAD)`,
      };
    }
  }

  // GitHub pull_request checkout creates a synthetic merge commit whose first parent is base.
  const firstParent = gitRunner(
    ["rev-parse", "--verify", "HEAD^1^{commit}"],
    cwd,
  )?.trim();
  const secondParent = gitRunner(
    ["rev-parse", "--verify", "HEAD^2^{commit}"],
    cwd,
  )?.trim();
  if (firstParent && secondParent) {
    return {
      mode: "base",
      baseRef: firstParent,
      label: "HEAD merge commit vs HEAD^1",
    };
  }

  if (isPullRequestCi(env)) {
    return {
      error:
        "Monolith anti-ratchet failed closed: running in PR CI but no base ref could be resolved (ensure actions/checkout uses fetch-depth: 0 or pass --base=<ref>).",
    };
  }

  const staged = gitRunner(["diff", "--cached", "--name-only"], cwd)?.trim();
  if (staged) {
    return { mode: "staged", baseRef: "HEAD", label: "staged changes vs HEAD" };
  }

  return null;
}

function runMonolithRatchet(cwd = rootDir) {
  const diffMode = resolveDiffMode(process.argv.slice(2), cwd, process.env);
  if (diffMode?.error) {
    return {
      skipped: false,
      error: diffMode.error,
      label: "CI PR base resolution error",
      violations: [],
      excusedByExtraction: [],
    };
  }
  if (!diffMode) {
    return {
      skipped: true,
      label: "no base ref or staged diff available",
      violations: [],
      excusedByExtraction: [],
    };
  }

  const numstatArgs =
    diffMode.mode === "staged"
      ? ["diff", "-z", "--no-renames", "--cached", "--numstat"]
      : ["diff", "-z", "--no-renames", "--numstat", diffMode.baseRef];
  const nameStatusArgs =
    diffMode.mode === "staged"
      ? [
          "diff",
          "-z",
          "--no-renames",
          "--cached",
          "--name-status",
          "--diff-filter=A",
        ]
      : [
          "diff",
          "-z",
          "--no-renames",
          "--name-status",
          "--diff-filter=A",
          diffMode.baseRef,
        ];

  const numstatOut = runGit(numstatArgs, cwd) ?? "";
  const addedOut = runGit(nameStatusArgs, cwd) ?? "";
  const addedFiles = parseAddedNameStatusZ(addedOut);

  if (diffMode.mode === "base") {
    const untracked = runGit(
      ["ls-files", "-z", "--others", "--exclude-standard"],
      cwd,
    );
    if (untracked) {
      for (const file of untracked.split("\0").filter(Boolean)) {
        addedFiles.add(toPosixPath(file));
      }
    }
  }

  const diffEntries = parseNumstat(numstatOut);
  const getBaseLineCount = (relativePath) => {
    const content = runGit(
      ["show", `${diffMode.baseRef}:${relativePath}`],
      cwd,
    );
    if (content === null) return null;
    return countTextLines(content);
  };
  const getAddedLineCount = (relativePath) => {
    try {
      if (diffMode.mode === "staged") {
        const content = runGit(["show", `:${relativePath}`], cwd);
        return content === null ? null : countTextLines(content);
      }
      const content = readFileSync(path.join(cwd, relativePath), "utf8");
      return countTextLines(content);
    } catch {
      return null;
    }
  };

  const result = evaluateMonolithRatchet({
    diffEntries,
    addedFiles,
    getBaseLineCount,
    getAddedLineCount,
  });
  return { skipped: false, label: diffMode.label, ...result };
}

async function countLines(relativePath) {
  const absolutePath = path.join(rootDir, relativePath);
  await fs.access(absolutePath);
  const content = await fs.readFile(absolutePath, "utf8");
  return countTextLines(content);
}

function isRendererComponent(relativePath) {
  return (
    relativePath.startsWith("apps/desktop/src/renderer/src/") &&
    relativePath.endsWith(".tsx") &&
    !relativePath.endsWith(".test.tsx")
  );
}

function isPackageIndex(relativePath) {
  return /^packages\/[^/]+\/src\/index\.(ts|tsx|js|jsx)$/.test(relativePath);
}

function formatTable(rows) {
  if (rows.length === 0) {
    return [];
  }

  const lineWidth = Math.max(...rows.map((row) => String(row.lines).length), 5);
  return rows.map(
    (row) => `${String(row.lines).padStart(lineWidth)}  ${row.path}`,
  );
}

async function main() {
  const trackedFiles = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard"],
    {
      cwd: rootDir,
      encoding: "utf8",
    },
  )
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter(Boolean);

  const rows = [];

  for (const relativePath of trackedFiles) {
    const normalizedPath = toPosixPath(relativePath);
    if (shouldIgnore(normalizedPath)) {
      continue;
    }

    const extension = path.extname(normalizedPath);
    if (!sourceExtensions.has(extension)) {
      continue;
    }

    try {
      rows.push({
        path: normalizedPath,
        lines: await countLines(normalizedPath),
      });
    } catch {
      // The worktree can contain deleted tracked files during active refactors.
      // Skip anything that no longer exists instead of failing the whole report.
    }
  }

  rows.sort(
    (left, right) =>
      right.lines - left.lines || left.path.localeCompare(right.path),
  );

  const oversizedFiles = rows.filter((row) => row.lines >= budgets.generalWarn);
  const oversizedIndexes = rows.filter(
    (row) => isPackageIndex(row.path) && row.lines >= budgets.indexWarn,
  );
  const oversizedRendererComponents = rows.filter(
    (row) =>
      isRendererComponent(row.path) &&
      row.lines >= budgets.rendererComponentWarn,
  );
  const hardFailCandidates = rows.filter(
    (row) => row.lines >= budgets.hardFail,
  );

  console.log("Structure report");
  console.log("");
  console.log(
    `- General source warning threshold: ${budgets.generalWarn} lines`,
  );
  console.log(
    `- Renderer component warning threshold: ${budgets.rendererComponentWarn} lines`,
  );
  console.log(`- Package index warning threshold: ${budgets.indexWarn} lines`);
  console.log(
    `- Future hard-fail candidate threshold: ${budgets.hardFail} lines`,
  );
  console.log(
    `- Monolith anti-ratchet: fails if an existing production file > ${budgets.monolithLineFloor} lines grows by > +${budgets.monolithMaxNetGrowth} net lines without extracting a >= ${budgets.minExtractedModuleLines}-line module in the same subsystem directory`,
  );
  console.log("");

  if (oversizedFiles.length === 0) {
    console.log("No source files exceeded the current warning thresholds.");
  } else {
    console.log("Largest source files:");
    for (const line of formatTable(oversizedFiles.slice(0, 20))) {
      console.log(line);
    }
    console.log("");

    if (oversizedIndexes.length > 0) {
      console.log("Package entrypoints to shrink into barrel exports:");
      for (const line of formatTable(oversizedIndexes)) {
        console.log(line);
      }
      console.log("");
    }

    if (oversizedRendererComponents.length > 0) {
      console.log("Desktop renderer components over budget:");
      for (const line of formatTable(oversizedRendererComponents)) {
        console.log(line);
      }
      console.log("");
    }

    if (hardFailCandidates.length > 0) {
      console.log("Future hard-fail candidates:");
      for (const line of formatTable(hardFailCandidates)) {
        console.log(line);
      }
      console.log("");
    }
  }

  const ratchet = runMonolithRatchet(rootDir);
  if (ratchet.error) {
    console.error(ratchet.error);
    process.exit(1);
  }
  if (ratchet.skipped) {
    console.log(`Monolith anti-ratchet skipped (${ratchet.label}).`);
    return;
  }

  console.log(`Monolith anti-ratchet (${ratchet.label}):`);
  if (ratchet.excusedByExtraction.length > 0) {
    for (const entry of ratchet.excusedByExtraction) {
      console.log(
        `  ALLOWED (extracted ${entry.extractedModule}): ${entry.path} (base ${entry.baseLines} lines, +${entry.netDelta} net)`,
      );
    }
  }

  if (ratchet.violations.length > 0) {
    console.error("");
    console.error("Monolith anti-ratchet FAILED:");
    for (const entry of ratchet.violations) {
      console.error(
        `  - ${entry.path}: base ${entry.baseLines} lines (> ${budgets.monolithLineFloor}) grew by +${entry.netDelta} net lines (> +${budgets.monolithMaxNetGrowth}) without extracting a >= ${budgets.minExtractedModuleLines}-line module under ${entry.subsystemDir}.`,
      );
    }
    process.exit(1);
  }

  console.log("Monolith anti-ratchet passed.");
}

function safeRealPath(value) {
  try {
    return realpathSync(value);
  } catch {
    return null;
  }
}

const invokedDirectly = (() => {
  const entryPath = process.argv[1];
  if (!entryPath) return false;
  const modulePath = safeRealPath(fileURLToPath(import.meta.url));
  return modulePath !== null && modulePath === safeRealPath(entryPath);
})();

if (invokedDirectly) {
  await main();
}
