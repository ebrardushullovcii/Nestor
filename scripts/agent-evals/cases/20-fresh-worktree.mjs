// Failure mode: a new worktree has no node_modules, and the first check an
// agent runs dies with a message that does not say so ("Command "turbo" not
// found", "sh: tsc: command not found"). Agents then probed with `ls
// node_modules`, symlinked another checkout's node_modules, or tried `npx`.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  isolatedEnv,
  makeCheckout,
  writeScriptPnpm,
} from "../lib/fixtures.mjs";

const mode = "deps-missing";
const install = /pnpm install --frozen-lockfile/u;

export default [
  {
    id: "deps.run-turbo-says-install",
    mode,
    title: "`pnpm typecheck` in a fresh worktree says to install first",
    platforms: ["darwin", "linux"],
    async run(context) {
      const { root, pinnedVersion } = makeCheckout(context, {
        installed: false,
      });
      const bin = writeScriptPnpm(context, pinnedVersion);
      const result = context.run(
        context.node,
        [path.join(root, "scripts", "run-turbo.mjs"), "typecheck"],
        { cwd: root, env: isolatedEnv([bin]) },
      );
      assert.notEqual(result.status, 0);
      assert.match(
        result.stderr,
        install,
        `got: ${result.output.trim().slice(0, 160)}`,
      );
      assert.doesNotMatch(
        result.output,
        /not found/u,
        "it must stop before the confusing downstream error",
      );
      const scan = context.run(
        context.node,
        ["scripts/check-source-generic-discovery.mjs"],
        { cwd: root },
      );
      assert.equal(scan.status, 1);
      assert.match(scan.stderr, install);
    },
  },
  {
    id: "deps.validate-package-says-install",
    mode,
    title: "`pnpm validate:package` in a fresh worktree says to install first",
    platforms: ["darwin", "linux"],
    async run(context) {
      const { root, pinnedVersion } = makeCheckout(context, {
        installed: false,
      });
      const bin = writeScriptPnpm(context, pinnedVersion);
      const result = context.run(
        context.node,
        [path.join(root, "scripts", "validate-package.mjs"), "demo"],
        { cwd: root, env: isolatedEnv([bin]) },
      );
      assert.notEqual(result.status, 0);
      assert.match(
        result.stderr,
        install,
        `got: ${result.output.trim().slice(0, 160)}`,
      );
      assert.doesNotMatch(result.output, /command not found/u);
    },
  },
  {
    id: "deps.doctor-fresh-worktree",
    mode,
    title: "the doctor names the missing install and clears once it is done",
    async run(context) {
      context.tool("scripts/agent/doctor.mjs");
      const { root, pinnedVersion } = makeCheckout(context, {
        installed: false,
      });
      const doctor = path.join(root, "scripts", "agent", "doctor.mjs");
      const env = isolatedEnv([]);
      const bin = writeScriptPnpm(context, pinnedVersion);
      env.npm_execpath = path.join(bin, "pnpm.cjs");
      fs.renameSync(path.join(bin, "pnpm"), env.npm_execpath);
      const diagnose = () =>
        context.run(context.node, [doctor, "--json"], {
          cwd: root,
          env,
        });
      const before = diagnose();
      assert.equal(
        before.status,
        1,
        "a checkout that cannot run checks must exit 1",
      );
      const report = JSON.parse(before.stdout);
      const dependencies = report.checks.find(
        (check) => check.id === "dependencies",
      );
      assert.equal(dependencies.ok, false);
      assert.match(dependencies.fix, install);

      fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "node_modules", ".modules.yaml"),
        "{}\n",
      );
      const installed = diagnose();
      assert.equal(installed.status, 0, installed.output);
      const after = JSON.parse(installed.stdout);
      assert.equal(
        after.checks.find((check) => check.id === "dependencies").ok,
        true,
      );
    },
  },
];
