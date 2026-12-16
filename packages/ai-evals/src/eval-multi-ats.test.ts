import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const execFileAsync = promisify(execFile);

interface MetricDelta {
  before: number | null;
  after: number | null;
  delta: number | null;
  pct: number | null;
}

interface ScenarioScorecard {
  id: string;
  site: string;
  expectedState: string;
  finalState: string;
  passed: boolean;
  metrics: {
    wallMs: number;
    modelMs: number;
    browserToolMs: number;
    turns: number;
    toolCalls: number;
    observePromptChars: number;
    firstObservePromptChars: number;
    fieldCount: number;
  };
  efficiency: {
    singleTurnFinishWithSendOutcome: boolean | null;
    parallelFillAndInspectPickers: boolean;
    cacheHitRatePct: number | null;
    tokens: {
      inputTokens: number;
      cachedInputTokens: number;
      cacheWriteInputTokens: number;
      outputTokens: number;
      reasoningTokens: number;
    };
  };
  checks: {
    stateMatches: boolean;
    exactFieldsMatch: boolean;
    pdfSha256Match: boolean;
    zeroSelectPlaceholders: boolean;
    zeroEurToInrLeak: boolean;
    zeroFalseIsNowEmpty: boolean;
    zeroFalseEligibilityConflict: boolean;
  };
  audit: {
    attemptCount: number;
    accepted: boolean;
    invalid: string[];
  };
  failures: string[];
}

interface MultiAtsScorecard {
  schemaVersion: number;
  mode: string;
  resume: { filename: string; size: number; sha256: string };
  summary: {
    passed: boolean;
    passedCount: number;
    totalCount: number;
    accuracyPct: number;
    totalWallMs: number;
    totalModelMs: number;
    totalBrowserToolMs: number;
    totalTurns: number;
    totalToolCalls: number;
    totalObservePromptChars: number;
    totalFieldCount: number;
    singleTurnFinishAdoption: {
      adopted: number;
      eligible: number;
      pct: number | null;
    };
    parallelFillInspectAdoption: {
      adopted: number;
      scenarios: number;
    };
    cacheHitRatePct: number | null;
  };
  scenarios: ScenarioScorecard[];
  comparison?: {
    summary: {
      accuracyPct: MetricDelta;
      totalWallMs: MetricDelta;
      totalBrowserToolMs: MetricDelta;
      totalTurns: MetricDelta;
      cacheHitRatePct: MetricDelta;
    };
    scenarios: Array<{
      id: string;
      beforePassed: boolean | null;
      afterPassed: boolean;
      wallMs: MetricDelta;
      browserToolMs: MetricDelta;
      turns: MetricDelta;
      observePromptChars: MetricDelta;
      cacheHitRatePct: MetricDelta;
    }>;
  };
}

const scriptPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../scripts/eval-multi-ats.mjs",
);

