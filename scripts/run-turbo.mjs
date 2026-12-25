import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { missingDependenciesMessage } from "./lib/checkout-ready.mjs";
import {
  pnpmArgumentsFor,
  repositoryPnpmLauncher,
  writePnpmPathShims,
} from "./lib/pnpm-entry.mjs";

const rootDir = path.resolve(import.meta.dirname, "..");
const nodeDir = path.dirname(process.execPath);

function fail(message) {
  console.error(message);
  process.exit(1);
}

// A new worktree has no node_modules; say so instead of letting pnpm fail
// later with `Command "turbo" not found`.
const missingDependencies = missingDependenciesMessage(rootDir);
if (missingDependencies) fail(missingDependencies);

let launcher;
try {
  launcher = repositoryPnpmLauncher(rootDir);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

const turboArguments = process.argv.slice(2);

// One lint or typecheck task holds 1.2 to 2.9 GB and about two cores (measured
// per package on a 16 GB Mac). Turbo starts ten at once by default: about
// 15 GB, which has run a machine out of memory mid-check. Start only as many
// as memory and cores carry. NESTOR_TURBO_CONCURRENCY or an explicit
// --concurrency wins; CI and --parallel runs are left as they are.
function boundedConcurrency() {
  const override = process.env.NESTOR_TURBO_CONCURRENCY?.trim();
  if (override) return override;
  if (process.env.CI) return null;
  const gigabytesPerTask = 5;
  const byMemory = Math.floor(os.totalmem() / (gigabytesPerTask * 1024 ** 3));
  const byCores = Math.floor(os.availableParallelism() / 2);
  return String(Math.max(1, Math.min(byMemory, byCores)));
}

const forwardedSeparator = turboArguments.indexOf("--");
const turboOwnArguments =
  forwardedSeparator === -1
    ? turboArguments
    : turboArguments.slice(0, forwardedSeparator);
const callerSetConcurrency = turboOwnArguments.some(
  (argument) =>
    argument === "--concurrency" ||
    argument.startsWith("--concurrency=") ||
    argument === "--parallel",
);
const concurrency = callerSetConcurrency ? null : boundedConcurrency();
if (concurrency) {
  turboArguments.splice(
    forwardedSeparator === -1 ? turboArguments.length : forwardedSeparator,
    0,
    `--concurrency=${concurrency}`,
  );
}

// Every package's `vitest run` starts one fork per core less one. Under turbo
// that multiplied to about 70 processes on eight cores. Share the cores
// between the packages running at once instead. Vitest's native fork
// variables work without a root config and take precedence over CLI flags.
// Let Vitest derive the minimum from the cap: shrinking the pool while
// non-isolated contracts workers recycle can race Tinypool's teardown.
const vitestForks = {};
const concurrentTasks = Number.parseInt(concurrency ?? "", 10);
if (
  Number.isInteger(concurrentTasks) &&
  concurrentTasks > 0 &&
  !process.env.VITEST_MAX_FORKS &&
  !turboArguments.some((argument) =>
    /^--max(?:Workers|-workers)(?:=|$)/.test(argument),
  )
) {
  const forks = Math.max(
    1,
    Math.floor(os.availableParallelism() / concurrentTasks),
  );
  vitestForks.VITEST_MAX_FORKS = String(forks);
}

const pnpmArguments = ["exec", "turbo", ...turboArguments];
const childArguments = pnpmArgumentsFor(launcher, pnpmArguments);

const pathKey =
  Object.keys(process.env).find((key) => key.toLowerCase() === "path") ??
  "PATH";
const inheritedPath = process.env[pathKey] ?? "";

// Turbo launches package scripts through the package manager discovered on
// PATH. Put a directory that resolves `pnpm` to the exact verified entry
// first, so those child invocations honor the repository-pinned version
// instead of a globally installed pnpm — the same guarantee the Corepack shim
// directory used to provide when Corepack shipped beside Node.js.
let pathPrepend;
if (launcher.kind === "corepack") {
  const corepackShimDir = path.join(
    path.dirname(launcher.corepackEntrypoint),
    "..",
    "shims",
  );
  pathPrepend = [
    fs.existsSync(corepackShimDir) ? corepackShimDir : null,
    nodeDir,
  ];
} else {
  let shimDir;
  try {
    shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "nestor-pnpm-shim-"));
  } catch (error) {
    fail(
      `Unable to create a private pnpm PATH shim directory: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  process.on("exit", () => {
    try {
      fs.rmSync(shimDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of the private temp directory.
    }
  });
  writePnpmPathShims({
    shimDir,
    // A native pnpm has no node entry in front of it.
    nodeExecutable: launcher.argsPrefix.length > 0 ? process.execPath : null,
    entryPoint: launcher.entryPoint,
  });
  pathPrepend = [shimDir, nodeDir];
}

const env = {
  ...process.env,
  ...vitestForks,
  [pathKey]: [...pathPrepend, inheritedPath]
    .filter(Boolean)
    .join(path.delimiter),
};

const result = spawnSync(launcher.command, childArguments, {
  cwd: rootDir,
  env,
  stdio: "inherit",
});

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}

process.exit(result.status ?? 1);
