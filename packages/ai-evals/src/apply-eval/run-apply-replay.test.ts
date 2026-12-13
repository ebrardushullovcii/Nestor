import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import {
  APPLY_EVAL_GROUPS,
  SUPERSEDED_REPLAY_FILES,
  parseApplyEvalArgs,
  resolveApplyEvalPlan,
  resolveSafeOutputDirectory,
  sanitizeOfflineEnv,
  summarizeApplyEvalRun,
} from "../../scripts/apply-eval-core.mjs";

const REPO_ROOT = realpathSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../.."),
);
const RUNNER_SCRIPT = path.join(REPO_ROOT, "packages/ai-evals/scripts/run-apply-replay.mjs");

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("apply:eval runner configuration and integrity", () => {
  test("every configured group is non-empty, disjoint, and points exclusively to existing test files", () => {
    const plan = resolveApplyEvalPlan({
      root: REPO_ROOT,
      selectedGroups: Object.keys(APPLY_EVAL_GROUPS),
      groups: APPLY_EVAL_GROUPS,
    });
    expect(plan.selectedGroups).toEqual([
      "facts",
      "formats",
      "uploads",
      "needs-you",
      "restart",
      "cost",
      "blocked",
    ]);
    expect(plan.emptyGroups).toEqual([]);
    expect(plan.missingFiles).toEqual([]);
    expect(plan.sharedFiles).toEqual([]);
    expect(plan.files.length).toBeGreaterThan(0);
    // Custom-control regression and core ADR 0079 suites must stay wired in.
    expect(plan.resolvedGroups.formats).toContain(
      "packages/browser-runtime/src/covered-click.replica.test.ts",
    );
    expect(plan.resolvedGroups.facts).toContain(
      "packages/browser-agent/src/apply/answer-harness.apply-replay.test.ts",
    );
    expect(plan.resolvedGroups.facts).toContain(
      "packages/browser-agent/src/apply/profile-facts-and-agreements.apply-replay.test.ts",
    );
    expect(plan.resolvedGroups.uploads).toContain(
      "packages/job-finder/src/applications/verified-upload-receipts.test.ts",
    );
    expect(plan.resolvedGroups.restart).toContain(
      "packages/job-finder/src/applications/uncertain-send-settlement.test.ts",
    );
    // Dead pre-ADR-0079 guard modules must not be revived into the active eval.
    for (const retiredGuard of [
      "packages/browser-runtime/src/application-fill-request-policy.test.ts",
      "packages/browser-runtime/src/application-intermediate-mutation-policy.test.ts",
      ...SUPERSEDED_REPLAY_FILES,
    ]) {
      expect(plan.files).not.toContain(retiredGuard);
    }
  });

  test("auto-discovers new *.apply-replay.test.ts files while ignoring superseded replay files", () => {
    const fakeRoot = makeTempDir("apply-eval-root-");
    const replayDir = path.join(fakeRoot, "packages/browser-agent/src/apply");
    mkdirSync(replayDir, { recursive: true });
    writeFileSync(path.join(replayDir, "known.apply-replay.test.ts"), "");
    writeFileSync(path.join(replayDir, "new-picker.apply-replay.test.ts"), "");
    writeFileSync(path.join(replayDir, "new-facts.apply-replay.test.ts"), "");
    writeFileSync(path.join(replayDir, "page-history.apply-replay.test.ts"), "");

    const plan = resolveApplyEvalPlan({
      root: fakeRoot,
      selectedGroups: ["facts", "formats"],
      groups: {
        facts: ["packages/browser-agent/src/apply/known.apply-replay.test.ts"],
        formats: [],
      },
    });
    expect(plan.resolvedGroups.facts).toEqual([
      "packages/browser-agent/src/apply/known.apply-replay.test.ts",
      "packages/browser-agent/src/apply/new-facts.apply-replay.test.ts",
    ]);
    expect(plan.resolvedGroups.formats).toEqual([
      "packages/browser-agent/src/apply/new-picker.apply-replay.test.ts",
    ]);
    expect(plan.files).not.toContain(
      "packages/browser-agent/src/apply/page-history.apply-replay.test.ts",
    );
    expect(plan.missingFiles).toEqual([]);
  });

  test("reports missing files without allowing them to pass silently", () => {
    const fakeRoot = makeTempDir("apply-eval-missing-");
    const plan = resolveApplyEvalPlan({
      root: fakeRoot,
      selectedGroups: ["facts"],
      groups: {
        facts: ["packages/browser-agent/src/apply/does-not-exist.test.ts"],
      },
      replayDirectory: null,
    });
    expect(plan.missingFiles).toEqual([
      "packages/browser-agent/src/apply/does-not-exist.test.ts",
    ]);
  });

  test("deduplicates shared files in totals instead of double-counting them across groups", () => {
    const fakeRoot = makeTempDir("apply-eval-shared-");
    const sharedFile = "packages/job-finder/src/applications/shared.test.ts";
    const uniqueFile = "packages/browser-agent/src/apply/only-a.test.ts";
    for (const rel of [sharedFile, uniqueFile]) {
      const abs = path.join(fakeRoot, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, "");
    }
    const plan = resolveApplyEvalPlan({
      root: fakeRoot,
      selectedGroups: ["groupA", "groupB"],
      groups: {
        groupA: [sharedFile, uniqueFile],
        groupB: [sharedFile],
      },
      replayDirectory: null,
    });
    expect(plan.sharedFiles).toEqual([{ file: sharedFile, groups: ["groupA", "groupB"] }]);
    expect(plan.files).toEqual([sharedFile, uniqueFile]);

    const realRoot = realpathSync(fakeRoot);
    const summary = summarizeApplyEvalRun({
      root: fakeRoot,
      selectedGroups: plan.selectedGroups,
      resolvedGroups: plan.resolvedGroups,
      files: plan.files,
      sharedFiles: plan.sharedFiles,
      vitestStatus: 0,
      vitestResult: {
        success: true,
        testResults: [
          {
            name: path.join(realRoot, sharedFile),
            status: "passed",
            assertionResults: [
              { status: "passed", fullName: "shared 1" },
              { status: "passed", fullName: "shared 2" },
              { status: "passed", fullName: "shared 3" },
            ],
          },
          {
            name: path.join(realRoot, uniqueFile),
            status: "passed",
            assertionResults: [{ status: "passed", fullName: "unique 1" }],
          },
        ],
      },
      durationMs: 120,
      rawReport: "/tmp/vitest.json",
    });

    expect(summary.success).toBe(true);
    // Group A shows 4 tests (3 shared + 1 unique), Group B shows 3 tests (3 shared).
    expect(summary.groups.groupA?.total).toBe(4);
    expect(summary.groups.groupB?.total).toBe(3);
    // Deduplicated totals count the shared suite ONCE (2 unique files, 4 unique tests — NOT 7!).
    expect(summary.totals).toEqual({
      files: 2,
      passedFiles: 2,
      failedFiles: 0,
      passed: 4,
      failed: 0,
      skipped: 0,
      total: 4,
    });
    expect(summary.sharedFiles).toEqual([{ file: sharedFile, groups: ["groupA", "groupB"] }]);
  });

  test("fails the eval when any suite is missing results, empty, skipped, or failing", () => {
    const fakeRoot = makeTempDir("apply-eval-fail-");
    const realRoot = realpathSync(fakeRoot);
    const fileA = "packages/a.test.ts";
    const fileB = "packages/b.test.ts";

    // 1. Missing result
    const missing = summarizeApplyEvalRun({
      root: fakeRoot,
      selectedGroups: ["facts"],
      resolvedGroups: { facts: [fileA, fileB] },
      files: [fileA, fileB],
      vitestStatus: 0,
      vitestResult: {
        success: true,
        testResults: [
          {
            name: path.join(realRoot, fileA),
            status: "passed",
            assertionResults: [{ status: "passed", fullName: "ok" }],
          },
        ],
      },
      durationMs: 50,
      rawReport: "/tmp/v.json",
    });
    expect(missing.success).toBe(false);
    expect(missing.missingResults).toEqual([fileB]);

    // 2. Empty suite (0 assertions)
    const empty = summarizeApplyEvalRun({
      root: fakeRoot,
      selectedGroups: ["facts"],
      resolvedGroups: { facts: [fileA] },
      files: [fileA],
      vitestStatus: 0,
      vitestResult: {
        success: true,
        testResults: [
          {
            name: path.join(realRoot, fileA),
            status: "passed",
            assertionResults: [],
          },
        ],
      },
      durationMs: 50,
      rawReport: "/tmp/v.json",
    });
    expect(empty.success).toBe(false);
    expect(empty.emptySuites).toEqual([fileA]);

    // 3. Skipped/pending test
    const skipped = summarizeApplyEvalRun({
      root: fakeRoot,
      selectedGroups: ["facts"],
      resolvedGroups: { facts: [fileA] },
      files: [fileA],
      vitestStatus: 0,
      vitestResult: {
        success: true,
        testResults: [
          {
            name: path.join(realRoot, fileA),
            status: "passed",
            assertionResults: [
              { status: "passed", fullName: "ok" },
              { status: "pending", fullName: "skipped case" },
            ],
          },
        ],
      },
      durationMs: 50,
      rawReport: "/tmp/v.json",
    });
    expect(skipped.success).toBe(false);
    expect(skipped.totals.skipped).toBe(1);

    // 4. Failed test
    const failed = summarizeApplyEvalRun({
      root: fakeRoot,
      selectedGroups: ["facts"],
      resolvedGroups: { facts: [fileA] },
      files: [fileA],
      vitestStatus: 1,
      vitestResult: {
        success: false,
        testResults: [
          {
            name: path.join(realRoot, fileA),
            status: "failed",
            message: "assertion failed",
            assertionResults: [
              {
                status: "failed",
                fullName: "broken behavior",
                failureMessages: ["Expected true to be false"],
              },
            ],
          },
        ],
      },
      durationMs: 50,
      rawReport: "/tmp/v.json",
    });
    expect(failed.success).toBe(false);
    expect(failed.totals.failed).toBe(1);
    expect(failed.failedTests).toEqual([
      {
        file: fileA,
        fullName: "broken behavior",
        failureMessages: ["Expected true to be false"],
      },
    ]);
  });

  test("sanitizes provider credentials from child environment and rejects in-checkout outputs including symlinks", () => {
    const cleanEnv = sanitizeOfflineEnv({
      PATH: "/usr/bin",
      OPENAI_API_KEY: "secret-1",
      CUSTOM_AUTH_TOKEN: "secret-2",
      GITHUB_ACCESS_TOKEN: "secret-3",
      MY_PROVIDER_TOKEN: "secret-4",
      KEEP_ME: "ok",
    });
    expect(cleanEnv.NESTOR_APPLY_EVAL_OFFLINE).toBe("1");
    expect(cleanEnv.KEEP_ME).toBe("ok");
    expect(cleanEnv.OPENAI_API_KEY).toBeUndefined();
    expect(cleanEnv.CUSTOM_AUTH_TOKEN).toBeUndefined();
    expect(cleanEnv.GITHUB_ACCESS_TOKEN).toBeUndefined();
    expect(cleanEnv.MY_PROVIDER_TOKEN).toBeUndefined();

    const fakeRoot = makeTempDir("apply-eval-checkout-");
    const outside = makeTempDir("apply-eval-outside-");
    const symlinkIntoCheckout = path.join(outside, "escape-link");
    symlinkSync(fakeRoot, symlinkIntoCheckout);

    expect(() => resolveSafeOutputDirectory(fakeRoot, path.join(fakeRoot, "reports"))).toThrow(
      "--output must be outside the checkout.",
    );
    expect(() =>
      resolveSafeOutputDirectory(fakeRoot, path.join(symlinkIntoCheckout, "nested")),
    ).toThrow("--output must be outside the checkout.");
    expect(resolveSafeOutputDirectory(fakeRoot, path.join(outside, "safe-out"))).toBe(
      path.join(realpathSync(outside), "safe-out"),
    );
  });

  test("CLI --list and --group parse cleanly and reject unknown options or groups", () => {
    expect(parseApplyEvalArgs(["--group", "facts,formats", "--list"])).toMatchObject({
      help: false,
      list: true,
      selectedGroups: ["facts", "formats"],
    });
    expect(() => parseApplyEvalArgs(["--group", "nonexistent"])).toThrow("Choose groups from:");
    expect(() => parseApplyEvalArgs(["--bogus"])).toThrow("Unknown option: --bogus");

    const listed = execFileSync(process.execPath, [RUNNER_SCRIPT, "--group", "formats", "--list"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    })
      .trim()
      .split("\n");
    expect(listed).toContain("packages/browser-runtime/src/covered-click.replica.test.ts");
    expect(new Set(listed).size).toBe(listed.length);

    const bad = spawnSync(process.execPath, [RUNNER_SCRIPT, "--group", "missing-group"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("Choose groups from:");
  });
});