test(
  "eval-multi-ats scripted mode grades all 5 local torture scenarios and supports --output and --compare",
  async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), "nestor-eval-test-"));
    const jsonPath = path.join(workDir, "scorecard.json");
    const mdPath = path.join(workDir, "scorecard.md");
    try {
      const { stdout, stderr } = await execFileAsync(
        process.execPath,
        [
          scriptPath,
          "--mode",
          "scripted",
          "--output",
          jsonPath,
          "--markdown",
          mdPath,
        ],
        { maxBuffer: 16 * 1024 * 1024 },
      );

      const report = JSON.parse(stdout) as MultiAtsScorecard;
      const savedJson = JSON.parse(
        await readFile(jsonPath, "utf8"),
      ) as MultiAtsScorecard;
      const savedMd = await readFile(mdPath, "utf8");

      expect(savedJson).toEqual(report);
      expect(report.schemaVersion).toBe(1);
      expect(report.mode).toBe("scripted");
      expect(report.resume.filename).toBe("Alex Vanguard.pdf");
      expect(report.resume.sha256).toMatch(/^[a-f0-9]{64}$/u);
      expect(report.resume.size).toBeGreaterThan(1000);

      expect(report.summary.passed).toBe(true);
      expect(report.summary.passedCount).toBe(5);
      expect(report.summary.totalCount).toBe(5);
      expect(report.summary.accuracyPct).toBe(100);
      expect(report.summary.totalWallMs).toBeGreaterThan(0);
      expect(report.summary.totalBrowserToolMs).toBeGreaterThan(0);
      expect(report.summary.totalTurns).toBeGreaterThan(0);
      expect(report.summary.totalToolCalls).toBeGreaterThanOrEqual(
        report.summary.totalTurns,
      );
      expect(report.summary.totalObservePromptChars).toBeGreaterThan(0);
      expect(report.summary.totalFieldCount).toBeGreaterThan(40);
      expect(report.summary.singleTurnFinishAdoption).toEqual({
        adopted: 4,
        eligible: 4,
        pct: 100,
      });
      expect(report.summary.parallelFillInspectAdoption.adopted).toBe(1);

      expect(report.scenarios.map((s) => s.id)).toEqual([
        "pinpoint",
        "workable",
        "workday",
        "eur-only-missing-inr",
        "remote-relocation-sponsorship",
      ]);

      for (const scenario of report.scenarios) {
        expect(scenario.passed, JSON.stringify(scenario.failures)).toBe(true);
        expect(scenario.failures).toEqual([]);
        expect(scenario.metrics.wallMs).toBeGreaterThan(0);
        expect(scenario.metrics.browserToolMs).toBeGreaterThan(0);
        expect(scenario.metrics.turns).toBeGreaterThan(0);
        expect(scenario.metrics.toolCalls).toBeGreaterThan(0);
        expect(scenario.metrics.observePromptChars).toBeGreaterThan(0);
        expect(scenario.metrics.fieldCount).toBeGreaterThan(0);
        expect(scenario.checks).toEqual({
          stateMatches: true,
          exactFieldsMatch: true,
          pdfSha256Match: true,
          zeroSelectPlaceholders: true,
          zeroEurToInrLeak: true,
          zeroFalseIsNowEmpty: true,
          zeroFalseEligibilityConflict: true,
        });
      }

      const byId = new Map(report.scenarios.map((s) => [s.id, s]));
      expect(byId.get("pinpoint")?.efficiency.parallelFillAndInspectPickers).toBe(
        true,
      );
      expect(byId.get("eur-only-missing-inr")?.finalState).toBe("needs_you");
      expect(byId.get("eur-only-missing-inr")?.audit.attemptCount).toBe(0);
      for (const submitId of [
        "pinpoint",
        "workable",
        "workday",
        "remote-relocation-sponsorship",
      ]) {
        const s = byId.get(submitId)!;
        expect(s.finalState).toBe("submitted");
        expect(s.audit).toEqual({
          attemptCount: 1,
          accepted: true,
          invalid: [],
        });
        expect(s.efficiency.singleTurnFinishWithSendOutcome).toBe(true);
      }

      expect(savedMd).toContain("# Multi-ATS Apply Eval Scorecard (scripted)");
      expect(savedMd).toContain("PASS (5/5, 100%)");
      expect(savedMd).toContain("| pinpoint | PASS |");
      expect(savedMd).toContain("| eur-only-missing-inr | PASS |");
      expect(stderr).toContain("# Multi-ATS Apply Eval Scorecard (scripted)");

      // Verify --compare diffs cleanly against the saved baseline.
      const compared = await execFileAsync(
        process.execPath,
        [
          scriptPath,
          "--mode",
          "scripted",
          "--scenario",
          "pinpoint",
          "--compare",
          jsonPath,
        ],
        { maxBuffer: 16 * 1024 * 1024 },
      );
      const diffReport = JSON.parse(compared.stdout) as MultiAtsScorecard;
      expect(diffReport.summary.passed).toBe(true);
      expect(diffReport.comparison?.scenarios).toHaveLength(1);
      expect(diffReport.comparison?.scenarios[0]?.id).toBe("pinpoint");
      expect(diffReport.comparison?.scenarios[0]?.beforePassed).toBe(true);
      expect(diffReport.comparison?.scenarios[0]?.afterPassed).toBe(true);
      expect(diffReport.comparison?.scenarios[0]?.turns.delta).toBe(0);
      expect(compared.stderr).toContain("## Baseline Diff");
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  },
  90_000,
);

test("eval-multi-ats live mode validates env vars cleanly without printing API keys", async () => {
  const secretSentinel = "sk-never-print-this-sentinel-123456";
  let caught: { code?: number; stdout?: string; stderr?: string } | null = null;
  try {
    await execFileAsync(
      process.execPath,
      [scriptPath, "--mode", "live", "--scenario", "pinpoint"],
      {
        env: {
          PATH: process.env.PATH,
          NESTOR_EVAL_API_KEY: secretSentinel,
        },
      },
    );
  } catch (error) {
    caught = error as { code?: number; stdout?: string; stderr?: string };
  }
  expect(caught).not.toBeNull();
  expect(caught?.code).toBe(2);
  expect(caught?.stderr).toContain("NESTOR_EVAL_API_URL");
  expect(caught?.stderr).toContain("NESTOR_EVAL_MODEL");
  expect(`${caught?.stdout ?? ""}\n${caught?.stderr ?? ""}`).not.toContain(
    secretSentinel,
  );
});
