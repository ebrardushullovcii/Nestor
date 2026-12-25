// Failure mode: builds, test runs and app launches from several agents at
// once push the owner's machines to load 30-60. Sessions leaned on a `heavy`
// wrapper that lived in the campaign folder outside the repo (305 calls in 63
// threads); it is gone from disk today, and unbounded runs are the default.
// These cases define the in-repo replacement.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const mode = "machine-load";

function environment(slotDirectory, extra = {}) {
  return {
    ...process.env,
    NESTOR_HEAVY_DIR: slotDirectory,
    NESTOR_HEAVY_LOAD: "0",
    NESTOR_HEAVY_MAX_LOAD: "10",
    NESTOR_HEAVY_POLL_MS: "40",
    ...extra,
  };
}

function start(context, args, env) {
  const tool = context.tool("scripts/agent/heavy.mjs");
  return new Promise((resolve) => {
    const child = spawn(context.node, [tool, ...args], { env });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, output, wrapper: child.pid });
    });
  });
}

export default [
  {
    id: "heavy.passes-result-through",
    mode,
    title:
      "a wrapped command keeps its output and exit code, and frees the slot",
    async run(context) {
      const slot = context.tmp("slot");
      const result = await start(
        context,
        ["--", context.node, "-e", "console.log('built'); process.exit(7)"],
        environment(slot),
      );
      assert.equal(result.status, 7, result.output.trim().slice(0, 200));
      assert.match(result.output, /built/u);
      assert.deepEqual(fs.readdirSync(slot), [], "the slot must be released");
    },
  },
  {
    id: "heavy.one-at-a-time",
    mode,
    title: "two heavy commands started together never overlap",
    async run(context) {
      const slot = context.tmp("slot");
      const log = path.join(context.tmp("log"), "order.txt");
      const job = (name) =>
        start(
          context,
          [
            "--",
            context.node,
            "-e",
            `const fs=require("node:fs");fs.appendFileSync(${JSON.stringify(log)},"start ${name}\\n");setTimeout(()=>{fs.appendFileSync(${JSON.stringify(log)},"end ${name}\\n")},350)`,
          ],
          environment(slot),
        );
      const results = await Promise.all([job("a"), job("b"), job("c")]);
      assert.deepEqual(
        results.map((result) => result.status),
        [0, 0, 0],
      );
      const lines = fs.readFileSync(log, "utf8").trim().split("\n");
      assert.equal(lines.length, 6);
      for (let index = 0; index < lines.length; index += 2) {
        const name = lines[index].split(" ")[1];
        assert.deepEqual(
          [lines[index], lines[index + 1]],
          [`start ${name}`, `end ${name}`],
          `commands overlapped: ${lines.join(", ")}`,
        );
      }
    },
  },
  {
    id: "heavy.requires-publication",
    mode,
    title: "a failed or interrupted PID publication never starts the command",
    run(context) {
      const tool = context.tool("scripts/agent/heavy.mjs");
      for (const interrupt of [false, true]) {
        const slot = context.tmp("slot");
        const hook = path.join(context.tmp("hook"), "publication.cjs");
        // Interrupt the exact handoff, leaving the initial directory claim alone.
        fs.writeFileSync(
          hook,
          `const fs = require("node:fs");
           const rename = fs.renameSync;
           fs.renameSync = (from, to) => {
             if (!require("node:path").basename(from).startsWith("owner-"))
               return rename(from, to);
             fs.writeSync(2, "at publication\\n");
             if (${interrupt}) process.kill(process.pid, "SIGKILL");
             throw new Error("forced publication failure");
           };`,
        );
        const env = environment(slot);
        const result = context.run(
          context.node,
          [
            "--require",
            hook,
            tool,
            "--",
            context.node,
            "-e",
            "console.log('ran')",
          ],
          { env },
        );
        assert.ifError(result.error);
        assert.match(result.stderr, /at publication/u);
        assert.notEqual(result.status, 0);
        assert.equal(result.stdout, "", "the command ran before publication");
        if (!interrupt) {
          assert.match(result.stderr, /forced publication failure/u);
          assert.deepEqual(fs.readdirSync(slot), []);
        }
        const next = context.run(
          context.node,
          [tool, "--max-wait", "0", "--", context.node, "-e", ""],
          { env },
        );
        assert.equal(next.status, 0, next.output);
      }
    },
  },
  {
    id: "heavy.keeps-a-surviving-child",
    mode,
    title: "a dead wrapper cannot free a live child's slot",
    async run(context) {
      const slot = context.tmp("slot");
      const lock = path.join(slot, "slot.lock");
      const env = environment(slot);
      // Capture the actual marker, then replay it with this live process as
      // the surviving child. No orphan process is left behind by the eval.
      const capture = await start(
        context,
        [
          "--",
          context.node,
          "-e",
          `const [name] = require("node:fs").readdirSync(${JSON.stringify(lock)});
           console.log(JSON.stringify([name, process.ppid, process.pid]));`,
        ],
        env,
      );
      assert.equal(capture.status, 0, capture.output);
      const [name, parent, child] = JSON.parse(
        capture.output.trim().split("\n").at(-1),
      );
      // execve replaces the gate in place. On Windows the published gate
      // stays alive as the command's parent instead.
      const replacesGate =
        context.platform !== "win32" &&
        typeof process.execve === "function" &&
        !context.node.includes("=");
      if (replacesGate) assert.equal(parent, capture.wrapper);
      else assert.notEqual(parent, capture.wrapper);
      const owner = replacesGate ? child : parent;
      assert.match(
        name,
        new RegExp(`^owner-${capture.wrapper}-[0-9]+-${owner}$`, "u"),
      );
      fs.mkdirSync(lock);
      const live = name.replace(/-\d+$/u, `-${process.pid}`);
      fs.writeFileSync(path.join(lock, live), "");
      const command = ["--max-wait", "0", "--", context.node, "-e", ""];
      const blocked = await start(context, command, env);
      assert.equal(blocked.status, 75, blocked.output);
      assert.deepEqual(fs.readdirSync(lock), [live]);
      fs.renameSync(path.join(lock, live), path.join(lock, name));
      const reclaimed = await start(context, command, env);
      assert.equal(reclaimed.status, 0, reclaimed.output);
    },
  },
  {
    id: "heavy.reclaims-a-dead-owner",
    mode,
    title: "a slot left by a killed run does not block the next one",
    async run(context) {
      const slot = context.tmp("slot");
      // A process id that is certainly not running any more.
      const dead = await new Promise((resolve) => {
        const child = spawn(context.node, ["-e", ""]);
        child.on("close", () => resolve(child.pid));
      });
      fs.mkdirSync(path.join(slot, "slot.lock"));
      fs.writeFileSync(
        path.join(slot, "slot.lock", `owner-${dead}-${Date.now()}`),
        "",
      );
      const startedAt = Date.now();
      const result = await start(
        context,
        ["--", context.node, "-e", "console.log('ran')"],
        environment(slot),
      );
      assert.equal(result.status, 0, result.output.trim().slice(0, 200));
      assert.match(result.output, /ran/u);
      assert.ok(
        Date.now() - startedAt < 8_000,
        "it must not wait out the stale slot",
      );
    },
  },
  {
    id: "heavy.waits-while-the-machine-is-busy",
    mode,
    title: "under high load it holds the command, says why, and can give up",
    async run(context) {
      const slot = context.tmp("slot");
      const marker = path.join(context.tmp("marker"), "ran.txt");
      const command = [
        "--",
        context.node,
        "-e",
        `require("node:fs").writeFileSync(${JSON.stringify(marker)},"x")`,
      ];
      const busy = await start(
        context,
        ["--max-wait", "1", ...command],
        environment(slot, { NESTOR_HEAVY_LOAD: "99" }),
      );
      assert.equal(busy.status, 75, busy.output.trim().slice(0, 200));
      assert.match(busy.output, /load/iu);
      assert.equal(
        fs.existsSync(marker),
        false,
        "the command must not have run",
      );

      // `--cool` is for app sessions: it waits for load but never takes the
      // slot, so it runs even while a live build owns it.
      fs.mkdirSync(path.join(slot, "slot.lock"));
      fs.writeFileSync(
        path.join(slot, "slot.lock", `owner-${process.pid}-1`),
        "",
      );
      const blocked = await start(
        context,
        ["--max-wait", "0", ...command],
        environment(slot),
      );
      assert.equal(blocked.status, 75, "a live owner never expires");
      assert.equal(fs.existsSync(marker), false);
      const cool = await start(
        context,
        ["--cool", ...command],
        environment(slot),
      );
      assert.equal(cool.status, 0, cool.output.trim().slice(0, 200));
      assert.equal(fs.existsSync(marker), true);
      assert.ok(
        fs.existsSync(path.join(slot, "slot.lock")),
        "the other run keeps its slot",
      );
    },
  },
];
