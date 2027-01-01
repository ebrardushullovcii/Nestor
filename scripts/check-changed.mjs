// pnpm verify:changed — the edit-loop check for what this branch touched.
//
// Combines the code checks from docs/TESTING.md in one command:
// the two repo checks, an incremental typecheck of each touched package and
// the packages that depend on it, lint of the changed files only, the changed
// test files, and `pnpm test:core` when a core safety area changed. A passing
// step prints one line; a failing step prints its own output.
//
// It is an edit-loop check. CI still runs full lint, typecheck and tests, and
// AGENTS.md `## Ready` still needs `pnpm dogfood`.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { parseArgs } from "node:util";

const rootDir = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(rootDir, "package.json"));

const LINT_EXTENSIONS = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;
const TYPED_FILE = /\.(?:ts|tsx|mts|cts|json)$/;
// A change to one of these can move types in every package.
const REPO_WIDE_TYPE_INPUTS = new Set(["tsconfig.base.json", "pnpm-lock.yaml"]);
// docs/TESTING.md: contracts, DB, vault or preload IPC run `pnpm test:core`.
// The rest are the other files that suite covers.
const CORE_AREA_PREFIXES = [
  "packages/contracts/src/",
  "packages/db/src/",
  "apps/desktop/src/preload/",
  "apps/desktop/src/main/services/ai-credentials-vault",
  "apps/desktop/src/main/services/browser/passwords/password-vault",
  "packages/core/src/url-sanitization",
  "packages/browser-agent/src/apply/tools/task-local-credentials",
  "scripts/check-structure",
  "apps/desktop/scripts/install-desktop",
  "packages/ai-evals/scripts/isolated-app/owned-processes",
];
const RENDERER_PREFIX = "apps/desktop/src/renderer/";
const LINT_CHUNK = 120;

const HELP = `pnpm verify:changed [options]

Checks only what changed: repo checks, incremental typecheck of touched
packages and their dependents, lint of changed files, changed test files, and
the core safety tests when a core area changed.

  --base <ref>       compare against <ref> (default: where this branch left
                     origin/main, so the whole branch plus uncommitted work;
                     use --base HEAD for uncommitted work only)
  --no-dependents    typecheck touched packages only, not what depends on them
  --no-lint          skip lint of changed files
  --no-tests         skip changed test files and the core safety tests
  --jobs <n>         steps to run at once (default 2; a first typecheck of the
                     desktop app alone takes about 3 GB of memory)
  --list             print what would run, then stop
`;

