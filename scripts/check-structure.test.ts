import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  checkDocumentedPnpmScripts,
  checkDogfoodInvariants,
  countTextLines,
  evaluateMonolithRatchet,
  extractDocumentedPnpmScripts,
  isProductionSourceFile,
  parseAddedNameStatusZ,
  parseBaseArg,
  parseNumstat,
  resolveDiffMode,
} from "./check-structure.mjs";

describe("check-structure monolith anti-ratchet", () => {
  test("fails when an existing production file > 2000 lines grows by > +100 net lines without extracting a module", () => {
    const result = evaluateMonolithRatchet({
      diffEntries: [
        {
          path: "packages/browser-agent/src/apply/apply-agent.ts",
          added: 140,
          deleted: 20,
          netDelta: 120,
        },
      ],
      addedFiles: new Set<string>(),
      getBaseLineCount: () => 3700,
    });

    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({
      path: "packages/browser-agent/src/apply/apply-agent.ts",
      baseLines: 3700,
      netDelta: 120,
    });
  });

  test("rejects unrelated same-package files, 1-line stubs, and unimported same-directory files as extraction waivers", () => {
    const unrelatedDirResult = evaluateMonolithRatchet({
      diffEntries: [
        {
          path: "packages/browser-agent/src/apply/apply-agent.ts",
          added: 140,
          deleted: 20,
          netDelta: 120,
        },
      ],
      addedFiles: new Set([
        "packages/browser-agent/src/search/unrelated-helper.ts",
      ]),
      getBaseLineCount: () => 3700,
      getAddedLineCount: () => 100,
      getCurrentFileContent: () =>
        'import { helper } from "../search/unrelated-helper";',
    });
    expect(unrelatedDirResult.violations).toHaveLength(1);

    const unimportedSameDirResult = evaluateMonolithRatchet({
      diffEntries: [
        {
          path: "packages/browser-agent/src/apply/apply-agent.ts",
          added: 140,
          deleted: 20,
          netDelta: 120,
        },
      ],
      addedFiles: new Set([
        "packages/browser-agent/src/apply/unrelated-25-lines.ts",
      ]),
      getBaseLineCount: () => 3700,
      getAddedLineCount: () => 25,
      getCurrentFileContent: () => 'import { other } from "./apply-tools";',
    });
    expect(unimportedSameDirResult.violations).toHaveLength(1);

    const stubFileResult = evaluateMonolithRatchet({
      diffEntries: [
        {
          path: "packages/browser-agent/src/apply/apply-agent.ts",
          added: 140,
          deleted: 20,
          netDelta: 120,
        },
      ],
      addedFiles: new Set(["packages/browser-agent/src/apply/empty-stub.ts"]),
      getBaseLineCount: () => 3700,
      getAddedLineCount: () => 1,
      getCurrentFileContent: () => 'import { x } from "./empty-stub";',
    });
    expect(stubFileResult.violations).toHaveLength(1);
  });

  test("passes when a substantial module is extracted in the same subsystem directory and imported by the monolith", () => {
    const result = evaluateMonolithRatchet({
      diffEntries: [
        {
          path: "packages/browser-agent/src/apply/apply-agent.ts",
          added: 140,
          deleted: 20,
          netDelta: 120,
        },
      ],
      addedFiles: new Set([
        "packages/browser-agent/src/apply/apply-upload-policy.ts",
      ]),
      getBaseLineCount: () => 3700,
      getAddedLineCount: () => 45,
      getCurrentFileContent: () =>
        'import { checkUploadPolicy } from "./apply-upload-policy";',
    });

    expect(result.violations).toHaveLength(0);
    expect(result.excusedByExtraction).toHaveLength(1);
  });

  test("tracks renames under -M -z --numstat so renaming a >2000-line file cannot bypass the ratchet", () => {
    const renameNumstat =
      "150\t10\t\0packages/browser-agent/src/apply/apply-agent.ts\0packages/browser-agent/src/apply/apply-agent-v2.ts\0";
    const parsed = parseNumstat(renameNumstat);
    expect(parsed).toEqual([
      {
        path: "packages/browser-agent/src/apply/apply-agent-v2.ts",
        basePath: "packages/browser-agent/src/apply/apply-agent.ts",
        added: 150,
        deleted: 10,
        netDelta: 140,
        renamed: true,
      },
    ]);

    const result = evaluateMonolithRatchet({
      diffEntries: parsed,
      addedFiles: new Set<string>(),
      getBaseLineCount: (filePath: string) =>
        filePath === "packages/browser-agent/src/apply/apply-agent.ts"
          ? 3700
          : null,
    });
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({
      path: "packages/browser-agent/src/apply/apply-agent-v2.ts",
      basePath: "packages/browser-agent/src/apply/apply-agent.ts",
      baseLines: 3700,
      netDelta: 140,
    });
  });

  test("handles exact 2000-line boundary with trailing newline cleanly", () => {
    const exact2000WithNewline = `${"x\n".repeat(2000)}`;
    const exact2001WithNewline = `${"x\n".repeat(2001)}`;
    expect(countTextLines(exact2000WithNewline)).toBe(2000);
    expect(countTextLines(exact2001WithNewline)).toBe(2001);
    expect(countTextLines("")).toBe(0);

    const at2000 = evaluateMonolithRatchet({
      diffEntries: [
        {
          path: "packages/job-finder/src/job-search/pipeline.ts",
          added: 120,
          deleted: 0,
          netDelta: 120,
        },
      ],
      addedFiles: new Set<string>(),
      getBaseLineCount: () => countTextLines(exact2000WithNewline),
    });
    expect(at2000.violations).toHaveLength(0);

    const at2001 = evaluateMonolithRatchet({
      diffEntries: [
        {
          path: "packages/job-finder/src/job-search/pipeline.ts",
          added: 120,
          deleted: 0,
          netDelta: 120,
        },
      ],
      addedFiles: new Set<string>(),
      getBaseLineCount: () => countTextLines(exact2001WithNewline),
    });
    expect(at2001.violations).toHaveLength(1);
  });

  test("ignores <= +100 net growth and test files", () => {
    const result = evaluateMonolithRatchet({
      diffEntries: [
        {
          path: "packages/browser-agent/src/apply/apply-agent.ts",
          added: 100,
          deleted: 0,
          netDelta: 100,
        },
        {
          path: "packages/browser-agent/src/apply/apply-agent.test.ts",
          added: 300,
          deleted: 0,
          netDelta: 300,
        },
      ],
      addedFiles: new Set<string>(),
      getBaseLineCount: () => 3700,
    });

    expect(result.violations).toHaveLength(0);
    expect(
      isProductionSourceFile(
        "packages/browser-agent/src/apply/apply-agent.test.ts",
      ),
    ).toBe(false);
    expect(
      isProductionSourceFile("packages/browser-agent/src/apply/apply-agent.ts"),
    ).toBe(true);
  });

  test("parses NUL-delimited -M -z numstat and name-status outputs and --base=<ref>", () => {
    const parsed = parseNumstat(
      "12\t4\tpackages/job-finder/src/job-search/fit-queue.ts\0-\t-\tassets/logo.png\0",
    );
    expect(parsed).toEqual([
      {
        path: "packages/job-finder/src/job-search/fit-queue.ts",
        basePath: "packages/job-finder/src/job-search/fit-queue.ts",
        added: 12,
        deleted: 4,
        netDelta: 8,
        renamed: false,
      },
    ]);
    const added = parseAddedNameStatusZ(
      "A\0packages/browser-agent/src/apply/new-helper.ts\0M\0packages/browser-agent/src/apply/old.ts\0",
    );
    expect([...added]).toEqual([
      "packages/browser-agent/src/apply/new-helper.ts",
    ]);
    expect(parseBaseArg(["--base=origin/main"])).toBe("origin/main");
    expect(parseBaseArg(["--base", "origin/main"])).toBe("origin/main");
  });

  test("fails closed in PR CI when no base ref can be resolved", () => {
    const res = resolveDiffMode(
      [],
      process.cwd(),
      {
        GITHUB_ACTIONS: "true",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_BASE_REF: "main",
      },
      () => null,
    );
    expect(res).toMatchObject({
      error: expect.stringContaining("failed closed"),
    });
  });
});

