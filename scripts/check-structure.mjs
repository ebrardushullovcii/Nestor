import fs from "node:fs/promises";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkLiveAssistantStructure } from "./check-live-assistant-structure.mjs";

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
 * Parse NUL-delimited `git diff -M -z --numstat` output (tracking old -> new paths across renames)
 * and newline-delimited numstat when no NUL bytes are present.
 */
export function parseNumstat(output) {
  if (!output.includes("\0")) {
    const entries = [];
    for (const rawRecord of output.split(/\r?\n/)) {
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
      entries.push({
        path: filePath,
        basePath: filePath,
        added,
        deleted,
        netDelta: added - deleted,
        renamed: false,
      });
    }
    return entries;
  }

  const tokens = output.split("\0");
  const entries = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    const parts = token.split("\t");
    if (parts.length < 3) continue;
    const [addedRaw, deletedRaw, third] = parts;
    let basePath;
    let filePath;
    let renamed = false;
    if (third === "") {
      // Rename entry under `-M -z --numstat`: `<added>\t<deleted>\t\0<oldPath>\0<newPath>\0`
      basePath = toPosixPath(tokens[i + 1] ?? "");
      filePath = toPosixPath(tokens[i + 2] ?? "");
      i += 2;
      renamed = true;
    } else {
      const joined = toPosixPath(parts.slice(2).join("\t"));
      basePath = joined;
      filePath = joined;
    }
    if (addedRaw === "-" || deletedRaw === "-") continue;
    const added = Number(addedRaw);
    const deleted = Number(deletedRaw);
    if (
      !filePath ||
      !basePath ||
      !Number.isFinite(added) ||
      !Number.isFinite(deleted)
    ) {
      continue;
    }
    entries.push({
      path: filePath,
      basePath,
      added,
      deleted,
      netDelta: added - deleted,
      renamed,
    });
  }
  return entries;
}

/** Parse NUL-delimited `git diff -M -z --name-status --diff-filter=A` output. */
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

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Verify the monolith file actually imports the newly extracted module (no waiver for unrelated files). */
export function fileImportsExtractedModule(
  monolithPath,
  monolithContent,
  addedPath,
) {
  if (!monolithContent) return false;
  const fromDir = path.posix.dirname(toPosixPath(monolithPath));
  let rel = path.posix.relative(fromDir, toPosixPath(addedPath));
  if (!rel.startsWith(".")) rel = `./${rel}`;
  const relNoExt = rel.replace(/\.(?:ts|tsx|js|jsx|mjs|cjs)$/, "");
  const candidates = [relNoExt, rel];
  if (relNoExt.endsWith("/index")) {
    candidates.push(relNoExt.slice(0, -"/index".length));
  }
  for (const spec of candidates) {
    const re = new RegExp(
      `(?:from\\s+|import\\s*\\(\\s*)["']${escapeRegExp(spec)}["']`,
    );
    if (re.test(monolithContent)) return true;
  }
  return false;
}

