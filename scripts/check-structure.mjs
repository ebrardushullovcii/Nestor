import fs from "node:fs/promises";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkJobFinderStructure } from "./check-job-finder-structure.mjs";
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
  let lines = 1;
  for (
    let i = trimmed.indexOf("\n");
    i !== -1;
    i = trimmed.indexOf("\n", i + 1)
  ) {
    lines += 1;
  }
  return lines;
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
  return countTextLines(
    await fs.readFile(path.join(rootDir, relativePath), "utf8"),
  );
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
    if (!script || script.startsWith("-") || PNPM_BUILTINS.has(script))
      continue;
    desktop.add(script);
  }

  const rootRe = /\bpnpm\s+(?!-)(?:run\s+)?([A-Za-z0-9:_-]+)/g;
  for (const match of text.matchAll(rootRe)) {
    const script = match[1];
    if (!script || script.startsWith("-") || PNPM_BUILTINS.has(script))
      continue;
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
  // Vitest skips a file it cannot find without a word, so a moved test would
  // quietly drop out of its script.
  for (const [name, command] of Object.entries(resolvedRootScripts)) {
    for (const [file] of command.matchAll(
      /\b(?:apps|packages|scripts)\/[\w./-]+\.(?:[cm]?[jt]s|tsx)\b/g,
    )) {
      if (!existsSync(path.join(cwd, file)))
        problems.push(
          `package.json: \`pnpm ${name}\` names ${file}, which does not exist`,
        );
    }
  }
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

export const PINNED_DOGFOOD_INVARIANT_IDS = Object.freeze([
  "gate_a_workload_overlap",
  "gate_a_main_event_loop_stalls",
  "gate_a_interaction_p95",
  "gate_a_window_responding",
  "gate_a_dropdown_stability",
  "gate_a_daily_run_honest_progress",
  "gate_a_memory_and_process_ceiling",
  "gate_a_no_focus_theft",
  "gate_a_cls_and_header_stability",
  "gate_b_01_applying_controls",
  "gate_b_03_needs_you_uppercase_choice",
  "gate_b_04_05_uncertain_sends_order_and_isolation",
  "gate_b_07_shortlisted_click_to_edit",
  "gate_b_08_needs_you_skip_grammar",
  "gate_b_09_shortlisted_changes_persistence",
  "gate_b_12_profile_suggestions_clean_and_focus",
  "gate_b_18_settings_tab_scroll_spy",
  "gate_b_19_schedule_and_seams",
  "gate_b_transition_stability",
  "gate_c_10_shortlisted_paper_height",
  "gate_c_11_applications_stage_pills",
  "gate_c_16_profile_background_structure",
  "gate_c_no_raw_dev_text",
  "gate_c_count_agreement_and_banners",
  "gate_c_overflow_and_wheel_scroll",
  "gate_c_control_occlusion",
  "gate_c_list_paint_and_packing",
  "gate_c_scroll_void",
  "gate_c_control_geometry_and_dividers",
  "gate_c_text_contrast",
  "gate_c_primary_title_truncation",
  "gate_c_surface_calm_and_toolbar_budget",
  "gate_d_smoothness_clip",
  "gate_e_resume_copy_audit",
  "gate_f_restart_persistence",
  "gate_f_companion_sync_and_staleness",
  "gate_f_live_assistant_shell",
  "gate_f_in_flight_nav_survival",
]);

function hexLuminance(hex) {
  const channels = [1, 3, 5].map((index) => {
    const channel = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
    return channel <= 0.03928
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function hexContrast(a, b) {
  const x = hexLuminance(a);
  const y = hexLuminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function extractCssScope(css, selector) {
  const start = css.indexOf(selector);
  if (start < 0) return null;
  const openBrace = css.indexOf("{", start);
  if (openBrace < 0) return null;
  let depth = 1;
  let i = openBrace + 1;
  while (i < css.length && depth > 0) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") depth -= 1;
    i += 1;
  }
  return depth === 0 ? css.slice(start, i) : null;
}

function readHexToken(scope, name) {
  const m = scope.match(
    new RegExp(
      `(?:^|\\n)\\s*${escapeRegExp(name)}\\s*:\\s*(#[0-9a-f]{6})\\s*;`,
      "i",
    ),
  );
  return m ? m[1].toLowerCase() : null;
}

/**
 * Verifies `docs/UI_DESIGN_RULES.md` exists and is referenced in `AGENTS.md`.
 */
export function checkUiDesignRuleDocHooks(cwd = rootDir) {
  const problems = [];
  const rulesPath = path.join(cwd, "docs/UI_DESIGN_RULES.md");
  const agentsPath = path.join(cwd, "AGENTS.md");
  if (!existsSync(rulesPath)) {
    problems.push("Missing canonical UI design spec: docs/UI_DESIGN_RULES.md");
  }
  if (!existsSync(agentsPath)) {
    problems.push("Missing AGENTS.md for UI design rules hook verification");
  } else {
    const agents = readFileSync(agentsPath, "utf8");
    if (!agents.includes("docs/UI_DESIGN_RULES.md")) {
      problems.push(
        "AGENTS.md must reference docs/UI_DESIGN_RULES.md as a permanent UI rule hook",
      );
    }
  }
  return problems;
}

/**
 * Restores the `globals.css` design-token contract (7-step type scale,
 * 4-step radius scale, light/dark color-scheme & WCAG contrast floors).
 */
export function checkGlobalsCssContract(cwd = rootDir) {
  const relPath = "apps/desktop/src/renderer/src/styles/globals.css";
  const fullPath = path.join(cwd, relPath);
  if (!existsSync(fullPath)) {
    return [`Missing renderer design token stylesheet: ${relPath}`];
  }
  const css = readFileSync(fullPath, "utf8").replace(/\r\n/g, "\n");
  const problems = [];

  const themeBlock = extractCssScope(css, "@theme {");
  const rootScope = extractCssScope(css, ":root {");
  const darkScope = extractCssScope(css, ':root,\n:root[data-theme="dark"]');
  const lightScope = extractCssScope(css, ':root[data-theme="light"]');

  if (!themeBlock) problems.push(`${relPath}: missing @theme { ... } block`);
  if (!rootScope) problems.push(`${relPath}: missing :root { ... } block`);
  if (!darkScope) {
    problems.push(`${relPath}: missing :root, :root[data-theme="dark"] scope`);
  }
  if (!lightScope) {
    problems.push(`${relPath}: missing :root[data-theme="light"] scope`);
  }
  if (problems.length > 0) return problems;

  const allowedTypePx = [12, 13, 14, 16, 19, 24, 30];
  const remToPx = (remStr) => {
    const m = /^([\d.]+)rem$/.exec(String(remStr ?? "").trim());
    return m ? Math.round(Number(m[1]) * 16 * 1000) / 1000 : Number.NaN;
  };

  // 1) @theme Tailwind text size & line-height pins
  const expectedThemeText = [
    ["xs", 12, 16],
    ["sm", 14, 20],
    ["base", 16, 24],
    ["lg", 19, 26],
    ["xl", 24, 32],
    ["2xl", 30, 36],
  ];
  for (const [step, expectedPx, expectedLhPx] of expectedThemeText) {
    const sizeMatch = themeBlock.match(
      new RegExp(`--text-${escapeRegExp(step)}\\s*:\\s*([\\d.]+rem)\\s*;`),
    );
    if (!sizeMatch) {
      problems.push(`${relPath}: @theme missing --text-${step}`);
    } else {
      const px = remToPx(sizeMatch[1]);
      if (px !== expectedPx) {
        problems.push(
          `${relPath}: @theme --text-${step} is ${px}px (expected ${expectedPx}px)`,
        );
      }
    }
    const lhMatch = themeBlock.match(
      new RegExp(
        `--text-${escapeRegExp(step)}--line-height\\s*:\\s*([\\d.]+rem)\\s*;`,
      ),
    );
    if (!lhMatch) {
      problems.push(`${relPath}: @theme missing --text-${step}--line-height`);
    } else {
      const lhPx = remToPx(lhMatch[1]);
      if (lhPx !== expectedLhPx) {
        problems.push(
          `${relPath}: @theme --text-${step}--line-height is ${lhPx}px (expected ${expectedLhPx}px)`,
        );
      }
    }
  }

  // 2) :root role tokens stay strictly on the 7-step type scale & headings stay monotonic
  const roleMatches = [
    ...rootScope.matchAll(
      /(?:^|\n)\s*(--text-[a-z0-9-]+)\s*:\s*([\d.]+rem)\s*;/g,
    ),
  ];
  const usedPx = new Set();
  for (const [, name, value] of roleMatches) {
    const px = remToPx(value);
    if (!allowedTypePx.includes(px)) {
      problems.push(
        `${relPath}: :root token ${name} = ${px}px is off the 7-step scale (${allowedTypePx.join("/")})`,
      );
    } else {
      usedPx.add(px);
    }
  }
  const sortedUsed = [...usedPx].sort((a, b) => a - b);
  if (
    sortedUsed.length !== allowedTypePx.length ||
    sortedUsed.some((v, idx) => v !== allowedTypePx[idx])
  ) {
    problems.push(
      `${relPath}: :root --text-* tokens must cover all 7 scale steps (${allowedTypePx.join("/")}); found (${sortedUsed.join("/")})`,
    );
  }
  const readRootPx = (name) => {
    const m = rootScope.match(
      new RegExp(
        `(?:^|\\n)\\s*${escapeRegExp(name)}\\s*:\\s*([\\d.]+rem)\\s*;`,
      ),
    );
    return m ? remToPx(m[1]) : Number.NaN;
  };
  const h1 = readRootPx("--text-heading-1");
  const h2 = readRootPx("--text-heading-2");
  const h3 = readRootPx("--text-heading-3");
  const h4 = readRootPx("--text-heading-4");
  if (!(h1 > h2 && h2 > h3 && h3 > h4)) {
    problems.push(
      `${relPath}: heading tokens must stay strictly monotonic (h1=${h1}, h2=${h2}, h3=${h3}, h4=${h4})`,
    );
  }

  // 3) 4-step radius scale (`0.25rem` / `0.375rem` / `0.625rem` + full)
  const allowedRadii = new Set(["0.25rem", "0.375rem", "0.625rem"]);
  const requiredRootRadii = {
    "--radius-small": "0.25rem",
    "--radius-field": "0.375rem",
    "--radius-panel": "0.625rem",
  };
  for (const [tokenName, expectedVal] of Object.entries(requiredRootRadii)) {
    const m = rootScope.match(
      new RegExp(
        `(?:^|\\n)\\s*${escapeRegExp(tokenName)}\\s*:\\s*([\\d.]+rem)\\s*;`,
      ),
    );
    if (!m || m[1] !== expectedVal) {
      problems.push(
        `${relPath}: :root ${tokenName} must be ${expectedVal} (found ${m ? m[1] : "missing"})`,
      );
    }
  }
  for (const [scopeName, scopeText] of [
    ["@theme", themeBlock],
    [":root", rootScope],
  ]) {
    for (const match of scopeText.matchAll(
      /(--radius-[a-z0-9-]+)\s*:\s*([\d.]+rem)\s*;/g,
    )) {
      if (!allowedRadii.has(match[2])) {
        problems.push(
          `${relPath}: ${scopeName} ${match[1]} = ${match[2]} is outside the 4-step radius scale (0.25rem, 0.375rem, 0.625rem, full)`,
        );
      }
    }
  }

  // 4) Palette WCAG contrast floors for light & dark scopes
  if (!/(?:^|\n)\s*color-scheme\s*:\s*dark\s*;/.test(darkScope)) {
    problems.push(`${relPath}: dark scope must declare color-scheme: dark;`);
  }
  if (!/(?:^|\n)\s*color-scheme\s*:\s*light\s*;/.test(lightScope)) {
    problems.push(`${relPath}: light scope must declare color-scheme: light;`);
  }

  const TEXT_SURFACES = [
    "--background",
    "--card",
    "--popover",
    "--surface",
    "--surface-panel",
    "--surface-panel-raised",
    "--surface-well",
    "--secondary",
    "--muted",
    "--accent",
    "--sidebar-bg",
    "--shell-header-bg",
    "--nav-active-surface",
    "--accent-tint",
    "--field",
  ];
  const CONTROL_SURFACES = [
    "--background",
    "--card",
    "--popover",
    "--surface-panel",
    "--surface-panel-raised",
    "--sidebar-bg",
    "--field",
  ];
  const FIELD_SURFACES = [
    "--card",
    "--surface-panel",
    "--surface-panel-raised",
    "--popover",
    "--field",
  ];

  for (const [themeName, scope] of [
    ["light", lightScope],
    ["dark", darkScope],
  ]) {
    const checkFloor = (fgName, surfaces, floor) => {
      const fg = readHexToken(scope, fgName);
      if (!fg) {
        problems.push(
          `${relPath}: ${themeName} theme missing hex token ${fgName}`,
        );
        return;
      }
      for (const bgName of surfaces) {
        const bg = readHexToken(scope, bgName);
        if (!bg) {
          problems.push(
            `${relPath}: ${themeName} theme missing hex token ${bgName}`,
          );
          continue;
        }
        const ratio = hexContrast(fg, bg);
        if (ratio < floor) {
          problems.push(
            `${relPath}: ${themeName} ${fgName} (${fg}) on ${bgName} (${bg}) is ${ratio.toFixed(2)}:1 (< ${floor}:1)`,
          );
        }
      }
    };

    for (const body of [
      "--foreground",
      "--card-foreground",
      "--popover-foreground",
      "--secondary-foreground",
      "--accent-foreground",
      "--nav-active-foreground",
      "--text-headline",
      "--headline-primary",
    ]) {
      checkFloor(body, TEXT_SURFACES, 7);
    }

    for (const secondary of [
      "--foreground-soft",
      "--muted-foreground",
      "--link",
      "--primary",
    ]) {
      checkFloor(secondary, TEXT_SURFACES, 4.5);
    }
    checkFloor("--disabled-foreground", CONTROL_SURFACES, 4.5);

    for (const boundary of [
      "--border-strong",
      "--control-border-hover",
      "--field-border-hover",
      "--field-focus-border",
      "--ring",
      "--nav-active-bar",
      "--row-selected-bar",
    ]) {
      checkFloor(boundary, CONTROL_SURFACES, 3);
    }
    checkFloor("--nav-active-bar", ["--nav-active-surface"], 3);
    checkFloor("--row-selected-bar", ["--surface-strong"], 3);
    checkFloor("--field-border", FIELD_SURFACES, 3);
    checkFloor(
      "--segment-thumb-border",
      ["--segment-track", "--card", "--surface-panel"],
      3,
    );
    checkFloor(
      "--primary-fill-foreground",
      ["--primary-fill", "--primary-fill-hover", "--primary-fill-pressed"],
      4.5,
    );
    checkFloor("--primary-fill", ["--card", "--background"], 3);

    for (const [textTok, surfTok] of [
      ["--success-text", "--success-surface"],
      ["--warning-text", "--warning-surface"],
      ["--info-text", "--info-surface"],
      ["--destructive", "--danger-surface"],
    ]) {
      checkFloor(textTok, [surfTok], 4.5);
    }
  }

  return problems;
}

/**
 * Strips JS/TS comments while preserving line count and string literals so
 * comments describing banned tokens never trigger false-positive lint hits.
 */
function stripJsCommentsPreserveLines(source) {
  if (!source.includes("//") && !source.includes("/*")) {
    return source;
  }
  const parts = [];
  let chunkStart = 0;
  let i = 0;
  const len = source.length;
  while (i < len) {
    const ch = source.charCodeAt(i);
    // Preserve strings and template literals verbatim (" = 34, ' = 39, ` = 96)
    if (ch === 34 || ch === 39 || ch === 96) {
      const quote = ch;
      i += 1;
      while (i < len) {
        const c = source.charCodeAt(i);
        if (c === 92 && i + 1 < len) {
          i += 2;
          continue;
        }
        i += 1;
        if (c === quote) break;
      }
      continue;
    }
    // '/' = 47, '*' = 42
    if (ch === 47 && i + 1 < len) {
      const next = source.charCodeAt(i + 1);
      if (next === 47) {
        if (i > chunkStart) parts.push(source.slice(chunkStart, i));
        const commentStart = i;
        const nl = source.indexOf("\n", i + 2);
        i = nl === -1 ? len : nl;
        parts.push(" ".repeat(i - commentStart));
        chunkStart = i;
        continue;
      }
      if (next === 42) {
        if (i > chunkStart) parts.push(source.slice(chunkStart, i));
        const commentStart = i;
        const close = source.indexOf("*/", i + 2);
        const commentEnd = close === -1 ? len : close + 2;
        const comment = source.slice(commentStart, commentEnd);
        parts.push(comment.replace(/[^\n]/g, " "));
        i = commentEnd;
        chunkStart = i;
        continue;
      }
    }
    i += 1;
  }
  if (chunkStart === 0) return source;
  if (chunkStart < len) parts.push(source.slice(chunkStart));
  return parts.join("");
}

function stripCssCommentsPreserveLines(source) {
  if (!source.includes("/*")) return source;
  return source.replace(/\/\*[\s\S]*?\*\//g, (match) =>
    match.replace(/[^\n]/g, " "),
  );
}

function lineNumberAt(text, index) {
  let line = 1;
  let pos = text.indexOf("\n");
  while (pos !== -1 && pos < index) {
    line += 1;
    pos = text.indexOf("\n", pos + 1);
  }
  return line;
}

/**
 * Finds JSX opening tags for specific control components (handling multiline
 * attributes, nested `{...}` expressions, and quoted strings accurately).
 */
function findJsxOpeningTags(source, tagNames) {
  const tags = [];
  const tagRe = new RegExp(`<(${tagNames.join("|")})(?=[\\s/>])`, "g");
  let match;
  while ((match = tagRe.exec(source)) !== null) {
    const tagName = match[1];
    const start = match.index;
    let i = start + match[0].length;
    let braceDepth = 0;
    let quote = null;
    while (i < source.length) {
      const ch = source[i];
      if (quote) {
        if (ch === "\\") {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
        i += 1;
        continue;
      }
      if (ch === "{") {
        braceDepth += 1;
        i += 1;
        continue;
      }
      if (ch === "}") {
        braceDepth = Math.max(0, braceDepth - 1);
        i += 1;
        continue;
      }
      if (ch === ">" && braceDepth === 0) {
        tags.push({
          tagName,
          start,
          text: source.slice(start, i + 1),
        });
        break;
      }
      i += 1;
    }
  }
  return tags;
}

/**
 * Extracts the `className` attribute expression from a single JSX opening tag.
 */
function extractClassNameAttr(tagText) {
  const m = /\bclassName\s*=\s*/.exec(tagText);
  if (!m) return null;
  let i = m.index + m[0].length;
  const first = tagText[i];
  if (first === '"' || first === "'") {
    const end = tagText.indexOf(first, i + 1);
    return end > i ? tagText.slice(i, end + 1) : null;
  }
  if (first === "{") {
    let depth = 1;
    let j = i + 1;
    let quote = null;
    while (j < tagText.length && depth > 0) {
      const ch = tagText[j];
      if (quote) {
        if (ch === "\\") {
          j += 2;
          continue;
        }
        if (ch === quote) quote = null;
        j += 1;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
        j += 1;
        continue;
      }
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
      j += 1;
    }
    return depth === 0 ? tagText.slice(i, j) : null;
  }
  return null;
}

function listRendererUiFiles(rootDirPath) {
  const rendererSrc = path.join(rootDirPath, "apps/desktop/src/renderer/src");
  if (!existsSync(rendererSrc)) return [];
  const results = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (
        entry === "node_modules" ||
        entry === "__tests__" ||
        entry === "__mocks__" ||
        entry === "test-fixtures"
      ) {
        continue;
      }
      const full = path.join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else if (
        /\.(?:ts|tsx|css)$/.test(entry) &&
        !/\.(?:test|spec)\.(?:ts|tsx|js|jsx)$/.test(entry)
      ) {
        results.push({
          full,
          rel: toPosixPath(path.relative(rootDirPath, full)),
        });
      }
    }
  };
  walk(rendererSrc);
  return results;
}

const COMPACT_WARNING_PILL_FILES = new Set([
  "status-badge.tsx",
  "job-finder-shell.tsx",
  "settings-external-browser-parts.tsx",
]);

const BLOCK_BANNER_LAYOUT_RE =
  /(?:^|[\s"'`])(?:px-[3-9]|py-[2-9]|py-2\.5|p-[3-9]|rounded-\(--radius-(?:panel|field|small)\)|grid|flex-col|border-b|w-full)(?=$|[\s"'`])/;

/**
 * Static renderer UI design rules linter (T3, K1, C1/C2, X1/X2).
 * Excludes `features/live-assistant/` from failing CI
 * (reports off-scale drift there as non-blocking warnings only).
 */
export function checkRendererUiDesignLint(cwd = rootDir) {
  const problems = [];
  const warnings = [];
  const files = listRendererUiFiles(cwd);

  const liveAssistantOffScaleFiles = new Map();

  for (const { full, rel } of files) {
    const raw = readFileSync(full, "utf8").replace(/\r\n/g, "\n");
    const isLiveAssistant = rel.startsWith(
      "apps/desktop/src/renderer/src/features/live-assistant/",
    );

    if (isLiveAssistant) {
      const cleaned = rel.endsWith(".css")
        ? stripCssCommentsPreserveLines(raw)
        : stripJsCommentsPreserveLines(raw);
      const hits = [
        ...cleaned.matchAll(
          /(?<![A-Za-z0-9_-])(?:text|leading)-\[\d[^\]]*\]|\bfont-size\s*:\s*(?:[1-9]|1[01]|15)(?:\.\d+)?px\b/gi,
        ),
      ];
      if (hits.length > 0) {
        liveAssistantOffScaleFiles.set(rel, hits.length);
      }
      continue;
    }

    // Primitive internals under components/ui/** are exempt from caller-side lint
    if (rel.startsWith("apps/desktop/src/renderer/src/components/ui/")) {
      continue;
    }

    if (rel.endsWith(".css")) {
      const cleaned = stripCssCommentsPreserveLines(raw);
      for (const match of cleaned.matchAll(
        /\bfont-size\s*:\s*(?:[1-9]|1[01]|15)(?:\.\d+)?px\b/gi,
      )) {
        const line = lineNumberAt(cleaned, match.index);
        problems.push(
          `${rel}:${line}: [T3] off-scale raw CSS \`${match[0].trim()}\` (use 7-step type tokens from globals.css)`,
        );
      }
      continue;
    }

    const cleaned = stripJsCommentsPreserveLines(raw);

    // 1) T3: raw arbitrary font size `text-[N` or `leading-[N` in Job Finder .tsx
    if (rel.endsWith(".tsx") && cleaned.includes("-[")) {
      for (const match of cleaned.matchAll(
        /(?<![A-Za-z0-9_-])(?:text|leading)-\[\d[^\]]*\]/g,
      )) {
        const line = lineNumberAt(cleaned, match.index);
        problems.push(
          `${rel}:${line}: [T3] raw arbitrary typography utility \`${match[0]}\` (use globals.css 7-step scale tokens)`,
        );
      }
    }

    // 2) K1: banned height-override CSS child hacks (`[&_[data-slot=button].h-8]:h-7`, etc.)
    if (cleaned.includes("data-slot=")) {
      for (const match of cleaned.matchAll(
        /\[&_\[data-slot=(?:button|input|select-trigger|segmented-control)\][^\]]*\]:h-(?:5|7|11)\b/g,
      )) {
        const line = lineNumberAt(cleaned, match.index);
        problems.push(
          `${rel}:${line}: [K1] banned control height-override hack \`${match[0]}\` (pick a named control size tier)`,
        );
      }
    }

    // 3) K1: banned off-tier `h-5`/`h-7`/`h-11` on <Button>, <Input>, <SelectTrigger>, <SegmentedControl>
    if (rel.endsWith(".tsx") && /\bh-(?:5|7|11)\b/.test(cleaned)) {
      const controlTags = findJsxOpeningTags(cleaned, [
        "Button",
        "Input",
        "SelectTrigger",
        "SegmentedControl",
      ]);
      for (const tag of controlTags) {
        const classExpr = extractClassNameAttr(tag.text);
        if (!classExpr) continue;
        // Inspect string literals inside className to avoid matching unrelated JS expressions
        for (const lit of classExpr.matchAll(
          /(["'`])(?:\\.|(?!\1)[\s\S])*?\1/g,
        )) {
          const literalBody = lit[0].slice(1, -1);
          const offTier =
            /(?:^|\s)(?:(?:sm|md|lg|xl|2xl|split|stacked|hover|focus|focus-visible):)?(h-(?:5|7|11))(?=$|\s)/.exec(
              literalBody,
            );
          if (offTier) {
            const line = lineNumberAt(cleaned, tag.start);
            problems.push(
              `${rel}:${line}: [K1] off-tier height \`${offTier[1]}\` on <${tag.tagName}> (pick a named size tier: xs/sm/default/field)`,
            );
          }
        }
      }
    }

    // 4) C1/C2: yellow-on-yellow block banners (`bg-(--warning-surface)` + `text-(--warning-text)`)
    if (
      cleaned.includes("bg-(--warning-surface)") &&
      cleaned.includes("text-(--warning-text)")
    ) {
      const baseName = path.basename(rel);
      const stringMatches = [
        ...cleaned.matchAll(/(["'`])(?:\\.|(?!\1)[\s\S])*?\1/g),
      ];
      for (const m of stringMatches) {
        const text = m[0].slice(1, -1);
        if (
          !text.includes("bg-(--warning-surface)") ||
          !text.includes("text-(--warning-text)")
        ) {
          continue;
        }
        const isCompactPill =
          /\brounded-full\b/.test(text) || /\binline-flex\b/.test(text);
        const isAllowedPillToneMap =
          COMPACT_WARNING_PILL_FILES.has(baseName) &&
          !BLOCK_BANNER_LAYOUT_RE.test(text);
        if (isCompactPill || isAllowedPillToneMap) continue;
        const line = lineNumberAt(cleaned, m.index);
        problems.push(
          `${rel}:${line}: [C1/C2] yellow-on-yellow block banner (\`bg-(--warning-surface)\` + \`text-(--warning-text)\`); use neutral \`--surface-panel\`/\`--surface-well\` + warning dot/accent bar + \`text-foreground\``,
        );
      }
    }

    // 5) C2: multi-line warning-amber body prose (`<p ... text-(--warning-text)>`)
    // Excludes compact `role="alert"` form errors and `text-xs` / `--text-tiny` single-line hints.
    if (rel.endsWith(".tsx") && cleaned.includes("text-(--warning-text)")) {
      const pTags = findJsxOpeningTags(cleaned, ["p"]);
      for (const tag of pTags) {
        if (tag.text.endsWith("/>")) continue;
        const classExpr = extractClassNameAttr(tag.text);
        if (!classExpr || !classExpr.includes("text-(--warning-text)")) {
          continue;
        }
        // Exclude compact role="alert" form errors
        if (
          /\brole\s*=\s*(?:["']alert["']|\{\s*["']alert["']\s*\})/.test(
            tag.text,
          )
        ) {
          continue;
        }
        // Exclude compact small-size / single-line truncated hints
        if (
          /\b(?:text-xs|truncate|whitespace-nowrap)\b/.test(classExpr) ||
          classExpr.includes("text-(length:--text-tiny)")
        ) {
          continue;
        }
        const openEnd = tag.start + tag.text.length;
        const closeIdx = cleaned.indexOf("</p>", openEnd);
        if (closeIdx < 0) continue;
        const innerRaw = cleaned.slice(openEnd, closeIdx);
        // Extract visible static text (removing JSX tags and `{...}` expressions)
        const staticText = innerRaw
          .replace(/<[^>]+>/g, " ")
          .replace(/\{[^}]*\}/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        const hasJsxExpr = /\{[^}]+\}/.test(innerRaw);
        const hasRoleStatus =
          /\brole\s*=\s*(?:["']status["']|\{\s*["']status["']\s*\})/.test(
            tag.text,
          );
        const hasSingleLineIndicator =
          /\bflex\b/.test(classExpr) && /\bitems-center\b/.test(classExpr);
        const hasRelaxedProseLeading = /\bleading-(?:6|7|relaxed|loose)\b/.test(
          classExpr,
        );
        const hasBodyProseSize =
          /\b(?:text-sm|text-base)\b/.test(classExpr) ||
          classExpr.includes("text-(length:--text-item)");

        const isLongLiteralProse = staticText.length >= 80;
        const isRelaxedDynamicProse =
          hasRelaxedProseLeading && (hasJsxExpr || staticText.length >= 80);
        const isUnmarkedBodyAmberParagraph =
          !hasRoleStatus && !hasSingleLineIndicator && hasBodyProseSize;

        if (
          isLongLiteralProse ||
          isRelaxedDynamicProse ||
          isUnmarkedBodyAmberParagraph
        ) {
          const line = lineNumberAt(cleaned, tag.start);
          problems.push(
            `${rel}:${line}: [C2] multi-line warning-amber body prose on \`<p>\` (\`text-(--warning-text)\`); use neutral surface + 2px \`border-(--warning-text)\` accent bar + \`text-foreground\``,
          );
        }
      }
    }
  }

  if (liveAssistantOffScaleFiles.size > 0) {
    const totalHits = [...liveAssistantOffScaleFiles.values()].reduce(
      (sum, count) => sum + count,
      0,
    );
    warnings.push(
      `[X2 info] Live Assistant (owned by Vigan, non-blocking) has ${totalHits} off-scale size reference(s) across ${liveAssistantOffScaleFiles.size} file(s).`,
    );
  }

  return { problems, warnings };
}

/**
 * Full static UI Design Rules gate wired into `pnpm structure:check`,
 * `pnpm verify:quick`, and CI.
 */
export function checkUiDesignRules(cwd = rootDir) {
  const docProblems = checkUiDesignRuleDocHooks(cwd);
  const globalsProblems = checkGlobalsCssContract(cwd);
  const lint = checkRendererUiDesignLint(cwd);
  return {
    problems: [...docProblems, ...globalsProblems, ...lint.problems],
    warnings: lint.warnings,
  };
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

  for (const pinnedId of PINNED_DOGFOOD_INVARIANT_IDS) {
    if (!seen.has(pinnedId)) {
      problems.push(
        `${relPath}: missing pinned permanent invariant "${pinnedId}" (cannot be silently deleted)`,
      );
    }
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

  // Verify shared area registry (`dogfood-areas.mjs`) maps every registered invariant
  // cleanly with zero orphan invariants and zero unknown invariant references.
  const areasRelPath =
    "packages/ai-evals/scripts/isolated-app/dogfood-areas.mjs";
  const areasFullPath = path.join(cwd, areasRelPath);
  if (!existsSync(areasFullPath)) {
    problems.push(`Missing dogfood area registry: ${areasRelPath}`);
    return problems;
  }

  let areasMod;
  try {
    areasMod = await import(
      `${pathToFileURL(areasFullPath).href}?t=${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
  } catch (error) {
    problems.push(
      `Failed to import ${areasRelPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return problems;
  }

  const areas = areasMod.DOGFOOD_AREAS;
  const areaIds = areasMod.DOGFOOD_AREA_IDS;
  if (!Array.isArray(areas) || areas.length !== 13) {
    problems.push(
      `${areasRelPath}: DOGFOOD_AREAS must export all 13 canonical areas (found ${Array.isArray(areas) ? areas.length : 0})`,
    );
  } else {
    const seenAreaIds = new Set();
    const mappedInvariants = new Set();
    for (const area of areas) {
      if (!area?.id || typeof area.id !== "string") {
        problems.push(`${areasRelPath}: area entry missing string id`);
        continue;
      }
      if (seenAreaIds.has(area.id)) {
        problems.push(`${areasRelPath}: duplicate area id "${area.id}"`);
      }
      seenAreaIds.add(area.id);
      if (!Array.isArray(area.invariants) || area.invariants.length === 0) {
        problems.push(
          `${areasRelPath}: area "${area.id}" must declare at least one invariant`,
        );
        continue;
      }
      for (const invId of area.invariants) {
        if (!seen.has(invId)) {
          problems.push(
            `${areasRelPath}: area "${area.id}" references unknown invariant "${invId}"`,
          );
        } else {
          mappedInvariants.add(invId);
        }
      }
    }

    if (
      !Array.isArray(areaIds) ||
      areaIds.length !== areas.length ||
      areaIds.some((id, idx) => id !== areas[idx]?.id)
    ) {
      problems.push(
        `${areasRelPath}: DOGFOOD_AREA_IDS does not match DOGFOOD_AREAS`,
      );
    }

    for (const invId of seen) {
      if (!mappedInvariants.has(invId)) {
        problems.push(
          `${areasRelPath}: orphan invariant "${invId}" from DOGFOOD_INVARIANTS is not mapped to any area in DOGFOOD_AREAS`,
        );
      }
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

  const candidatePaths = [];
  for (const relativePath of trackedFiles) {
    const normalizedPath = toPosixPath(relativePath);
    if (shouldIgnore(normalizedPath)) {
      continue;
    }

    const extension = path.extname(normalizedPath);
    if (!sourceExtensions.has(extension)) {
      continue;
    }
    candidatePaths.push(normalizedPath);
  }

  const rows = [];
  const batchSize = 32;
  for (let i = 0; i < candidatePaths.length; i += batchSize) {
    const batch = candidatePaths.slice(i, i + batchSize);
    const settled = await Promise.all(
      batch.map(async (normalizedPath) => {
        try {
          return {
            path: normalizedPath,
            lines: await countLines(normalizedPath),
          };
        } catch {
          // The worktree can contain deleted tracked files during active refactors.
          // Skip anything that no longer exists instead of failing the whole report.
          return null;
        }
      }),
    );
    for (const row of settled) {
      if (row) rows.push(row);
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

  // The size tables are advisory and run to about 200 lines. They are printed
  // only on request, so a passing check costs a caller a few lines of output
  // and a failing one keeps its reason on screen instead of scrolled away.
  if (process.argv.includes("--report")) {
    console.log("Structure report");
    console.log("");
    console.log(
      `- General source warning threshold: ${budgets.generalWarn} lines`,
    );
    console.log(
      `- Renderer component warning threshold: ${budgets.rendererComponentWarn} lines`,
    );
    console.log(
      `- Package index warning threshold: ${budgets.indexWarn} lines`,
    );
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
  } else {
    console.log(
      `Advisory sizes: ${oversizedFiles.length} source files ≥ ${budgets.generalWarn} lines, ${oversizedIndexes.length} package indexes ≥ ${budgets.indexWarn}, ${oversizedRendererComponents.length} renderer components ≥ ${budgets.rendererComponentWarn}, ${hardFailCandidates.length} files ≥ ${budgets.hardFail}. List them with \`pnpm structure:check --report\`.`,
    );
  }

  const liveAssistantProblems = checkLiveAssistantStructure(rootDir);
  if (liveAssistantProblems.length > 0) {
    console.error("Live Assistant structure FAILED:");
    for (const problem of liveAssistantProblems)
      console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log("Live Assistant structure passed.");

  const jobFinderProblems = checkJobFinderStructure(rootDir);
  if (jobFinderProblems.length > 0) {
    console.error("Job Finder structure FAILED:");
    for (const problem of jobFinderProblems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log("Job Finder structure passed.");

  const docScriptProblems = checkDocumentedPnpmScripts({ cwd: rootDir });
  if (docScriptProblems.length > 0) {
    console.error("Documented pnpm script verification FAILED:");
    for (const problem of docScriptProblems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log("Documented pnpm script verification passed.");

  const uiDesignRules = checkUiDesignRules(rootDir);
  for (const warning of uiDesignRules.warnings) {
    console.log(warning);
  }
  if (uiDesignRules.problems.length > 0) {
    console.error("UI design rules verification FAILED:");
    for (const problem of uiDesignRules.problems)
      console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log("UI design rules verification passed.");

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