describe("check-structure documented pnpm scripts and dogfood invariants", () => {
  test("extracts root and @nestor/desktop pnpm scripts while ignoring builtins and other filters", () => {
    const markdown = [
      "Run `pnpm dogfood --quick` and `pnpm validate:desktop`.",
      "Also `pnpm --filter @nestor/desktop qa --doctor`, `pnpm --filter @nestor/desktop build`,",
      "`pnpm --filter @nestor/desktop exec playwright show-trace trace.zip`,",
      "and `pnpm --filter @nestor/ai-evals resume-lane`.",
    ].join("\n");

    expect(extractDocumentedPnpmScripts(markdown)).toEqual({
      root: ["dogfood", "validate:desktop"],
      desktop: ["build", "qa"],
    });
  });

  test("fails when a doc references a missing root or desktop script", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "nestor-struct-doc-"));
    try {
      mkdirSync(path.join(tempDir, "docs"), { recursive: true });
      writeFileSync(
        path.join(tempDir, "docs/TESTING.md"),
        "Run `pnpm ghost:script` and `pnpm --filter @nestor/desktop ui:deleted`.",
        "utf8",
      );
      const problems = checkDocumentedPnpmScripts({
        cwd: tempDir,
        docPaths: ["docs/TESTING.md"],
        rootScripts: { dogfood: "node dogfood.mjs" },
        desktopScripts: { qa: "node qa.mjs" },
      });
      expect(problems).toHaveLength(2);
      expect(problems[0]).toContain("ghost:script");
      expect(problems[1]).toContain("ui:deleted");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("passes on the real AGENTS.md, docs/TESTING.md, docs/AGENT_QA.md, and dogfood-invariants.mjs", async () => {
    expect(checkDocumentedPnpmScripts()).toEqual([]);
    expect(await checkDogfoodInvariants()).toEqual([]);
  });

  test("fails when dogfood-invariants.mjs is missing, has duplicate IDs, or drops DOGFOOD_STATUSES", async () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "nestor-struct-inv-"));
    try {
      const missingProblems = await checkDogfoodInvariants(tempDir);
      expect(missingProblems).toHaveLength(1);
      expect(missingProblems[0]).toContain("Missing dogfood invariants");

      const invDir = path.join(
        tempDir,
        "packages/ai-evals/scripts/isolated-app",
      );
      mkdirSync(invDir, { recursive: true });
      writeFileSync(
        path.join(invDir, "dogfood-invariants.mjs"),
        'export const DOGFOOD_INVARIANT_IDS = ["dup_id", "dup_id"];\n',
        "utf8",
      );
      const dupProblems = await checkDogfoodInvariants(tempDir);
      expect(dupProblems.some((p) => p.includes("duplicate"))).toBe(true);

      writeFileSync(
        path.join(invDir, "dogfood-invariants.mjs"),
        'export const DOGFOOD_INVARIANTS = [{ id: "ok_id" }]; export const DOGFOOD_INVARIANT_IDS = ["ok_id"];\n',
        "utf8",
      );
      const statusProblems = await checkDogfoodInvariants(tempDir);
      expect(statusProblems.some((p) => p.includes("DOGFOOD_STATUSES"))).toBe(
        true,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
