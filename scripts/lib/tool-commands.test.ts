import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

// Keep fixtures under the ignored root so the CLIs resolve the same TypeScript
// and ESLint as the workspace, with no install and no changes to its Git index.
const scripts = path.resolve(import.meta.dirname, "..");
// A caller running under a Git hook may have its own index or worktree set.
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (key.startsWith("GIT_")) delete env[key];
}
let root: string;
beforeEach(() => {
  const tmp = path.resolve(scripts, "../.tmp");
  mkdirSync(tmp, { recursive: true });
  root = mkdtempSync(path.join(tmp, "tool-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function write(file: string, content: string) {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
  return target;
}

function run(script: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 15000,
    env: { ...env, CI: "", NESTOR_NO_TOOL_CACHE: "", INIT_CWD: root },
  });
  if (result.error) throw result.error;
  return result;
}

function git(...args: string[]) {
  execFileSync("git", args, { cwd: root, env, stdio: "pipe" });
}

function copyScript(name: string) {
  mkdirSync(path.join(root, "scripts"), { recursive: true });
  const dest = path.join(root, "scripts", name);
  copyFileSync(path.join(scripts, name), dest);
  return dest;
}

function createWorkspace() {
  git("init", "-q");
  const changed = copyScript("check-changed.mjs");
  write(
    "package.json",
    JSON.stringify({ scripts: { "test:core": "vitest run" } }),
  );
  for (const [name, depends] of [
    ["a", ""],
    ["b", "a"],
    ["c", "b"],
    ["d", ""],
  ] as const) {
    write(
      `packages/${name}/package.json`,
      JSON.stringify({
        name,
        dependencies: depends ? { [depends]: "*" } : {},
        scripts: { typecheck: "tsc" },
      }),
    );
  }
  write("packages/a/src/old.ts", "export const a = true;");
  git("add", ".");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--no-gpg-sign",
    "-qm",
    "fixture",
  );
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return changed;
}

test("changed plan typechecks consumers after deleting their workspace dependency", () => {
  const changed = createWorkspace();
  git("rm", "-r", "packages/a");
  const plan = run(changed, "--list");
  expect(plan.status).toBe(0);
  expect(plan.stdout).toContain("typecheck b ");
  expect(plan.stdout).toContain("typecheck c ");
  expect(plan.stdout).not.toContain("typecheck a ");
});

test("changed plan includes renamed-away owners, dependents, untracked tests and vault changes", () => {
  const changed = createWorkspace();
  expect(run(changed, "--list").stdout).toContain("Nothing to check");
  git("rm", "packages/a/src/old.ts");
  write("packages/d/src/new name.ts", "export const a = true;");
  write("apps/desktop/src/main/services/browser/passwords/password-vault.ts", "");
  write("scripts/example.test.mjs", "");
  write("scripts/example.test.js", "");
  write("packages/d/example.test.mts", "");
  write("packages/d/example.test.cts", "");
  const plan = run(changed, "--list");
  expect(plan.status).toBe(0);
  expect(plan.stdout).toContain("typecheck a (changed)");
  expect(plan.stdout).toContain("typecheck c (depends on a change)");
  expect(plan.stdout).toContain("typecheck d (changed)");
  expect(plan.stdout).toContain("lint 3 changed file");
  expect(plan.stdout).toContain("node --test 2 changed test");
  expect(plan.stdout).toContain("vitest 2 changed test");
  expect(plan.stdout).toContain("test:core");
  expect(run(changed, "--base", "unknown", "--list").status).toBe(2);
});