function parseOptions() {
  const { values } = parseArgs({
    options: {
      base: { type: "string" },
      "no-dependents": { type: "boolean" },
      "no-lint": { type: "boolean" },
      "no-tests": { type: "boolean" },
      jobs: { type: "string", default: "2" },
      list: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    process.stdout.write(HELP);
    process.exit(0);
  }
  const options = {
    base: values.base,
    dependents: !values["no-dependents"],
    lint: !values["no-lint"],
    tests: !values["no-tests"],
    jobs: Number(values.jobs),
    list: values.list,
  };
  if (options.base === "" || options.base?.startsWith("-")) {
    console.error("--base needs a commit or ref.");
    process.exit(2);
  }
  if (!Number.isInteger(options.jobs) || options.jobs < 1) {
    console.error("--jobs needs a whole number of 1 or more.");
    process.exit(2);
  }
  return options;
}

function git(args) {
  return execFileSync("git", args, {
    cwd: rootDir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

function tryGit(args) {
  try {
    return git(args).trim();
  } catch {
    return null;
  }
}

function resolveBase(requested) {
  if (requested) {
    const ref = tryGit([
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${requested}^{commit}`,
    ]);
    if (!ref) {
      console.error(`--base ${requested} is not a commit in this repository.`);
      process.exit(2);
    }
    return { ref, label: requested };
  }
  const mergeBase = tryGit(["merge-base", "origin/main", "HEAD"]);
  if (mergeBase) {
    return {
      ref: mergeBase,
      label: `${mergeBase.slice(0, 9)} (where this branch left origin/main)`,
    };
  }
  console.error(
    "Cannot find a merge base with origin/main. Fetch it or specify --base <ref>.",
  );
  process.exit(2);
}

function splitZ(output) {
  return output.split("\0").filter(Boolean);
}

// Every path the branch touched (deleted and renamed-away ones included, so
// their package is still typechecked), and the ones that still exist.
function changedFiles(baseRef) {
  const touched = new Set(
    splitZ(git(["diff", "--no-renames", "--name-only", "-z", baseRef, "--"])),
  );
  for (const file of splitZ(
    git(["ls-files", "--others", "--exclude-standard", "-z"]),
  )) {
    touched.add(file);
  }
  const all = [...touched].sort();
  return {
    all,
    existing: all.filter((file) => fs.existsSync(path.join(rootDir, file))),
  };
}

function readWorkspace() {
  const packages = [];
  for (const group of ["apps", "packages"]) {
    const groupDir = path.join(rootDir, group);
    if (!fs.existsSync(groupDir)) continue;
    for (const entry of fs.readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = path.join(groupDir, entry.name, "package.json");
      if (!fs.existsSync(manifestPath)) continue;
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      packages.push({
        name: manifest.name,
        dir: `${group}/${entry.name}`,
        scripts: manifest.scripts ?? {},
        dependsOn: Object.keys({
          ...manifest.dependencies,
          ...manifest.devDependencies,
          ...manifest.peerDependencies,
          ...manifest.optionalDependencies,
        }),
      });
    }
  }
  const names = new Set(packages.map((pkg) => pkg.name));
  for (const pkg of packages) {
    pkg.dependsOn = pkg.dependsOn.filter((name) => names.has(name));
  }
  return packages;
}

function withDependents(packages, touchedNames) {
  const selected = new Set(touchedNames);
  let grew = true;
  while (grew) {
    grew = false;
    for (const pkg of packages) {
      if (selected.has(pkg.name)) continue;
      if (pkg.dependsOn.some((name) => selected.has(name))) {
        selected.add(pkg.name);
        grew = true;
      }
    }
  }
  return selected;
}

function childEnv(cwd) {
  const pathKey =
    Object.keys(process.env).find((key) => key.toLowerCase() === "path") ??
    "PATH";
  return {
    ...process.env,
    // One step's colour codes and progress bars are noise in a captured log.
    NO_COLOR: "1",
    [pathKey]: [
      path.join(cwd, "node_modules", ".bin"),
      path.join(rootDir, "node_modules", ".bin"),
      path.dirname(process.execPath),
      process.env[pathKey] ?? "",
    ].join(path.delimiter),
  };
}

function run({ command, args, cwd, shell }) {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, args ?? [], {
      cwd,
      env: childEnv(cwd),
      shell: shell ?? false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    child.on("error", (error) => {
      resolve({
        ok: false,
        seconds: (Date.now() - started) / 1000,
        output: error.message,
      });
    });
    child.on("close", (code) => {
      resolve({
        ok: code === 0,
        seconds: (Date.now() - started) / 1000,
        output: Buffer.concat(chunks).toString("utf8").trim(),
      });
    });
  });
}

// A package script is run the way pnpm runs it: its own string, in a shell, in
// the package folder, with the local bin folders on PATH. The script stays the
// one place that says how a package is checked.
function scriptStep(label, script, cwd) {
  return { label, start: () => run({ command: script, cwd, shell: true }) };
}

function nodeStep(label, args) {
  return {
    label,
    start: () => run({ command: process.execPath, args, cwd: rootDir }),
  };
}

function coreTestFiles(rootScripts) {
  return new Set(
    (rootScripts["test:core"] ?? "")
      .split(/\s+/)
      .filter((token) => /\.test\.[cm]?[jt]sx?$/.test(token)),
  );
}

function buildPlan(options) {
  const base = resolveBase(options.base);
  const { all, existing } = changedFiles(base.ref);
  const packages = readWorkspace();
  const rootScripts = JSON.parse(
    fs.readFileSync(path.join(rootDir, "package.json"), "utf8"),
  ).scripts;
  const owner = (file) =>
    packages.find((pkg) => file.startsWith(`${pkg.dir}/`)) ?? null;

  // In the order they start: the quick repo checks, then typechecks, then
  // lint and tests.
  const steps = [];
  const notes = [];

  if (all.length > 0) {
    steps.push(
      nodeStep("structure:check", [
        "scripts/check-structure.mjs",
        "--base",
        base.ref,
      ]),
      nodeStep("source-generic:check", [
        "scripts/check-source-generic-discovery.mjs",
      ]),
    );
  }

  const repoWide = all.some((file) => {
    if (REPO_WIDE_TYPE_INPUTS.has(file)) return true;
    if (!/^(?:apps|packages)\/[^/]+\/package\.json$/.test(file)) return false;
    // The current graph loses consumers of a removed or renamed package.
    // Compare identities only for changed manifests, including untracked ones.
    const current = owner(file);
    if (!current?.name) return true;
    const previous = tryGit(["show", `${base.ref}:${file}`]);
    return !previous || JSON.parse(previous).name !== current.name;
  });
  const touched = new Set();
  for (const file of all) {
    const pkg = owner(file);
    if (pkg && TYPED_FILE.test(file)) touched.add(pkg.name);
  }
  let selected;
  if (repoWide) {
    selected = new Set(packages.map((pkg) => pkg.name));
  } else if (options.dependents) {
    selected = withDependents(packages, touched);
  } else {
    selected = touched;
  }
  // Touched packages first, so the likeliest failure is reported first.
  const ordered = packages
    .filter((pkg) => selected.has(pkg.name) && pkg.scripts.typecheck)
    .sort(
      (left, right) =>
        Number(touched.has(right.name)) - Number(touched.has(left.name)) ||
        left.dependsOn.length - right.dependsOn.length,
    );
  for (const pkg of ordered) {
    const why = touched.has(pkg.name)
      ? "changed"
      : repoWide
        ? "repo-wide change"
        : "depends on a change";
    steps.push(
      scriptStep(
        `typecheck ${pkg.name} (${why})`,
        pkg.scripts.typecheck,
        path.join(rootDir, pkg.dir),
      ),
    );
  }
  if (!options.dependents && !repoWide && touched.size > 0) {
    notes.push(
      "Dependents were not typechecked (--no-dependents). CI checks them.",
    );
  }

  if (options.lint) {
    // Package lint scopes, plus root tools covered by the ESLint config.
    const lintable = existing.filter((file) => {
      if (file === "apps/desktop/electron.vite.config.ts") return true;
      if (
        /^scripts\/.*\.[cm]?js$/.test(file) ||
        /^scripts\/lib\/.*\.ts$/.test(file)
      )
        return true;
      const pkg = owner(file);
      return (
        pkg !== null &&
        file.startsWith(`${pkg.dir}/src/`) &&
        LINT_EXTENSIONS.test(file)
      );
    });
    const eslintBin = path.join(
      path.dirname(require.resolve("eslint/package.json")),
      "bin",
      "eslint.js",
    );
    for (let i = 0; i < lintable.length; i += LINT_CHUNK) {
      const chunk = lintable.slice(i, i + LINT_CHUNK);
      steps.push(
        nodeStep(`lint ${chunk.length} changed file(s)`, [
          eslintBin,
          "--max-warnings",
          "0",
          "--",
          ...chunk,
        ]),
      );
    }
  }

  if (options.tests) {
    const coreTouched = all.some((file) =>
      CORE_AREA_PREFIXES.some((prefix) => file.startsWith(prefix)),
    );
    const inCore = coreTouched ? coreTestFiles(rootScripts) : new Set();
    const vitestFiles = existing.filter(
      (file) => /\.test\.(?:tsx|[cm]?ts)$/.test(file) && !inCore.has(file),
    );
    const nodeTestFiles = existing.filter(
      (file) => /\.test\.[cm]?js$/.test(file) && !inCore.has(file),
    );
    if (coreTouched) {
      if (!rootScripts["test:core"])
        throw new Error("Missing test:core script.");
      steps.push(
        scriptStep(
          "test:core (a core safety area changed)",
          rootScripts["test:core"],
          rootDir,
        ),
      );
    }
    if (vitestFiles.length > 0) {
      steps.push(
        nodeStep(`vitest ${vitestFiles.length} changed test file(s)`, [
          path.join(
            path.dirname(require.resolve("vitest/package.json")),
            "vitest.mjs",
          ),
          "run",
          "--maxWorkers=2",
          ...vitestFiles.map((file) =>
            path.resolve(rootDir, file).replaceAll("\\", "/"),
          ),
        ]),
      );
    }
    if (nodeTestFiles.length > 0) {
      steps.push(
        nodeStep(`node --test ${nodeTestFiles.length} changed test file(s)`, [
          "--test",
          ...nodeTestFiles.map((file) => path.resolve(rootDir, file)),
        ]),
      );
    }
  }

  if (all.some((file) => file.startsWith(RENDERER_PREFIX))) {
    notes.push(
      "Renderer UI changed: docs/UI_DESIGN_RULES.md applies. Build once, then run `pnpm dogfood --area <areas>`.",
    );
  }

  return { base, changedCount: all.length, steps, notes };
}

function report(step, result) {
  const mark = result.ok ? "ok  " : "FAIL";
  console.log(`${mark} ${step.label}  ${result.seconds.toFixed(1)}s`);
  if (!result.ok && result.output) {
    console.log(
      result.output
        .split(/\r?\n/)
        .map((line) => `     ${line}`)
        .join("\n"),
    );
  }
}

async function runPool(steps, jobs, results) {
  let next = 0;
  async function worker() {
    while (next < steps.length) {
      const step = steps[next];
      next += 1;
      const result = await step.start();
      report(step, result);
      results.push(result);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(jobs, steps.length) }, () => worker()),
  );
}

async function main() {
  const options = parseOptions();
  const started = Date.now();
  const plan = buildPlan(options);
  const { steps } = plan;

  console.log(
    `verify:changed: ${plan.changedCount} changed file(s) since ${plan.base.label}`,
  );
  if (steps.length === 0) {
    console.log("Nothing to check.");
    return;
  }
  if (options.list) {
    for (const step of steps) console.log(`  ${step.label}`);
    for (const note of plan.notes) console.log(`note: ${note}`);
    return;
  }

  const results = [];
  await runPool(steps, options.jobs, results);

  for (const note of plan.notes) console.log(`note: ${note}`);
  const failed = results.filter((result) => !result.ok).length;
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `verify:changed: ${results.length - failed} passed, ${failed} failed in ${seconds}s`,
  );
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 2;
});
