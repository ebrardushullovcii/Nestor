// Failure mode: agents act on what AGENTS.md and the docs name. A rule that
// cites "ADR 0079" without its file made eight sessions guess a file name
// that does not exist; tools nobody is told about do not get used; and a
// path or command that drifted sends every reader into a dead end.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

function read(context, relativePath) {
  return fs.readFileSync(path.join(context.repoRoot, relativePath), "utf8");
}

function agentFacingDocs(context) {
  const list = ["AGENTS.md"];
  for (const directory of ["docs", "docs/modules"]) {
    const absolute = path.join(context.repoRoot, directory);
    if (!fs.existsSync(absolute)) continue;
    for (const name of fs.readdirSync(absolute).sort()) {
      if (name.endsWith(".md")) list.push(`${directory}/${name}`);
    }
  }
  return list;
}

// Build outputs and logs are named in the docs but only exist after a run.
const producedAtRuntime = [
  /^apps\/desktop\/(?:release|out|test-artifacts)\b/u,
  /\.log$/u,
];

const builtInPnpmCommands = new Set([
  "install",
  "exec",
  "dlx",
  "add",
  "remove",
  "why",
  "ls",
  "store",
  "rebuild",
  "run",
  "dev",
]);

export default [
  {
    id: "docs.adr-citations-are-links",
    mode: "repo-path-guess",
    title: "every ADR that AGENTS.md cites links to its real file",
    async run(context) {
      const text = read(context, "AGENTS.md");
      const cited = [
        ...new Set(
          [...text.matchAll(/ADR (\d{4})/gu)].map((match) => match[1]),
        ),
      ];
      assert.ok(cited.length > 0);
      const missing = cited.filter((number) => {
        const links = [
          ...text.matchAll(/\[[^\]]*ADR (\d{4})[^\]]*\]\(([^)\s]+)\)/gu),
        ];
        return !links.some(
          ([, linked, target]) =>
            linked === number &&
            path.basename(target).startsWith(`${number}-`) &&
            fs.existsSync(path.join(context.repoRoot, target)),
        );
      });
      assert.deepEqual(
        missing,
        [],
        `cited without a link to the file: ADR ${missing.join(", ADR ")}`,
      );
    },
  },
  {
    id: "docs.cited-paths-and-commands-exist",
    mode: "repo-path-guess",
    kind: "guard",
    title: "paths and pnpm scripts named in agent-facing docs exist",
    async run(context) {
      const rootScripts = JSON.parse(read(context, "package.json")).scripts;
      const workspaceScripts = new Map();
      for (const group of ["apps", "packages"]) {
        for (const name of fs.readdirSync(path.join(context.repoRoot, group))) {
          const manifestPath = path.join(
            context.repoRoot,
            group,
            name,
            "package.json",
          );
          if (!fs.existsSync(manifestPath)) continue;
          const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
          workspaceScripts.set(manifest.name, manifest.scripts ?? {});
        }
      }
      const problems = [];
      for (const doc of agentFacingDocs(context)) {
        for (const [, code] of read(context, doc).matchAll(/`([^`\n]+)`/gu)) {
          for (const [, raw] of code.matchAll(
            /(?:^|[\s"'=(])((?:apps|packages|scripts|docs|\.github)\/[\w@.\-/]+)/gu,
          )) {
            const cited = raw.replace(/[.,:;)]+$/u, "");
            if (
              /[<>*{}]/u.test(code) &&
              !fs.existsSync(path.join(context.repoRoot, cited))
            )
              continue;
            if (producedAtRuntime.some((pattern) => pattern.test(cited)))
              continue;
            if (!fs.existsSync(path.join(context.repoRoot, cited))) {
              problems.push(`${doc}: ${cited} does not exist`);
            }
          }
          for (const [, , filter, script] of code.matchAll(
            /pnpm (--filter (@[\w/-]+) )?(?:run )?([a-z][\w:.-]*)/gu,
          )) {
            if (builtInPnpmCommands.has(script)) continue;
            const scripts = filter ? workspaceScripts.get(filter) : rootScripts;
            if (!scripts) problems.push(`${doc}: no package named ${filter}`);
            else if (!(script in scripts)) {
              problems.push(
                `${doc}: no "${script}" script in ${filter ?? "the root package"}`,
              );
            }
          }
        }
      }
      assert.deepEqual([...new Set(problems)], []);
    },
  },
  {
    id: "tools.told-and-self-describing",
    mode: "tool-discoverability",
    title: "each agent tool explains itself and AGENTS.md says it exists",
    async run(context) {
      const directory = path.join(context.repoRoot, "scripts", "agent");
      assert.ok(
        fs.existsSync(directory),
        "scripts/agent does not exist in this checkout",
      );
      const tools = fs
        .readdirSync(directory)
        .filter((name) => name.endsWith(".mjs"))
        .sort();
      assert.deepEqual(tools, ["db.mjs", "doctor.mjs", "heavy.mjs", "img.mjs"]);
      const agents = read(context, "AGENTS.md");
      for (const name of tools) {
        const relative = `scripts/agent/${name}`;
        const help = context.run(context.node, [
          path.join(directory, name),
          "--help",
        ]);
        assert.equal(help.status, 0, `${relative} --help failed`);
        assert.ok(
          help.stdout.includes(relative),
          `${relative} --help does not show its own command`,
        );
        assert.ok(
          agents.includes(relative),
          `AGENTS.md never mentions ${relative}`,
        );
      }
    },
  },
  {
    id: "docs.agents-md-stays-short",
    mode: "tool-discoverability",
    kind: "guard",
    title: "AGENTS.md stays within its size budget while gaining the above",
    async run(context) {
      const bytes = Buffer.byteLength(
        read(context, "AGENTS.md").replaceAll("\r\n", "\n"),
      );
      assert.ok(
        bytes < 13_000,
        `AGENTS.md is ${bytes} bytes; must be under 13000`,
      );
    },
  },
];
