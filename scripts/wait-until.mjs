#!/usr/bin/env node
// Poll a condition immediately, then back off to the requested interval.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

const help = `node scripts/wait-until.mjs <condition> [options]

Choose one condition
  --pid <pid>                   Wait for a process to exit
  --file <path> --match <regex> Wait for a multiline regex to match
  --sqlite <db> --query <sql>   Wait for a read-only scalar query (Node 24.10+)
      --expect <str>              Match the first value as text
      --min <num> --max <num>     Inclusive bounds, either or both
      --nonzero                   Require a positive number (default)

Options
  --interval-ms <ms>            Maximum interval, at least 50 (default 500)
  --timeout-s <sec>             Time limit in seconds (default 300)
  -h, --help                    Show this help

Exit status 0 on success, 124 on timeout, 2 on invalid arguments or errors.
`;

function parseOptions() {
  const { values } = parseArgs({
    options: {
      pid: { type: "string" },
      file: { type: "string" },
      match: { type: "string" },
      sqlite: { type: "string" },
      query: { type: "string" },
      expect: { type: "string" },
      min: { type: "string" },
      max: { type: "string" },
      nonzero: { type: "boolean" },
      "interval-ms": { type: "string", default: "500" },
      "timeout-s": { type: "string", default: "300" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return values;
  const modes = [values.pid, values.file, values.sqlite];
  if (modes.filter((v) => v !== undefined).length !== 1 || modes.includes("")) {
    throw new Error("Specify exactly one of --pid, --file, or --sqlite.");
  }
  const interval = Number(values["interval-ms"]);
  const timeout = Number(values["timeout-s"]) * 1000;
  if (
    !Number.isFinite(interval) ||
    interval < 50 ||
    !(timeout > 0 && Number.isFinite(timeout))
  ) {
    throw new Error("Expected --interval-ms >= 50 and a positive --timeout-s.");
  }
  if (values.pid !== undefined) {
    const pid = Number(values.pid);
    if (!Number.isInteger(pid) || pid < 1 || pid > 2147483647)
      throw new Error("Invalid PID.");
  }
  if (values.file ? !values.match : values.match !== undefined)
    throw new Error("Use --file and --match together.");
  const bounds = values.min !== undefined || values.max !== undefined;
  const comparisons = [
    bounds,
    values.expect !== undefined,
    values.nonzero,
  ].filter(Boolean).length;
  if (
    values.sqlite
      ? !values.query?.trim()
      : values.query !== undefined || comparisons
  ) {
    throw new Error("Use --query and comparators with --sqlite.");
  }
  if (comparisons > 1)
    throw new Error("Choose --expect, numeric bounds, or --nonzero.");
  for (const bound of [values.min, values.max]) {
    if (
      bound !== undefined &&
      (!bound.trim() || !Number.isFinite(Number(bound)))
    )
      throw new Error("Invalid numeric bound.");
  }
  if (Number(values.min) > Number(values.max))
    throw new Error("--min exceeds --max.");
  return { ...values, interval, timeout, bounds };
}

function hasExited(pid) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code === "ESRCH") return true;
    if (error.code === "EPERM") return false;
    throw error;
  }
  if (process.platform === "win32") return false;
  try {
    return execFileSync("ps", ["-o", "state=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .startsWith("Z");
  } catch {
    // A process that exited between probes will be gone on the next poll.
    return false;
  }
}

async function makeProbe(options) {
  if (options.pid) return () => hasExited(Number(options.pid));
  if (options.file) {
    const regex = new RegExp(options.match, "m");
    return () => {
      try {
        return regex.test(readFileSync(options.file, "utf8"));
      } catch (error) {
        if (error.code === "ENOENT") return false;
        throw error;
      }
    };
  }

  const { DatabaseSync, constants } = await import("node:sqlite");
  if (!DatabaseSync.prototype.setAuthorizer)
    throw new Error("SQLite mode requires Node 24.10+.");
  const allowed = new Set([
    constants.SQLITE_SELECT,
    constants.SQLITE_READ,
    constants.SQLITE_FUNCTION,
    constants.SQLITE_RECURSIVE,
  ]);
  return () => {
    let db;
    try {
      db = new DatabaseSync(options.sqlite, { readOnly: true });
      // A read-only main database alone still allows ATTACH and VACUUM INTO.
      db.setAuthorizer((action) =>
        allowed.has(action) ? constants.SQLITE_OK : constants.SQLITE_DENY,
      );
      const row = db.prepare(options.query).get();
      const value = row && Object.values(row)[0];
      if (value == null) return false;
      if (options.expect !== undefined) return String(value) === options.expect;
      if (typeof value === "string" && !value.trim()) return false;
      const n = Number(value);
      if (!Number.isFinite(n)) return false;
      if (!options.bounds) return n > 0;
      return (
        (options.min === undefined || n >= Number(options.min)) &&
        (options.max === undefined || n <= Number(options.max))
      );
    } catch (error) {
      // The database or schema may still be starting up.
      if (
        (typeof error.errcode === "number" &&
          [5, 6, 14].includes(error.errcode & 0xff)) ||
        error.message.startsWith("no such table:")
      )
        return false;
      throw error;
    } finally {
      db?.close();
    }
  };
}

async function main() {
  const options = parseOptions();
  if (options.help) return process.stdout.write(help);
  const probe = await makeProbe(options);
  const start = performance.now();
  let interval = 50;
  // Always probe after sleeping, including at the deadline.
  for (;;) {
    if (probe()) {
      console.log(
        `Condition met after ${((performance.now() - start) / 1000).toFixed(2)}s`,
      );
      return;
    }
    const remaining = options.timeout - (performance.now() - start);
    if (remaining <= 0) break;
    await delay(Math.min(interval, remaining));
    interval = Math.min(interval * 2, options.interval);
  }
  console.error(`Timed out after ${options["timeout-s"]}s`);
  process.exitCode = 124;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 2;
});