test("a warm discovery scan rechecks same-size edits, fresh exports and damaged caches", () => {
  git("init", "-q");
  const scan = copyScript("check-source-generic-discovery.mjs");
  write("scripts/source-generic-baseline.json", '{"entries":[]}');
  const manifest = "packages/core/package.json";
  write(manifest, '{"exports":{"./public":"./public.ts"}}');
  const file = "packages/browser-agent/src/helper.ts";
  function source(name: string) {
    const target = write(
      file,
      `import "\\x40nestor/core/public"; const ${name} = 1;`,
    );
    utimesSync(target, 100, 100);
  }
  source("other");
  expect(run(scan).status).toBe(0);
  const cache = "node_modules/.cache/source-generic/scan-cache.json";
  expect(existsSync(path.join(root, cache))).toBe(true);
  write(manifest, "{}");
  expect(run(scan).stderr).toContain("deep import");
  write(manifest, '{"exports":{"./public":"./public.ts"}}');
  source("lever");
  const failed = run(scan);
  expect(failed.status).toBe(1);
  expect(failed.stderr).toContain("branded-identifier");
  expect(failed.stderr).toContain(
    "docs/adr/0007-source-generic-browser-workflows.md",
  );
  expect(run(scan).stderr).toBe(failed.stderr);
  write(cache, "{");
  expect(run(scan).stderr).toBe(failed.stderr);
  source("other");
  expect(run(scan).status).toBe(0);
}, 15000);

test("outline prints exact declaration ranges, supports nesting and searches all depths", () => {
  const outline = path.join(scripts, "outline.mjs");
  const file = write(
    "example.tsx",
    "class Widget {\n  render() {\n    const local = () => <p/>;\n  }\n}\n",
  );
  const top = run(outline, file);
  expect(top.status).toBe(0);
  expect(top.stdout).toContain("(5 lines)");
  expect(top.stdout).toMatch(/1-5\s+class Widget/);
  expect(top.stdout).not.toContain("render");
  expect(run(outline, file, "--depth", "2").stdout).toMatch(
    /2-4\s+method render/,
  );
  expect(run(outline, file, "--match", "LOCAL").stdout).toMatch(
    /3-3\s+function local/,
  );
  expect(run(outline, file, "--match", "[").status).toBe(2);
  expect(run(outline, file, "absent.ts").status).toBe(1);
});

const wait = path.join(scripts, "wait-until.mjs");
test("waiter distinguishes matches, timeouts, live PIDs and invalid arguments", () => {
  const file = write("progress.txt", "starting\nready\n");
  expect(run(wait, "--file", file, "--match", "^ready$").status).toBe(0);
  expect(
    run(wait, "--file", file, "--match", "missing", "--timeout-s", "0.08")
      .status,
  ).toBe(124);
  expect(
    run(wait, "--pid", String(process.pid), "--timeout-s", "0.08").status,
  ).toBe(124);
  expect(run(wait, "--pid", "-1").status).toBe(2);
  expect(run(wait, "--pid", "1", "--timeout-s", "nan").status).toBe(2);
  expect(run(wait, "--file", file, "--match", "[").status).toBe(2);
  expect(
    run(wait, "--file", file, "--match", "ready", "--pid", "1").status,
  ).toBe(2);
});

test("SQLite probes handle empty results and cannot write or attach databases", async () => {
  const file = path.join(root, "progress.sqlite");
  function probe(sql: string, ...args: string[]) {
    return run(
      wait,
      "--sqlite",
      file,
      "--timeout-s",
      "0.12",
      "--query",
      sql,
      ...args,
    ).status;
  }
  const sqlite = isBuiltin("node:sqlite") ? await import("node:sqlite") : null;
  if (!sqlite?.DatabaseSync.prototype.setAuthorizer) {
    expect(probe("select 1")).toBe(2);
    return;
  }
  const db = new sqlite.DatabaseSync(file);
  db.exec("create table progress(n); insert into progress values(3)");
  db.close();
  expect(probe("select count(*) from progress")).toBe(0);
  expect(probe("select n from progress", "--min", "2", "--max", "3")).toBe(0);
  expect(probe("select n from progress where 0", "--max", "5")).toBe(124);
  expect(probe("select ''", "--min", "0")).toBe(124);
  expect(probe("select '  '", "--max", "0")).toBe(124);
  expect(probe("delete from progress returning n")).toBe(2);
  expect(probe("attach 'other.sqlite' as other")).toBe(2);
  expect(existsSync(path.join(root, "other.sqlite"))).toBe(false);
  expect(probe("select n from progress", "--expect", "3")).toBe(0);
});
