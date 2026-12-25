#!/usr/bin/env node
// Agent-workflow evals: each case replays a failure that coding agents really
// hit in this repo (see README.md for the counts) and passes only when the
// repo's own tools, messages or instructions now prevent or explain it.
//
// Free and local by design: no dependencies (runs before `pnpm install`), no
// network, no model calls. Cases run one at a time so the suite adds almost
// no load to a busy machine.
//
//   node scripts/agent-evals/run.mjs            run everything
//   node scripts/agent-evals/run.mjs --case db  only cases whose id starts with "db"
//   node scripts/agent-evals/run.mjs --list     list cases without running them
//   node scripts/agent-evals/run.mjs --json out.json   also write the scoreboard

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const here = import.meta.dirname;
const repoRoot = path.resolve(here, "..", "..");

function parseArguments(argv) {
  const options = { caseFilter: null, json: null, list: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--list") options.list = true;
    else if (argument === "--case" || argument === "--json") {
      const value = argv[++index];
      if (!value || value.startsWith("--")) {
        console.error(`Missing value for ${argument}`);
        process.exit(2);
      }
      options[argument === "--case" ? "caseFilter" : "json"] = value;
    } else if (argument === "--help" || argument === "-h") {
      console.log(
        "Usage: node scripts/agent-evals/run.mjs [--case <id-prefix>] [--list] [--json <file>]",
      );
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${argument}`);
      process.exit(2);
    }
  }
  return options;
}

async function loadCases() {
  const directory = path.join(here, "cases");
  const files = fs
    .readdirSync(directory)
    .filter((name) => name.endsWith(".mjs"))
    .sort();
  const cases = [];
  for (const file of files) {
    const module = await import(pathToFileURL(path.join(directory, file)).href);
    for (const entry of module.default) cases.push({ ...entry, file });
  }
  const seen = new Set();
  for (const entry of cases) {
    if (seen.has(entry.id)) throw new Error(`Duplicate case id: ${entry.id}`);
    seen.add(entry.id);
  }
  return cases;
}

function makeContext(scratchRoot) {
  let counter = 0;
  return {
    repoRoot,
    node: process.execPath,
    platform: process.platform,
    /** A fresh empty directory that is removed when the run ends. */
    tmp(label = "work") {
      counter += 1;
      const directory = path.join(scratchRoot, `${counter}-${label}`);
      fs.mkdirSync(directory, { recursive: true });
      return directory;
    },
    /** Runs one child process to completion; never throws on a non-zero exit. */
    run(command, args = [], options = {}) {
      const result = spawnSync(command, args, {
        cwd: options.cwd ?? repoRoot,
        env: options.env ?? process.env,
        input: options.input,
        encoding: "utf8",
        timeout: options.timeoutMs ?? 30_000,
        windowsHide: true,
      });
      return {
        status: result.status,
        signal: result.signal,
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
        output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
        error: result.error ?? null,
      };
    },
    /** Path of a repo tool, or a failure that names the missing tool. */
    tool(relativePath) {
      const absolute = path.join(repoRoot, relativePath);
      if (!fs.existsSync(absolute)) {
        throw new Error(`${relativePath} does not exist in this checkout`);
      }
      return absolute;
    },
  };
}

function firstLine(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n").find((line) => line.trim() !== "") ?? message;
}

const options = parseArguments(process.argv.slice(2));
const allCases = await loadCases();
const selected = allCases.filter(
  (entry) => !options.caseFilter || entry.id.startsWith(options.caseFilter),
);

if (selected.length === 0) {
  console.error("No matching eval cases.");
  process.exit(2);
}

if (options.list) {
  for (const entry of selected) console.log(`${entry.id}\t${entry.title}`);
  process.exit(0);
}

const scratchRoot = fs.mkdtempSync(
  path.join(os.tmpdir(), "nestor-agent-evals-"),
);
const context = makeContext(scratchRoot);
const results = [];
try {
  for (const entry of selected) {
    const base = {
      id: entry.id,
      mode: entry.mode,
      title: entry.title,
      kind: entry.kind ?? "fix",
    };
    if (entry.platforms && !entry.platforms.includes(process.platform)) {
      results.push({
        ...base,
        status: "skip",
        detail: `not run on ${process.platform}`,
      });
      continue;
    }
    const startedAt = Date.now();
    try {
      await entry.run(context);
      results.push({ ...base, status: "pass", ms: Date.now() - startedAt });
    } catch (error) {
      results.push({
        ...base,
        status: "fail",
        ms: Date.now() - startedAt,
        detail: firstLine(error),
      });
    }
  }
} finally {
  fs.rmSync(scratchRoot, { recursive: true, force: true });
}

const width = Math.max(...results.map((result) => result.id.length), 4);
for (const result of results) {
  const label = result.status.toUpperCase().padEnd(4);
  console.log(`${label}  ${result.id.padEnd(width)}  ${result.title}`);
  if (result.status !== "pass" && result.detail) {
    console.log(
      `      ${" ".repeat(width)}  -> ${result.detail.slice(0, 220)}`,
    );
  }
}

const scored = results.filter((result) => result.status !== "skip");
const passed = scored.filter((result) => result.status === "pass");
const skipped = results.length - scored.length;
const modes = [...new Set(scored.map((result) => result.mode))];
const modesPassing = modes.filter((mode) =>
  scored
    .filter((result) => result.mode === mode)
    .every((result) => result.status === "pass"),
);

const rubricsPath = path.join(here, "rubrics", "live-graded.json");
const rubrics = fs.existsSync(rubricsPath)
  ? JSON.parse(fs.readFileSync(rubricsPath, "utf8")).rubrics
  : [];

console.log("");
console.log(
  `Score: ${passed.length}/${scored.length} cases pass` +
    (skipped ? ` (${skipped} skipped on this platform)` : "") +
    `; all executed cases passed in ${modesPassing.length}/${modes.length} categories.`,
);
if (rubrics.length > 0) {
  console.log(
    `Unscored: ${rubrics.length} live review rubrics (rubrics/live-graded.json). Tooling scores do not establish app readiness.`,
  );
}

if (options.json) {
  const scoreboard = {
    passed: passed.length,
    total: scored.length,
    skipped,
    modesPassing: modesPassing.length,
    modes: modes.length,
    platform: process.platform,
    node: process.version,
    results,
  };
  fs.writeFileSync(options.json, `${JSON.stringify(scoreboard, null, 2)}\n`);
}

process.exit(scored.length > 0 && passed.length === scored.length ? 0 : 1);
