#!/usr/bin/env node
// Tells a coding agent whether this checkout and machine can run the repo's
// checks, and turns the output of a failed command into its known cause.
// No dependencies, so it runs in a new worktree before `pnpm install`.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  dependenciesInstalled,
  installCommand,
} from "../lib/checkout-ready.mjs";
import { repositoryPnpmLauncher } from "../lib/pnpm-entry.mjs";
import { explain } from "./lib/traps.mjs";

const usage = `Usage: node scripts/agent/doctor.mjs [--json]
       <failed command> 2>&1 | node scripts/agent/doctor.mjs explain [--json]

With no command: checks this checkout and machine (dependencies installed,
pnpm usable by the launchers, Node version, desktop build, machine load) and
prints the fix for anything that would stop a check. Exits 1 when something
would.

explain: reads a failed command's output on stdin and names the known cause
and the fix that works in this repo: a missing install, PIL or ImageMagick, a
guessed database column, an unquoted zsh glob, and others. It stays silent
about red tests, type errors and lint errors, which are the code's to fix.
`;

const rootDir = path.resolve(import.meta.dirname, "..", "..");

function checkNode() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  const ok = major > 24 || (major === 24 && minor >= 10);
  return {
    id: "node",
    blocks: true,
    ok,
    detail: `Node ${process.versions.node}`,
    fix: ok
      ? null
      : "Use Node 24.10+ for read-only SQLite authorization in the agent tools.",
  };
}

function checkDependencies() {
  const ok = dependenciesInstalled(rootDir);
  return {
    id: "dependencies",
    blocks: true,
    ok,
    detail: ok
      ? "node_modules is installed"
      : "no node_modules: new worktrees start without an install",
    fix: ok
      ? null
      : `${installCommand}   (from ${rootDir}; do not symlink another checkout's node_modules)`,
  };
}

function checkPnpm() {
  try {
    const launcher = repositoryPnpmLauncher(rootDir);
    const how =
      launcher.kind === "corepack"
        ? "through Corepack"
        : launcher.argsPrefix.length === 0
          ? "native executable"
          : "script";
    return {
      id: "pnpm",
      blocks: true,
      ok: true,
      detail: `pnpm ${launcher.pinnedVersion} (${how})`,
      fix: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      id: "pnpm",
      blocks: true,
      ok: false,
      detail: message.split(/(?<=[.;]) /u)[0],
      fix: "Activate the pnpm version pinned in package.json, then rerun this check.",
    };
  }
}

function checkDesktopBuild() {
  const ok = fs.existsSync(
    path.join(rootDir, "apps", "desktop", "out", "main", "index.cjs"),
  );
  return {
    id: "desktop-build",
    blocks: false,
    ok,
    detail: ok
      ? "the desktop app is built"
      : "the desktop app is not built (only needed to run the app)",
    fix: ok
      ? null
      : "node scripts/agent/heavy.mjs -- pnpm --filter @nestor/desktop build",
  };
}

function checkLoad() {
  if (process.platform === "win32") {
    return {
      id: "load",
      blocks: false,
      ok: false,
      detail: "1-minute load not measured on Windows",
      fix: null,
    };
  }
  const cores = os.availableParallelism?.() ?? os.cpus().length;
  const limit = Math.max(4, cores * 1.25);
  const load = os.loadavg()[0];
  const ok = load < limit;
  return {
    id: "load",
    blocks: false,
    ok,
    detail: `1-minute load ${load.toFixed(1)} on ${cores} cores`,
    fix: ok
      ? null
      : "The machine is busy. Hold builds and test runs, or start them with `node scripts/agent/heavy.mjs -- <command>`, which waits.",
  };
}

function checkFfmpeg() {
  const result = spawnSync("ffmpeg", ["-version"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  if (result.error?.code === "ENOENT") return null; // Not installed: nothing to say.
  const ok = result.status === 0;
  return {
    id: "ffmpeg",
    blocks: false,
    ok,
    detail: ok
      ? "ffmpeg runs"
      : `ffmpeg is installed but does not start: ${(result.stderr ?? "").trim().split("\n")[0].slice(0, 140)}`,
    fix: ok
      ? null
      : "Frames cannot be cut from clips until it is repaired (try `brew reinstall ffmpeg`). Ask the owner before changing Homebrew.",
  };
}

const tips = [
  "Screenshots: `node scripts/agent/img.mjs` (size, pixel, crop, contrast, diff).",
  "Databases: `node scripts/agent/db.mjs <file> --schema [table]` before the first query; it is read-only.",
  "Builds and multi-file test runs: `node scripts/agent/heavy.mjs -- <command>` so parallel agents take turns.",
  "In zsh, quote globs (`rg -g '*.ts'`, `--include='*.ts'`).",
];

function runChecks(json) {
  const checks = [
    checkNode(),
    checkDependencies(),
    checkPnpm(),
    checkDesktopBuild(),
    checkLoad(),
    checkFfmpeg(),
  ].filter(Boolean);
  const blocked = checks.some((check) => check.blocks && !check.ok);
  if (json) {
    console.log(
      JSON.stringify({ root: rootDir, ready: !blocked, checks, tips }, null, 2),
    );
  } else {
    for (const check of checks) {
      const mark = check.ok ? "ok  " : check.blocks ? "STOP" : "note";
      console.log(`${mark}  ${check.detail}`);
      if (check.fix) console.log(`      fix: ${check.fix}`);
    }
    console.log(
      blocked
        ? "\nNot ready: fix the STOP lines above first."
        : "\nReady for the edit loop (typecheck the touched package; docs/TESTING.md maps changes to checks).",
    );
    console.log(`\n${tips.map((tip) => `- ${tip}`).join("\n")}`);
  }
  process.exit(blocked ? 1 : 0);
}

function runExplain(json) {
  if (process.stdin.isTTY) {
    console.error(usage);
    process.exit(2);
  }
  const matches = explain(fs.readFileSync(0, "utf8"));
  if (json) {
    console.log(JSON.stringify({ matches }, null, 2));
  } else if (matches.length === 0) {
    console.log(
      "No known environment trap in this output. A red test, a type error or a lint error is the code's to fix, not the checkout's.",
    );
  } else {
    for (const match of matches)
      console.log(`Cause: ${match.title}\nFix:   ${match.fix}\n`);
  }
  process.exit(0);
}

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(usage);
  process.exit(0);
}
const json = argv.includes("--json");
const unknown = argv.filter(
  (argument) => !["--json", "explain"].includes(argument),
);
if (unknown.length > 0) {
  console.error(`doctor: unknown argument ${unknown[0]}. Run with --help.`);
  process.exit(2);
}
if (argv.includes("explain")) runExplain(json);
else runChecks(json);
