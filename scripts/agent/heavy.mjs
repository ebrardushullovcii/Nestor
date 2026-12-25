#!/usr/bin/env node
// Run a heavy command (a desktop build, a multi-file test run) so that agents
// working in parallel do not pile onto the machine: wait while it is busy,
// then take the one shared slot, run, and free the slot.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  pnpmArgumentsFor,
  repositoryPnpmLauncher,
} from "../lib/pnpm-entry.mjs";

const usage = `Usage: node scripts/agent/heavy.mjs [--cool] [--max-wait <seconds>] -- <command> [args...]

Runs <command> once the machine has room, and returns its exit code.

  (default)     for builds and multi-file test runs: wait until the 1-minute
                load is under the limit, then take the one slot shared by
                every checkout on this machine. One heavy command runs at a time.
  --cool        for an app session (dogfood, QA launcher): wait for the load
                but do not take the slot, so a long session never blocks builds.
  --max-wait N  give up after N seconds and exit 75 without running the command.

Examples:
  node scripts/agent/heavy.mjs -- pnpm --filter @nestor/desktop build
  node scripts/agent/heavy.mjs -- pnpm exec vitest run packages/db --maxWorkers=2
  node scripts/agent/heavy.mjs --cool -- pnpm dogfood --quick

A slot whose owner has exited is reclaimed. A live owner keeps its slot.

Settings (environment): NESTOR_HEAVY_MAX_LOAD (default 1.25 x cores),
NESTOR_HEAVY_POLL_MS (5000), NESTOR_HEAVY_DIR
(where the slot lives), NESTOR_HEAVY_LOAD (use this load instead of measuring).
`;

const cores = os.availableParallelism?.() ?? os.cpus().length;
const settings = {
  directory:
    process.env.NESTOR_HEAVY_DIR || path.join(os.tmpdir(), "nestor-heavy"),
  maxLoad:
    Number(process.env.NESTOR_HEAVY_MAX_LOAD) || Math.max(4, cores * 1.25),
  pollMs: Number(process.env.NESTOR_HEAVY_POLL_MS) || 5000,
};
const slot = path.join(settings.directory, "slot.lock");
const marker = `owner-${process.pid}-${Date.now()}`;

function say(message) {
  console.error(`[heavy] ${message}`);
}

/** Why the machine is too busy right now, or null when it has room. */
function busyReason() {
  if (process.env.NESTOR_HEAVY_LOAD !== undefined) {
    const load = Number(process.env.NESTOR_HEAVY_LOAD);
    return load >= settings.maxLoad
      ? `the 1-minute load is ${load.toFixed(1)} (limit ${settings.maxLoad})`
      : null;
  }
  const load = os.loadavg()[0];
  if (load >= settings.maxLoad) {
    return `the 1-minute load is ${load.toFixed(1)} (limit ${settings.maxLoad})`;
  }
  if (process.platform === "darwin") {
    const thermal = spawnSync("pmset", ["-g", "therm"], {
      encoding: "utf8",
      timeout: 5000,
    });
    const limit = /CPU_Speed_Limit\s*=\s*(\d+)/u.exec(
      thermal.stdout ?? "",
    )?.[1];
    if (limit !== undefined && Number(limit) < 100) {
      return `macOS is limiting CPU speed to ${limit}% because of heat`;
    }
  }
  return null;
}

// Publish a populated directory atomically. A competing rename can never
// replace a populated slot. Reclaim only the exact marker seen, so two
// waiters cannot remove a new owner's slot. Never persist command arguments.
let holdingSlot = false;
function releaseSlot() {
  if (!holdingSlot) return;
  holdingSlot = false;
  removeMarker(marker);
}

function removeMarker(name) {
  try {
    fs.unlinkSync(path.join(slot, name));
    fs.rmdirSync(slot);
  } catch (error) {
    // Another waiter may already have claimed the now-empty directory.
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
  }
}