export function evaluateMonolithRatchet({
  diffEntries,
  addedFiles,
  getBaseLineCount,
  getAddedLineCount = () => budgets.minExtractedModuleLines,
  getCurrentFileContent = () => null,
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
    const lookupPath = entry.basePath ?? entry.path;
    const baseLines = getBaseLineCount(lookupPath);
    if (baseLines === null || baseLines <= lineFloor) continue;

    const currentContent = getCurrentFileContent(entry.path);
    const extracted = substantialAddedModules.find(
      (addedPath) =>
        isSameSubsystemExtraction(entry.path, addedPath) &&
        fileImportsExtractedModule(entry.path, currentContent, addedPath),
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

export function runGitStrict(args, cwd = rootDir) {
  try {
    return {
      ok: true,
      stdout: execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
    };
  } catch (error) {
    const stderr =
      typeof error?.stderr === "string"
        ? error.stderr.trim()
        : String(error?.message ?? error);
    return {
      ok: false,
      error: `git ${args.join(" ")} failed: ${stderr}`,
    };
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
      ? ["diff", "-M", "-z", "--cached", "--numstat"]
      : ["diff", "-M", "-z", "--numstat", diffMode.baseRef];
  const nameStatusArgs =
    diffMode.mode === "staged"
      ? ["diff", "-M", "-z", "--cached", "--name-status", "--diff-filter=A"]
      : [
          "diff",
          "-M",
          "-z",
          "--name-status",
          "--diff-filter=A",
          diffMode.baseRef,
        ];

  const numstatRes = runGitStrict(numstatArgs, cwd);
  if (!numstatRes.ok) {
    return {
      skipped: false,
      error: `Monolith anti-ratchet failed: ${numstatRes.error}`,
      label: diffMode.label,
      violations: [],
      excusedByExtraction: [],
    };
  }
  const addedRes = runGitStrict(nameStatusArgs, cwd);
  if (!addedRes.ok) {
    return {
      skipped: false,
      error: `Monolith anti-ratchet failed: ${addedRes.error}`,
      label: diffMode.label,
      violations: [],
      excusedByExtraction: [],
    };
  }
  const addedFiles = parseAddedNameStatusZ(addedRes.stdout);

  if (diffMode.mode === "base") {
    const untrackedRes = runGitStrict(
      ["ls-files", "-z", "--others", "--exclude-standard"],
      cwd,
    );
    if (!untrackedRes.ok) {
      return {
        skipped: false,
        error: `Monolith anti-ratchet failed: ${untrackedRes.error}`,
        label: diffMode.label,
        violations: [],
        excusedByExtraction: [],
      };
    }
    for (const file of untrackedRes.stdout.split("\0").filter(Boolean)) {
      addedFiles.add(toPosixPath(file));
    }
  }

  const diffEntries = parseNumstat(numstatRes.stdout);
  const getBaseLineCount = (relativePath) => {
    const content = runGit(
      ["show", `${diffMode.baseRef}:${relativePath}`],
      cwd,
    );
    if (content === null) return null;
    return countTextLines(content);
  };
  const getCurrentFileContent = (relativePath) => {
    try {
      if (diffMode.mode === "staged") {
        return runGit(["show", `:${relativePath}`], cwd);
      }
      return readFileSync(path.join(cwd, relativePath), "utf8");
    } catch {
      return null;
    }
  };
  const getAddedLineCount = (relativePath) => {
    const content = getCurrentFileContent(relativePath);
    return content === null ? null : countTextLines(content);
  };

  const result = evaluateMonolithRatchet({
    diffEntries,
    addedFiles,
    getBaseLineCount,
    getAddedLineCount,
    getCurrentFileContent,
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

const PNPM_BUILTINS = new Set([
  "add",
  "audit",
  "config",
  "create",
  "dedupe",
  "deploy",
  "dlx",
  "env",
  "exec",
  "fetch",
  "help",
  "i",
  "import",
  "init",
  "install",
  "licenses",
  "link",
  "list",
  "ls",
  "outdated",
  "pack",
  "patch",
  "prune",
  "publish",
  "rebuild",
  "remove",
  "rm",
  "run",
  "self-update",
  "server",
  "setup",
  "start",
  "store",
  "uninstall",
  "unlink",
  "up",
  "update",
  "version",
  "why",
]);

/**
 * Extracts `pnpm <script>` and `pnpm --filter @nestor/desktop <script>`
 * references from a Markdown doc so stale/deleted script names fail fast.
 */
export function extractDocumentedPnpmScripts(markdown) {
  const root = new Set();
  const desktop = new Set();
  const text = String(markdown ?? "");

  const desktopRe =
    /\bpnpm\s+--filter\s+@nestor\/desktop\s+(?:run\s+)?([A-Za-z0-9:_-]+)/g;
  for (const match of text.matchAll(desktopRe)) {
    const script = match[1];
    if (!script || script.startsWith("-") || PNPM_BUILTINS.has(script)) continue;
    desktop.add(script);
  }

  const rootRe = /\bpnpm\s+(?!-)(?:run\s+)?([A-Za-z0-9:_-]+)/g;
  for (const match of text.matchAll(rootRe)) {
    const script = match[1];
    if (!script || script.startsWith("-") || PNPM_BUILTINS.has(script)) continue;
    root.add(script);
  }

  return { root: [...root].sort(), desktop: [...desktop].sort() };
}

/**
 * Verifies every `pnpm <script>` and `pnpm --filter @nestor/desktop <script>`
 * command referenced in the given docs exists in package.json.
 */
export function checkDocumentedPnpmScripts({
  cwd = rootDir,
  docPaths = ["AGENTS.md", "docs/TESTING.md", "docs/AGENT_QA.md"],
  rootScripts,
  desktopScripts,
} = {}) {
  const resolvedRootScripts =
    rootScripts ??
    JSON.parse(readFileSync(path.join(cwd, "package.json"), "utf8")).scripts ??
    {};
  const resolvedDesktopScripts =
    desktopScripts ??
    JSON.parse(
      readFileSync(path.join(cwd, "apps/desktop/package.json"), "utf8"),
    ).scripts ??
    {};

  const problems = [];
  for (const relDoc of docPaths) {
    const fullDoc = path.join(cwd, relDoc);
    if (!existsSync(fullDoc)) {
      problems.push(`Missing documented QA/testing file: ${relDoc}`);
      continue;
    }
    const content = readFileSync(fullDoc, "utf8");
    const refs = extractDocumentedPnpmScripts(content);
    for (const script of refs.root) {
      if (!Object.prototype.hasOwnProperty.call(resolvedRootScripts, script)) {
        problems.push(
          `${relDoc}: references \`pnpm ${script}\`, which does not exist in root package.json`,
        );
      }
    }
    for (const script of refs.desktop) {
      if (
        !Object.prototype.hasOwnProperty.call(resolvedDesktopScripts, script)
      ) {
        problems.push(
          `${relDoc}: references \`pnpm --filter @nestor/desktop ${script}\`, which does not exist in apps/desktop/package.json`,
        );
      }
    }
  }
  return problems;
}

/**
 * Verifies the dogfood permanent-invariant registry exists and exports
 * non-empty, unique invariant IDs so regressions cannot be silently deleted.
 */
export async function checkDogfoodInvariants(cwd = rootDir) {
  const relPath =
    "packages/ai-evals/scripts/isolated-app/dogfood-invariants.mjs";
  const fullPath = path.join(cwd, relPath);
  if (!existsSync(fullPath)) {
    return [`Missing dogfood invariants registry: ${relPath}`];
  }
  const problems = [];
  let mod;
  try {
    mod = await import(
      `${pathToFileURL(fullPath).href}?t=${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
  } catch (error) {
    return [
      `Failed to import ${relPath}: ${error instanceof Error ? error.message : String(error)}`,
    ];
  }

  const ids = mod.DOGFOOD_INVARIANT_IDS;
  if (!Array.isArray(ids) || ids.length === 0) {
    problems.push(
      `${relPath}: must export a non-empty DOGFOOD_INVARIANT_IDS array`,
    );
    return problems;
  }

  const seen = new Set();
  for (const id of ids) {
    if (typeof id !== "string" || !id.trim()) {
      problems.push(
        `${relPath}: DOGFOOD_INVARIANT_IDS contains an invalid/empty ID`,
      );
      continue;
    }
    if (seen.has(id)) {
      problems.push(
        `${relPath}: duplicate invariant ID "${id}" in DOGFOOD_INVARIANT_IDS`,
      );
    }
    seen.add(id);
  }

  if (Array.isArray(mod.DOGFOOD_INVARIANTS)) {
    const metaIds = mod.DOGFOOD_INVARIANTS.map((item) => item?.id);
    if (
      metaIds.length !== ids.length ||
      metaIds.some((id, idx) => id !== ids[idx])
    ) {
      problems.push(
        `${relPath}: DOGFOOD_INVARIANTS entries do not match DOGFOOD_INVARIANT_IDS`,
      );
    }

    const requiredStatuses = [
      "PASS",
      "FAIL",
      "UNEXERCISED",
      "INCONCLUSIVE",
      "HARNESS_ERROR",
    ];
    if (
      !Array.isArray(mod.DOGFOOD_STATUSES) ||
      requiredStatuses.some((s) => !mod.DOGFOOD_STATUSES.includes(s))
    ) {
      problems.push(
        `${relPath}: must export DOGFOOD_STATUSES containing ${requiredStatuses.join(", ")}`,
      );
    }
  }

  return problems;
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

  const liveAssistantProblems = checkLiveAssistantStructure(rootDir);
  if (liveAssistantProblems.length > 0) {
    console.error("Live Assistant structure FAILED:");
    for (const problem of liveAssistantProblems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log("Live Assistant structure passed.");

  const docScriptProblems = checkDocumentedPnpmScripts({ cwd: rootDir });
  if (docScriptProblems.length > 0) {
    console.error("Documented pnpm script verification FAILED:");
    for (const problem of docScriptProblems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log("Documented pnpm script verification passed.");

  const dogfoodInvariantProblems = await checkDogfoodInvariants(rootDir);
  if (dogfoodInvariantProblems.length > 0) {
    console.error("Dogfood invariants registry verification FAILED:");
    for (const problem of dogfoodInvariantProblems)
      console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log("Dogfood invariants registry verification passed.");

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
