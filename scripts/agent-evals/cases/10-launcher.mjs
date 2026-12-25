// Failure mode: `pnpm typecheck`, `pnpm lint`, `pnpm build` and
// `pnpm validate:package` refuse to start with "no shell-free pnpm JavaScript
// entry point found" when pnpm is installed as a native executable (pnpm's own
// standalone build, which is what pnpm 11+ and `@pnpm/exe` ship).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  isolatedEnv,
  makeCheckout,
  writeNativeStub,
} from "../lib/fixtures.mjs";

const mode = "pnpm-native-launcher";

async function loadResolver(context) {
  const file = context.tool("scripts/lib/pnpm-entry.mjs");
  return import(pathToFileURL(file).href);
}

export default [
  {
    id: "launcher.native-npm-execpath",
    kind: "guard",
    mode,
    title: "launcher accepts the native pnpm that is running the script",
    async run(context) {
      const { resolveVerifiedPnpmLauncher } = await loadResolver(context);
      const root = context.tmp("native-execpath");
      // The path shape pnpm really hands to scripts on the owner's Mac.
      const native = writeNativeStub(
        path.join(
          root,
          "package-manager-store",
          "@pnpm",
          "exe",
          "10.8.0",
          "node_modules",
          "@pnpm",
          "exe",
          "pnpm",
        ),
      );
      const launcher = resolveVerifiedPnpmLauncher({
        repositoryRoot: root,
        packageManagerString: "pnpm@10.8.0",
        environment: { npm_execpath: native, PATH: "" },
        platform: "darwin",
        nodeExecutable: "/fake/node",
        readVersion: () => "10.8.0",
      });
      assert.deepEqual(
        [launcher.command, ...launcher.argsPrefix],
        [native],
        "a native pnpm must be spawned directly, not handed to node as a script",
      );
    },
  },
  {
    id: "launcher.native-path-binary",
    kind: "guard",
    mode,
    title: "launcher finds a native pnpm on PATH and still rejects junk",
    async run(context) {
      const { resolveVerifiedPnpmLauncher } = await loadResolver(context);
      const root = context.tmp("native-path");
      for (const kind of ["macho", "elf"]) {
        const native = writeNativeStub(path.join(root, kind, "pnpm"), kind);
        const launcher = resolveVerifiedPnpmLauncher({
          repositoryRoot: root,
          packageManagerString: "pnpm@10.8.0",
          environment: { PATH: path.dirname(native) },
          platform: kind === "elf" ? "linux" : "darwin",
          nodeExecutable: "/fake/node",
          readVersion: () => "10.8.0",
        });
        assert.deepEqual([launcher.command, ...launcher.argsPrefix], [native]);
      }

      // Guards that must survive the fix: a file that is neither a script nor
      // a native executable is not trusted, and the version pin still holds.
      const junk = path.join(root, "junk", "pnpm");
      fs.mkdirSync(path.dirname(junk), { recursive: true });
      fs.writeFileSync(junk, "not a program\n");
      assert.throws(() =>
        resolveVerifiedPnpmLauncher({
          repositoryRoot: root,
          packageManagerString: "pnpm@10.8.0",
          environment: { PATH: path.dirname(junk) },
          platform: "darwin",
          nodeExecutable: "/fake/node",
          readVersion: () => "10.8.0",
        }),
      );
      const native = path.join(root, "macho", "pnpm");
      assert.throws(
        () =>
          resolveVerifiedPnpmLauncher({
            repositoryRoot: root,
            packageManagerString: "pnpm@10.8.0",
            environment: { PATH: path.dirname(native) },
            platform: "darwin",
            nodeExecutable: "/fake/node",
            readVersion: () => "12.29.0",
          }),
        /10\.8\.0/u,
        "a native pnpm of the wrong version must still be refused",
      );
    },
  },
  {
    id: "launcher.native-end-to-end",
    kind: "guard",
    mode,
    title: "`run-turbo.mjs` runs through a real native executable",
    platforms: ["darwin", "linux"],
    async run(context) {
      // Node itself stands in for pnpm: it is a genuine native executable, and
      // pinning the checkout to Node's version makes its `--version` match.
      const { root } = makeCheckout(context, {
        installed: true,
        packageManager: `pnpm@${process.versions.node}`,
      });
      const bin = context.tmp("native-bin");
      fs.symlinkSync(context.node, path.join(bin, "pnpm"));
      // `pnpm exec turbo typecheck` becomes `node exec turbo typecheck`, so a
      // script named `exec` records what the launcher asked pnpm to do.
      fs.writeFileSync(
        path.join(root, "exec"),
        [
          'const { execFileSync } = require("node:child_process");',
          'const viaPath = execFileSync("pnpm", ["--version"], { encoding: "utf8" }).trim();',
          "console.log(JSON.stringify({ argv: process.argv.slice(2), viaPath }));",
          "",
        ].join("\n"),
      );
      const result = context.run(
        context.node,
        [path.join(root, "scripts", "run-turbo.mjs"), "typecheck"],
        {
          cwd: root,
          env: {
            ...isolatedEnv([bin], { NESTOR_TURBO_CONCURRENCY: "2" }),
            npm_execpath: path.join(bin, "pnpm"),
          },
        },
      );
      assert.equal(
        result.status,
        0,
        result.output.trim() || "launcher exited non-zero",
      );
      const recorded = JSON.parse(result.stdout.trim().split("\n").at(-1));
      assert.deepEqual(recorded.argv, [
        "turbo",
        "typecheck",
        "--concurrency=2",
      ]);
      assert.equal(
        recorded.viaPath,
        process.version,
        "child processes must find the same pnpm on PATH",
      );
    },
  },
];
