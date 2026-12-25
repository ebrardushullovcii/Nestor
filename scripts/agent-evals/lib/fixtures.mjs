// Throwaway checkouts and stand-in tools for the eval cases. Everything is
// written under the runner's scratch directory and removed when the run ends.

import fs from "node:fs";
import path from "node:path";

/**
 * A minimal copy of this repository's launcher scripts in an empty directory,
 * so a case can run them against a checkout with or without installed
 * dependencies without touching the real one.
 */
export function makeCheckout(context, { installed, packageManager } = {}) {
  const root = context.tmp("checkout");
  fs.cpSync(
    path.join(context.repoRoot, "scripts"),
    path.join(root, "scripts"),
    {
      recursive: true,
      filter: (source) => !source.includes(`${path.sep}agent-evals`),
    },
  );
  const realManifest = JSON.parse(
    fs.readFileSync(path.join(context.repoRoot, "package.json"), "utf8"),
  );
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify(
      {
        name: "nestor-eval-checkout",
        private: true,
        packageManager: packageManager ?? realManifest.packageManager,
      },
      null,
      2,
    ),
  );
  const demo = path.join(root, "packages", "demo");
  fs.mkdirSync(demo, { recursive: true });
  fs.writeFileSync(
    path.join(demo, "package.json"),
    JSON.stringify({
      name: "@nestor/demo",
      private: true,
      scripts: { typecheck: "tsc --noEmit" },
    }),
  );
  if (installed) {
    fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
    fs.writeFileSync(path.join(root, "node_modules", ".modules.yaml"), "{}\n");
  }
  return { root, pinnedVersion: realManifest.packageManager.split("@")[1] };
}

/**
 * A script-style pnpm (the kind the launchers already accepted) that answers
 * `--version` and otherwise fails the way real pnpm does in a checkout with no
 * node_modules. Returns the directory to put on PATH.
 */
export function writeScriptPnpm(context, version) {
  const directory = context.tmp("script-pnpm");
  const file = path.join(directory, "pnpm");
  fs.writeFileSync(
    file,
    [
      "#!/usr/bin/env node",
      "const args = process.argv.slice(2);",
      `if (args[0] === "--version") { console.log(${JSON.stringify(version)}); process.exit(0); }`,
      'if (args[0] === "exec") {',
      '  console.error(` ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL  Command "${args[1]}" not found`);',
      "  process.exit(254);",
      "}",
      'console.error("sh: tsc: command not found");',
      'console.error(" WARN   Local package.json exists, but node_modules missing, did you mean to install?");',
      "process.exit(1);",
      "",
    ].join("\n"),
  );
  fs.chmodSync(file, 0o755);
  return directory;
}

/** An environment with only the given directories and the system ones on PATH. */
export function isolatedEnv(pathDirectories, extra = {}) {
  const env = { ...process.env, ...extra };
  for (const key of Object.keys(env)) {
    if (/^npm_/iu.test(key) || key === "INIT_CWD" || key === "PNPM_HOME")
      delete env[key];
  }
  env.PATH = [...pathDirectories, "/usr/bin", "/bin"].join(path.delimiter);
  return env;
}

/** A file that starts with a real native-executable signature. */
export function writeNativeStub(file, kind = "macho") {
  const signature =
    kind === "elf"
      ? Buffer.from([0x7f, 0x45, 0x4c, 0x46])
      : Buffer.from([0xcf, 0xfa, 0xed, 0xfe]);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([signature, Buffer.alloc(60)]));
  fs.chmodSync(file, 0o755);
  return file;
}
