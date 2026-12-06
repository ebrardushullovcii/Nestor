import fs from "node:fs/promises";
import { realpathSync } from "node:fs";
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
};

function shouldIgnore(relativePath) {
  return relativePath
    .split("/")
    .some((segment) => ignoredPathParts.has(segment));
}

function toPosixPath(relativePath) {
  return relativePath.replace(/\\/g, "/");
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
  if (/(?:^|\/)test-fixtures\.(?:ts|tsx|js|jsx)$/.test(normalized))
    return false;
  if (/^packages\/ai-evals\/scripts\//.test(normalized)) return false;
  return /^(?:apps|packages)\/[^/]+\/src\//.test(normalized);
}

export function packageScopeOf(relativePath) {
  const normalized = toPosixPath(relativePath);
  const match = /^((?:apps|packages)\/[^/]+)\//.exec(normalized);
  return match ? match[1] : path.posix.dirname(normalized);
}

export function parseNumstat(output) {
  const entries = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const [addedRaw, deletedRaw, ...pathParts] = parts;
    if (addedRaw === "-" || deletedRaw === "-") continue;
    const added = Number(addedRaw);
    const deleted = Number(deletedRaw);
    const filePath = toPosixPath(pathParts.join("\t"));
    if (!Number.isFinite(added) || !Number.isFinite(deleted)) continue;
    entries.push({ path: filePath, added, deleted, netDelta: added - deleted });
  }
  return entries;
}

export function evaluateMonolithRatchet({
  diffEntries,
  addedFiles,
  getBaseLineCount,
  lineFloor = budgets.monolithLineFloor,
  maxNetGrowth = budgets.monolithMaxNetGrowth,
}) {
  const extractedPackages = new Set();
  for (const filePath of addedFiles) {
    if (isProductionSourceFile(filePath)) {
      extractedPackages.add(packageScopeOf(filePath));
    }
  }

  const violations = [];
  const excusedByExtraction = [];

  for (const entry of diffEntries) {
    if (!isProductionSourceFile(entry.path)) continue;
    if (entry.netDelta <= maxNetGrowth) continue;
    const baseLines = getBaseLineCount(entry.path);
    if (baseLines === null || baseLines <= lineFloor) continue;

    const pkgScope = packageScopeOf(entry.path);
    if (extractedPackages.has(pkgScope)) {
      excusedByExtraction.push({ ...entry, baseLines, pkgScope });
    } else {
      violations.push({ ...entry, baseLines, pkgScope });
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

function resolveDiffMode(argv = process.argv.slice(2), cwd = rootDir) {
  const baseIdx = argv.indexOf("--base");
  const cliBase = baseIdx >= 0 && argv[baseIdx + 1] ? argv[baseIdx + 1] : null;
  const stagedFlag = argv.includes("--staged") || argv.includes("--cached");

  if (stagedFlag) {
    return { mode: "staged", baseRef: "HEAD", label: "staged changes vs HEAD" };
  }

  const candidates = [
    cliBase,
    process.env.STRUCTURE_CHECK_BASE_REF,
    process.env.GITHUB_BASE_REF
      ? `origin/${process.env.GITHUB_BASE_REF}`
      : null,
    "origin/main",
  ].filter(Boolean);

  for (const candidate of candidates) {
    const verified = runGit(
      ["rev-parse", "--verify", `${candidate}^{commit}`],
      cwd,
    );
    if (!verified) continue;
    const mergeBase = runGit(["merge-base", candidate, "HEAD"], cwd)?.trim();
    if (mergeBase) {
      return {
        mode: "base",
        baseRef: mergeBase,
        label: `working tree vs merge-base(${candidate}, HEAD)`,
      };
    }
  }

  // GitHub pull_request checkout creates a synthetic merge commit whose first parent is base.
  const firstParent = runGit(
    ["rev-parse", "--verify", "HEAD^1^{commit}"],
    cwd,
  )?.trim();
  const secondParent = runGit(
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

  const staged = runGit(["diff", "--cached", "--name-only"], cwd)?.trim();
  if (staged) {
    return { mode: "staged", baseRef: "HEAD", label: "staged changes vs HEAD" };
  }

  return null;
}

function runMonolithRatchet(cwd = rootDir) {
  const diffMode = resolveDiffMode(process.argv.slice(2), cwd);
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
      ? ["diff", "--cached", "--numstat"]
      : ["diff", "--numstat", diffMode.baseRef];
  const nameStatusArgs =
    diffMode.mode === "staged"
      ? ["diff", "--cached", "--name-status", "--diff-filter=A"]
      : ["diff", "--name-status", "--diff-filter=A", diffMode.baseRef];

  const numstatOut = runGit(numstatArgs, cwd) ?? "";
  const addedOut = runGit(nameStatusArgs, cwd) ?? "";

  const addedFiles = new Set(
    addedOut
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => toPosixPath(line.split("\t").slice(1).join("\t")))
      .filter(Boolean),
  );

  if (diffMode.mode === "base") {
    const untracked = runGit(
      ["ls-files", "--others", "--exclude-standard"],
      cwd,
    );
    if (untracked) {
      for (const file of untracked
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)) {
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
    return content.split(/\r?\n/).length;
  };

  const result = evaluateMonolithRatchet({
    diffEntries,
    addedFiles,
    getBaseLineCount,
  });
  return { skipped: false, label: diffMode.label, ...result };
}

async function countLines(relativePath) {
  const absolutePath = path.join(rootDir, relativePath);
  await fs.access(absolutePath);
  const content = await fs.readFile(absolutePath, "utf8");
  return content.split(/\r?\n/).length;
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
    `- Monolith anti-ratchet: fails if an existing production file > ${budgets.monolithLineFloor} lines grows by > +${budgets.monolithMaxNetGrowth} net lines without extracting a module`,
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
  if (ratchet.skipped) {
    console.log(`Monolith anti-ratchet skipped (${ratchet.label}).`);
    return;
  }

  console.log(`Monolith anti-ratchet (${ratchet.label}):`);
  if (ratchet.excusedByExtraction.length > 0) {
    for (const entry of ratchet.excusedByExtraction) {
      console.log(
        `  ALLOWED (module extracted in ${entry.pkgScope}): ${entry.path} (base ${entry.baseLines} lines, +${entry.netDelta} net)`,
      );
    }
  }

  if (ratchet.violations.length > 0) {
    console.error("");
    console.error("Monolith anti-ratchet FAILED:");
    for (const entry of ratchet.violations) {
      console.error(
        `  - ${entry.path}: base ${entry.baseLines} lines (> ${budgets.monolithLineFloor}) grew by +${entry.netDelta} net lines (> +${budgets.monolithMaxNetGrowth}) without extracting a new module in ${entry.pkgScope}.`,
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