function takeSlot() {
  fs.mkdirSync(settings.directory, { recursive: true, mode: 0o700 });
  const claim = fs.mkdtempSync(path.join(settings.directory, "claim-"));
  try {
    fs.writeFileSync(path.join(claim, marker), "");
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fs.renameSync(claim, slot);
        holdingSlot = true;
        return null;
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(error.code))
          throw error;
      }
      let files;
      try {
        files = fs.readdirSync(slot);
        if (!files.length) {
          fs.rmdirSync(slot);
          continue;
        }
      } catch (error) {
        if (["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) continue;
        throw error;
      }
      const match = /^owner-(\d+)-(\d+)$/u.exec(files[0]);
      if (!match || files.length !== 1) return "unrecognized owner in " + slot;
      const pid = Number(match[1]);
      try {
        process.kill(pid, 0);
      } catch (error) {
        if (error.code === "ESRCH") {
          removeMarker(files[0]);
          continue;
        }
        if (error.code !== "EPERM") throw error;
      }
      return "another heavy command holds the slot (pid " + pid + ")";
    }
    return "another heavy command took the slot first";
  } finally {
    if (!holdingSlot) fs.rmSync(claim, { recursive: true, force: true });
  }
}

const argv = process.argv.slice(2);
let cool = false;
let maxWaitSeconds = null;
let command = [];
for (let index = 0; index < argv.length; index += 1) {
  const argument = argv[index];
  if (argument === "--help" || argument === "-h") {
    console.log(usage);
    process.exit(0);
  } else if (argument === "--cool") cool = true;
  else if (argument === "--max-wait") {
    maxWaitSeconds = Number(argv[(index += 1)]);
    if (!(maxWaitSeconds >= 0)) {
      say("--max-wait takes a number of seconds.");
      process.exit(2);
    }
  } else if (argument === "--") {
    command = argv.slice(index + 1);
    break;
  } else if (argument.startsWith("--")) {
    say(`unknown option ${argument}. Run with --help.`);
    process.exit(2);
  } else {
    command = argv.slice(index);
    break;
  }
}
if (command.length === 0) {
  console.error(usage);
  process.exit(2);
}

const commandText = path.basename(command[0]);
const deadline =
  maxWaitSeconds === null ? Infinity : Date.now() + maxWaitSeconds * 1000;
let child = null;
let stopping = false;

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    stopping = true;
    if (child) child.kill(signal);
    else {
      releaseSlot();
      process.exit(128 + os.constants.signals[signal]);
    }
  });
}
process.on("exit", releaseSlot);

let lastReason = null;
for (;;) {
  const reason = busyReason() ?? (cool ? null : takeSlot());
  if (reason === null) break;
  if (reason !== lastReason) say(`waiting: ${reason}.`);
  lastReason = reason;
  if (Date.now() >= deadline) {
    say(
      `gave up after ${maxWaitSeconds}s: ${reason}. The command was not run.`,
    );
    process.exit(75);
  }
  await new Promise((resolve) =>
    setTimeout(resolve, Math.min(settings.pollMs, deadline - Date.now())),
  );
  if (stopping) process.exit(130);
}

say(`${cool ? "running without the slot" : "slot taken"}: ${commandText}`);
// Node cannot spawn pnpm.cmd directly on Windows. Resolve the same pinned
// command as run-turbo without sending the user's arguments through a shell.
if (command[0] === "pnpm") {
  try {
    const launcher = repositoryPnpmLauncher(
      path.resolve(import.meta.dirname, "../.."),
    );
    command = [
      launcher.command,
      ...pnpmArgumentsFor(launcher, command.slice(1)),
    ];
  } catch (error) {
    say(error.message);
    process.exit(1);
  }
}
child = spawn(command[0], command.slice(1), { stdio: "inherit" });
child.on("error", (error) => {
  releaseSlot();
  say(
    error.code === "ENOENT"
      ? `cannot run "${command[0]}": command not found.`
      : `cannot run "${command[0]}": ${error.message}`,
  );
  process.exit(127);
});
child.on("close", (code, signal) => {
  releaseSlot();
  process.exit(
    signal ? 128 + (os.constants.signals[signal] ?? 0) : (code ?? 1),
  );
});
