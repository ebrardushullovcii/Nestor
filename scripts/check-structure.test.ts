import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  PINNED_DOGFOOD_INVARIANT_IDS,
  checkDocumentedPnpmScripts,
  checkDogfoodInvariants,
  checkGlobalsCssContract,
  checkRendererUiDesignLint,
  checkUiDesignRuleDocHooks,
  checkUiDesignRules,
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
      expect(
        statusProblems.some((p) =>
          p.includes("gate_c_primary_title_truncation"),
        ),
      ).toBe(true);
      expect(
        statusProblems.some((p) =>
          p.includes("gate_c_surface_calm_and_toolbar_budget"),
        ),
      ).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("check-structure UI design rules & globals.css contract", () => {
  test("passes doc hooks and restored globals.css scale + WCAG contrast contract on the real repo", () => {
    expect(PINNED_DOGFOOD_INVARIANT_IDS).toHaveLength(38);
    expect(checkUiDesignRuleDocHooks()).toEqual([]);
    expect(checkGlobalsCssContract()).toEqual([]);
  });

  test("fails when docs/UI_DESIGN_RULES.md or AGENTS.md reference is missing", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "nestor-ui-doc-"));
    try {
      writeFileSync(path.join(tempDir, "AGENTS.md"), "# Nestor\n", "utf8");
      const problems = checkUiDesignRuleDocHooks(tempDir);
      expect(problems).toHaveLength(2);
      expect(problems[0]).toContain("docs/UI_DESIGN_RULES.md");
      expect(problems[1]).toContain("AGENTS.md");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("catches globals.css off-scale text size, off-scale radius, and low-contrast palette tokens", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "nestor-ui-css-"));
    try {
      const stylesDir = path.join(
        tempDir,
        "apps/desktop/src/renderer/src/styles",
      );
      mkdirSync(stylesDir, { recursive: true });
      const realCss = path.join(
        process.cwd(),
        "apps/desktop/src/renderer/src/styles/globals.css",
      );
      const original = readFileSync(realCss, "utf8");
      const broken = original
        .replace("--text-small: 0.8125rem;", "--text-small: 0.9375rem;")
        .replace("--radius-field: 0.375rem;", "--radius-field: 0.5rem;")
        .replace("--muted-foreground: #5c5750;", "--muted-foreground: #d8d4cd;");
      writeFileSync(path.join(stylesDir, "globals.css"), broken, "utf8");

      const problems = checkGlobalsCssContract(tempDir);
      expect(problems.some((p) => p.includes("--text-small"))).toBe(true);
      expect(problems.some((p) => p.includes("--radius-field"))).toBe(true);
      expect(problems.some((p) => p.includes("--muted-foreground"))).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("enforces T3, K1, C1/C2, and X2 lint rules accurately without false positives", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "nestor-ui-lint-"));
    try {
      const rendererSrc = path.join(tempDir, "apps/desktop/src/renderer/src");
      mkdirSync(path.join(rendererSrc, "features/shortlisted"), {
        recursive: true,
      });
      mkdirSync(path.join(rendererSrc, "features/job-finder/components"), {
        recursive: true,
      });
      mkdirSync(path.join(rendererSrc, "features/live-assistant/session"), {
        recursive: true,
      });
      mkdirSync(path.join(rendererSrc, "components/ui"), { recursive: true });
      mkdirSync(path.join(rendererSrc, "styles"), { recursive: true });

      // 1) Violations in Job Finder code
      writeFileSync(
        path.join(rendererSrc, "features/shortlisted/bad-ui.tsx"),
        [
          "export function BadUi() {",
          '  return (',
          '    <div className="[&_[data-slot=button].h-8]:h-7 text-[15px] leading-[1.3]">',
          '      <Button className="h-11 px-4" onClick={() => console.log(1 > 0)}>Save</Button>',
          '      <Input className={cn("h-7 w-40")} />',
          '      <div className="rounded-(--radius-panel) border border-(--warning-border) bg-(--warning-surface) px-4 py-3 text-(--warning-text)">Banner</div>',
          "    </div>",
          "  );",
          "}",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(
        path.join(rendererSrc, "features/job-finder/components/bad.css"),
        ".tiny { font-size: 9px; }\n.odd { font-size: 15px; }\n.ok { font-size: 14px; }\n",
        "utf8",
      );

      // 2) Benign code that MUST NOT false-positive
      writeFileSync(
        path.join(rendererSrc, "features/shortlisted/good-ui.tsx"),
        [
          "// Comments mentioning text-[15px] and h-11 are ignored",
          "export function GoodUi() {",
          "  return (",
          '    <header className="flex h-11 min-h-11 items-center">',
          '      <span className="skeleton h-7 w-72" />',
          '      <Input className="min-h-11 file:h-7" />',
          '      <Button size="sm" className="min-h-11">Ok</Button>',
          '      <span className="inline-flex rounded-full bg-(--warning-surface) px-2 text-xs text-(--warning-text)">3</span>',
          "    </header>",
          "  );",
          "}",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(
        path.join(rendererSrc, "features/job-finder/components/status-badge.tsx"),
        'export const TONES = { warning: "bg-(--warning-surface) text-(--warning-text)" };\n',
        "utf8",
      );
      writeFileSync(
        path.join(rendererSrc, "components/ui/textarea.tsx"),
        'export const cls = "leading-[1.45] file:h-7";\n',
        "utf8",
      );

      // 3) Live Assistant (Vigan's module) reports non-blocking warning ONLY
      writeFileSync(
        path.join(rendererSrc, "features/live-assistant/session/round.tsx"),
        'export const cls = "text-[11px] text-[15px]";\n',
        "utf8",
      );
      writeFileSync(
        path.join(rendererSrc, "styles/live-assistant.css"),
        ".chip { font-size: 11px; }\n",
        "utf8",
      );

      const res = checkRendererUiDesignLint(tempDir);
      expect(res.problems.some((p) => p.includes("text-[15px]"))).toBe(true);
      expect(res.problems.some((p) => p.includes("leading-[1.3]"))).toBe(true);
      expect(
        res.problems.some((p) => p.includes("[&_[data-slot=button].h-8]:h-7")),
      ).toBe(true);
      expect(
        res.problems.some((p) => p.includes("h-11") && p.includes("<Button>")),
      ).toBe(true);
      expect(
        res.problems.some((p) => p.includes("h-7") && p.includes("<Input>")),
      ).toBe(true);
      expect(res.problems.some((p) => p.includes("[C1/C2]"))).toBe(true);
      expect(res.problems.some((p) => p.includes("font-size: 9px"))).toBe(true);
      expect(res.problems.some((p) => p.includes("font-size: 15px"))).toBe(true);

      // Benign files & components/ui & live-assistant must NOT appear in problems
      expect(res.problems.some((p) => p.includes("good-ui.tsx"))).toBe(false);
      expect(res.problems.some((p) => p.includes("status-badge.tsx"))).toBe(
        false,
      );
      expect(res.problems.some((p) => p.includes("components/ui"))).toBe(false);
      expect(res.problems.some((p) => p.includes("live-assistant"))).toBe(
        false,
      );

      // Live Assistant produces non-blocking informational warning
      expect(res.warnings).toHaveLength(1);
      expect(res.warnings[0]).toContain("Live Assistant");

      // Full checkUiDesignRules aggregates doc + globals + lint problems cleanly
      const fullRes = checkUiDesignRules(tempDir);
      expect(fullRes.problems.length).toBeGreaterThan(res.problems.length);
      expect(fullRes.warnings).toHaveLength(1);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("enforces static C2 multi-line amber <p> prose lint without false positives on compact alerts/hints or Live Assistant", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "nestor-ui-c2-prose-"));
    try {
      const rendererSrc = path.join(tempDir, "apps/desktop/src/renderer/src");
      mkdirSync(path.join(rendererSrc, "features/job-finder/screens/settings"), {
        recursive: true,
      });
      mkdirSync(path.join(rendererSrc, "features/live-assistant/session"), {
        recursive: true,
      });

      writeFileSync(
        path.join(
          rendererSrc,
          "features/job-finder/screens/settings/bad-amber-prose.tsx",
        ),
        [
          "export function BadAmberProse({ warningCopy }: { warningCopy: string }) {",
          "  return (",
          "    <div>",
          '      <p className="text-sm leading-6 text-(--warning-text)" role="status">{warningCopy}</p>',
          '      <p className="text-sm text-(--warning-text)" role="status">This mode allows aggressive resume rewriting across every section and requires manual review before applying to employers.</p>',
          '      <p className="text-sm text-(--warning-text)">Unmarked body-size amber prose paragraph.</p>',
          "    </div>",
          "  );",
          "}",
        ].join("\n"),
        "utf8",
      );

      writeFileSync(
        path.join(
          rendererSrc,
          "features/job-finder/screens/settings/good-amber-compact.tsx",
        ),
        [
          "export function GoodAmberCompact({ error }: { error: string }) {",
          "  return (",
          "    <div>",
          '      <p role="alert" className="text-sm leading-6 text-(--warning-text)">{error}</p>',
          '      <p className="text-xs leading-5 text-(--warning-text)">Compact form hint about adding a currency code before matching.</p>',
          '      <p className="text-sm leading-6 text-(--warning-text)" role="status">Choose at least one so searches know what to look for.</p>',
          '      <p className="rounded-(--radius-field) border-l-2 border-(--warning-text) bg-(--surface-well) px-3 py-2 text-sm leading-5 text-foreground" role="status">Calm neutral well warning prose with accent bar.</p>',
          "    </div>",
          "  );",
          "}",
        ].join("\n"),
        "utf8",
      );

      // Live Assistant (X2) must never fail CI
      writeFileSync(
        path.join(rendererSrc, "features/live-assistant/session/call-setup.tsx"),
        'export function CallSetup() { return <p className="pb-3 text-sm text-(--warning-text)">Live assistant warning</p>; }\n',
        "utf8",
      );

      const res = checkRendererUiDesignLint(tempDir);
      const c2Hits = res.problems.filter((p) => p.includes("[C2]"));
      expect(c2Hits).toHaveLength(3);
      expect(res.problems.some((p) => p.includes("good-amber-compact.tsx"))).toBe(
        false,
      );
      expect(res.problems.some((p) => p.includes("live-assistant"))).toBe(false);

      // Real repo passes with 0 lint problems
      expect(checkRendererUiDesignLint().problems).toEqual([]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
