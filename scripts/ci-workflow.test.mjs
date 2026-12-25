import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { ESLint } from "eslint";
import { parse } from "yaml";

const root = path.resolve(import.meta.dirname, "..");
const read = (file) => readFileSync(path.join(root, file), "utf8");
const ci = parse(read(".github/workflows/ci.yml"));
const workflows = [
  ci,
  parse(read(".github/workflows/copilot-setup-steps.yml")),
];
const setup = parse(read(".github/actions/setup/action.yml"));
const steps = [
  ...workflows.flatMap(({ jobs }) =>
    Object.values(jobs).flatMap((job) => job.steps),
  ),
  ...setup.runs.steps,
];

test("CI and workspace setup use pinned actions, read-only access and safe shell inputs", () => {
  for (const { permissions, jobs } of workflows) {
    for (const job of Object.values(jobs)) {
      assert.deepEqual(job.permissions ?? permissions, { contents: "read" });
      assert.ok(
        job.steps.some((step) => step.uses === "./.github/actions/setup"),
      );
    }
  }
  for (const { uses, run, with: inputs } of steps) {
    if (run) assert.doesNotMatch(run, /\$\{\{/);
    if (!uses || uses === "./.github/actions/setup") continue;
    assert.match(uses, /@[a-f0-9]{40}$/);
    if (uses.startsWith("actions/checkout@")) {
      assert.equal(inputs["persist-credentials"], false);
    }
    if (uses.startsWith("actions/setup-node@")) {
      assert.equal(inputs["package-manager-cache"], false);
    }
    assert.ok(!inputs?.cache, "automatic store caches can save on PRs");
    assert.doesNotMatch(uses, /^actions\/cache@/);
  }
});

test("only pushes to main can prune or publish caches", () => {
  for (const group of [ci.jobs.checks.steps, setup.runs.steps]) {
    assert.ok(
      group.some((step) => step.uses?.startsWith("actions/cache/restore@")),
    );
    assert.ok(
      group.some((step) => step.uses?.startsWith("actions/cache/save@")),
    );
  }
  for (const step of steps) {
    if (
      step.uses?.startsWith("actions/cache/save@") ||
      step.run?.includes("-delete")
    ) {
      assert.match(
        step.if,
        /^github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'(?: && |$)/,
      );
      assert.doesNotMatch(step.if, /\|\|/);
    }
  }
});

test("each desktop lint target belongs to exactly one CI job", async () => {
  const matrix = ci.jobs.checks.strategy.matrix.include;
  assert.deepEqual(
    matrix.filter(({ task }) => task === "lint").map(({ filter }) => filter),
    ["!@nestor/desktop"],
  );
  assert.deepEqual(
    matrix
      .filter(
        ({ task, filter }) =>
          task.startsWith("lint") && filter === "@nestor/desktop",
      )
      .map(({ task }) => task)
      .sort(),
    ["lint:core", "lint:renderer"],
  );

  // Ask ESLint to resolve the split's ignore rule against its real config.
  // Checking paths avoids parsing and typechecking the desktop a second time.
  const { scripts } = JSON.parse(read("apps/desktop/package.json"));
  const cwd = path.join(root, "apps/desktop");
  const renderer = "src/renderer";
  const pattern = renderer + "/**";
  assert.equal(
    scripts.lint,
    "eslint electron.vite.config.ts src --ext .ts,.tsx",
  );
  assert.equal(
    scripts["lint:core"],
    `${scripts.lint} --ignore-pattern "${pattern}"`,
  );
  assert.equal(scripts["lint:renderer"], `eslint ${renderer} --ext .ts,.tsx`);
  const full = new ESLint({ cwd });
  const core = new ESLint({ cwd, ignorePatterns: [pattern] });
  for (const file of globSync(["electron.vite.config.ts", "src/**/*.*"], {
    cwd,
  })) {
    if (await full.isPathIgnored(file)) continue;
    const inRenderer = file.startsWith(path.join("src", "renderer") + path.sep);
    assert.equal(await core.isPathIgnored(file), inRenderer, file);
  }
});
