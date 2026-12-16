// One-command local regression suite for Job Finder apply mechanics.
//
//   pnpm --filter @nestor/ai-evals regression-suite -- --output out.json --markdown out.md
//
// Runs, strictly locally (ephemeral 127.0.0.1 fixture servers, scripted model,
// no employer sites, no AI provider calls):
//   1. bench-action-latency.mjs         browser/agent-loop/transport micro-benchmarks
//   2. eval-multi-ats.mjs --suite full   real runApplyAgent on the Multi-ATS replicas
//                                        plus the cross-job batch prefix cache audit
//   3. check-multi-ats.mjs               replica fixture self-check with plain Playwright
// and grades the combined result against explicit thresholds.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { buildComparison as compareBench } from "./bench-action-latency.mjs";
import {
  buildMinimalChildEnv,
  CHILD_ENV_ALLOWLIST,
  compareScorecards,
} from "./eval-multi-ats.mjs";

export { buildMinimalChildEnv, CHILD_ENV_ALLOWLIST };

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDir, "../../..");
const SCRIPTS = {
  bench: path.join(scriptDir, "bench-action-latency.mjs"),
  multiAts: path.join(scriptDir, "eval-multi-ats.mjs"),
  fixtureCheck: path.join(
    repositoryRoot,
    "apps/desktop/test-fixtures/job-sites/check-multi-ats.mjs",
  ),
};

// Children receive only the strict minimal allowlisted environment (no API keys,
// tokens, or NESTOR_* secret variables), so no step can make a model call.

/** Timing deltas beyond this are reported as warnings, never failures. */
const SLOWDOWN_WARN_PCT = 25;
const MIN_BATCH_SHARED_PREFIX_PCT = 60;

export function formatRegressionSuiteHelp() {
  return `Usage: node packages/ai-evals/scripts/run-regression-suite.mjs [options]

Runs bench-action-latency, eval-multi-ats (scripted, --suite full) and
check-multi-ats locally, then grades them against explicit thresholds.
No employer sites and no AI provider calls.

Options:
  --output <path>          Write the combined JSON report
  --markdown <path>        Write the combined Markdown summary
  --compare <prev.json>    Diff against an earlier combined report
  --artifacts-dir <dir>    Where per-step outputs go (default: next to --output, else a temp dir)
  --iterations <n>         Benchmark iterations (default: 3)
  --help                   Show this help

Exit codes: 0 all thresholds met, 1 a threshold failed, 2 the runner itself failed.
`;
}

export function parseRegressionSuiteArgs(argv) {
  const opts = {
    help: false,
    output: null,
    markdown: null,
    compare: null,
    artifactsDir: null,
    iterations: 3,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new Error(`${arg} needs a value.`);
      }
      i += 1;
      return next;
    };
    if (arg === "--") continue;
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--output") opts.output = path.resolve(value());
    else if (arg === "--markdown") opts.markdown = path.resolve(value());
    else if (arg === "--compare") opts.compare = path.resolve(value());
    else if (arg === "--artifacts-dir") opts.artifactsDir = path.resolve(value());
    else if (arg === "--iterations") {
      const parsed = Number.parseInt(value(), 10);
      if (!Number.isFinite(parsed) || parsed < 1) {
        throw new Error("--iterations must be a positive integer.");
      }
      opts.iterations = parsed;
    } else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

function runNode(script, args) {
  const env = buildMinimalChildEnv(process.env);
  return new Promise((resolve) => {
    const started = performance.now();
    const child = spawn(process.execPath, [script, ...args], {
      cwd: repositoryRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (code, signal) => {
      resolve({
        exitCode: code ?? (signal ? 128 : 1),
        durationMs: Math.round(performance.now() - started),
        stdout,
        stderr,
      });
    });
  });
}

const tail = (text, lines = 15) => text.trimEnd().split("\n").slice(-lines).join("\n");

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function lastJsonLine(text) {
  const lines = text.trim().split("\n").reverse();
  for (const line of lines) {
    try {
      return JSON.parse(line);
    } catch {
      // Not the result line.
    }
  }
  return null;
}

const get = (object, keys) =>
  keys.reduce((value, key) => (value == null ? undefined : value[key]), object);

/** Explicit pass/fail gates over deterministic signals only. */
export function evaluateThresholds({ bench, multiAts, fixtureCheck, steps }) {
  const gate = (id, description, actual, expected, passed) => ({
    id,
    description,
    actual: actual === undefined ? null : actual,
    expected,
    passed: Boolean(passed),
  });
  const stepNames = ["bench", "multiAts", "fixtureCheck"];
  const scenarios = multiAts?.scenarios ?? [];
  const failed = scenarios.filter((s) => !s.passed).map((s) => s.id);
  const batch = multiAts?.batchPrefixCache;
  const b5 = bench?.bench5;
  return [
    gate(
      "steps.exitCodes",
      "Every regression suite step exited cleanly with code 0",
      steps
        ? stepNames
            .map((name) => `${name}=${steps[name]?.exitCode ?? null}`)
            .join(", ")
        : null,
      "bench=0, multiAts=0, fixtureCheck=0",
      Boolean(
        steps && stepNames.every((name) => steps[name]?.exitCode === 0),
      ),
    ),
    gate(
      "multiAts.failedScenarios",
      "Every Multi-ATS scenario passes (core five + sql-async-submit)",
      failed.length === 0 ? 0 : `${failed.length}: ${failed.join(", ")}`,
      0,
      multiAts && scenarios.length > 0 && failed.length === 0,
    ),
    gate(
      "multiAts.suite",
      "The full suite ran all 6 scenarios",
      scenarios.length,
      6,
      scenarios.length === 6,
    ),
    gate(
      "batchPrefixCache.passed",
      "Batch of 2 postings submits both and keeps the shared prefix intact before job-scoped blocks",
      batch ? batch.passed : null,
      true,
      batch?.passed === true,
    ),
    gate(
      "batchPrefixCache.sharedPrefixPct",
      `Job 2's Turn-1 input shares more than ${MIN_BATCH_SHARED_PREFIX_PCT}% of its chars with job 1`,
      batch?.sharedPrefixPct ?? null,
      `> ${MIN_BATCH_SHARED_PREFIX_PCT}`,
      (batch?.sharedPrefixPct ?? 0) > MIN_BATCH_SHARED_PREFIX_PCT,
    ),
    gate(
      "bench.mutationResponse.backgroundFrameEvaluateCalls",
      "No background frame.evaluate polling after native response.text() succeeds",
      get(b5, ["mutationResponseFastPath", "backgroundFrameEvaluateCalls"]),
      0,
      get(b5, ["mutationResponseFastPath", "backgroundFrameEvaluateCalls"]) === 0,
    ),
    gate(
      "bench.plainTextWithUnrelatedListbox.maxCalls",
      "Every plain text fill beside unrelated mounted listboxes takes 1 round trip",
      get(b5, ["plainTextWithUnrelatedListbox", "perField", "maxCalls"]),
      1,
      get(b5, ["plainTextWithUnrelatedListbox", "perField", "maxCalls"]) === 1,
    ),
    gate(
      "bench.inspectPicker.native.medianCalls",
      "inspectPicker on a native <select> takes 1 round trip",
      get(b5, ["inspectPickersBatch", "native", "medianCalls"]),
      1,
      get(b5, ["inspectPickersBatch", "native", "medianCalls"]) === 1,
    ),
    gate(
      "bench.text.medianCalls",
      "fill_fields text entry takes 1 round trip",
      get(bench, ["bench2", "byControlType", "text", "medianCalls"]),
      1,
      get(bench, ["bench2", "byControlType", "text", "medianCalls"]) === 1,
    ),
    gate(
      "bench.offScreenScrollClick.medianRafCalls",
      "Off-screen click needs no requestAnimationFrame waits",
      get(bench, ["bench2", "offScreenScrollClick", "medianRafCalls"]),
      0,
      get(bench, ["bench2", "offScreenScrollClick", "medianRafCalls"]) === 0,
    ),
    gate(
      "fixtureCheck.exactMatch",
      "Replica self-check: every audited payload matches exactly, sql-async accepted once with save before submit",
      fixtureCheck
        ? `exactMatch=${fixtureCheck.exactMatch}, sqlAsync=${JSON.stringify(fixtureCheck.sqlAsync ?? null)}`
        : null,
      "exactMatch=true, sqlAsync.accepted=1, requests=2",
      fixtureCheck?.exactMatch === true &&
        fixtureCheck.sqlAsync?.accepted === 1 &&
        fixtureCheck.sqlAsync?.requests === 2,
    ),
  ];
}

/**
 * Against an earlier combined report: deterministic counts (turns, tool
 * calls, round trips) must not grow; timing slowdowns are warnings.
 */
export function compareRegressionReports(previous, current) {
  const gates = [];
  const warnings = [];
  const multiAts =
    previous?.steps?.multiAts?.report && current?.steps?.multiAts?.report
      ? compareScorecards(
          previous.steps.multiAts.report,
          current.steps.multiAts.report,
        )
      : null;
  for (const row of multiAts?.scenarios ?? []) {
    if (row.beforePassed === null) continue;
    for (const metric of ["turns", "toolCalls"]) {
      const delta = row[metric].delta;
      gates.push({
        id: `compare.${row.id}.${metric}`,
        description: `${row.id}: ${metric} do not increase`,
        actual: delta,
        expected: "<= 0",
        passed: delta === null || delta <= 0,
      });
    }
    if (row.beforePassed && !row.afterPassed) {
      gates.push({
        id: `compare.${row.id}.passed`,
        description: `${row.id}: still passes`,
        actual: false,
        expected: true,
        passed: false,
      });
    }
    if ((row.wallMs.pct ?? 0) > SLOWDOWN_WARN_PCT) {
      warnings.push(
        `${row.id}: wall ${row.wallMs.before}ms -> ${row.wallMs.after}ms (+${row.wallMs.pct}%)`,
      );
    }
  }
  let bench = null;
  const beforeBench = previous?.steps?.bench?.report;
  const afterBench = current?.steps?.bench?.report;
  if (beforeBench && afterBench) {
    try {
      bench = compareBench(beforeBench, afterBench);
    } catch (error) {
      warnings.push(
        `Benchmark comparison skipped: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  for (const row of bench ?? []) {
    if (row.beforeCalls !== undefined && row.afterCalls !== undefined) {
      gates.push({
        id: `compare.bench.${row.metric}`,
        description: `${row.metric}: round trips do not increase`,
        actual: `${row.beforeCalls} -> ${row.afterCalls}`,
        expected: "after <= before",
        passed: row.afterCalls <= row.beforeCalls,
      });
    }
    if (row.pctChange > SLOWDOWN_WARN_PCT && row.deltaMs > 1) {
      warnings.push(
        `${row.metric}: ${row.beforeMs}ms -> ${row.afterMs}ms (+${row.pctChange}%)`,
      );
    }
  }
  return {
    previousTimestamp: previous?.timestamp ?? null,
    multiAts,
    bench,
    gates,
    warnings,
  };
}

const cell = (value) =>
  String(value === null || value === undefined ? "n/a" : value).replace(
    /\|/gu,
    "\\|",
  );
const signed = (value, unit = "") =>
  value === null || value === undefined
    ? "n/a"
    : `${value > 0 ? "+" : ""}${value}${unit}`;

export function formatRegressionMarkdown(report) {
  const lines = [];
  const { steps } = report;
  lines.push(`# Job Finder Local Regression Suite`);
  lines.push("");
  lines.push(
    `- **Result:** ${report.passed ? "PASS" : "FAIL"} · ${report.thresholds.filter((t) => t.passed).length}/${report.thresholds.length} thresholds · ${report.timestamp} · ${report.git?.head ?? "unknown head"}${report.git?.dirtyFiles ? ` (+${report.git.dirtyFiles} uncommitted files)` : ""}`,
  );
  lines.push(
    `- **Steps:** ${Object.entries(steps)
      .map(([name, step]) => `${name} exit ${step.exitCode} in ${step.durationMs}ms`)
      .join(" · ")}`,
  );
  lines.push("- **Scope:** local replicas only; scripted model; no employer sites; no provider calls.");
  lines.push("");
  lines.push("## Thresholds");
  lines.push("");
  lines.push("| Gate | Pass | Actual | Expected | What it guards |");
  lines.push("| --- | :---: | --- | --- | --- |");
  for (const gate of report.thresholds) {
    lines.push(
      `| ${gate.id} | ${gate.passed ? "PASS" : "FAIL"} | ${cell(gate.actual)} | ${cell(gate.expected)} | ${cell(gate.description)} |`,
    );
  }

  const scorecard = steps.multiAts.report;
  if (scorecard) {
    lines.push("");
    lines.push("## Multi-ATS (scripted, full suite)");
    lines.push("");
    lines.push("| Scenario | Pass | State | Wall (ms) | Browser (ms) | Turns | Calls | Observe Chars |");
    lines.push("| --- | :---: | --- | ---: | ---: | ---: | ---: | ---: |");
    for (const s of scorecard.scenarios) {
      lines.push(
        `| ${s.id} | ${s.passed ? "PASS" : "FAIL"} | ${s.finalState} | ${s.metrics.wallMs} | ${s.metrics.browserToolMs} | ${s.metrics.turns} | ${s.metrics.toolCalls} | ${s.metrics.observePromptChars} |`,
      );
    }
    const failing = scorecard.scenarios.filter((s) => s.failures.length);
    if (failing.length) {
      lines.push("");
      for (const s of failing) {
        for (const failure of s.failures) lines.push(`- **${s.id}:** ${cell(failure)}`);
      }
    }
    const batch = scorecard.batchPrefixCache;
    if (batch) {
      lines.push("");
      lines.push(
        `**Batch prefix cache:** ${batch.passed ? "PASS" : "FAIL"} · shared \`${batch.sharedPrefixChars ?? "n/a"}\` of \`${batch.turn1Chars ?? "n/a"}\` Turn-1 chars (\`${batch.sharedPrefixPct ?? "n/a"}%\`) over \`${batch.sharedMessages ?? "n/a"}\` messages · tools identical \`${batch.toolsIdentical ?? "n/a"}\` · first per-job block: ${cell(batch.firstDivergence?.job2Head?.slice(0, 50) ?? "none")}`,
      );
    }
  } else {
    lines.push("");
    lines.push(`## Multi-ATS: no report\n\n\`\`\`\n${steps.multiAts.stderrTail}\n\`\`\``);
  }

  const bench = steps.bench.report;
  if (bench?.bench5) {
    const b5 = bench.bench5;
    lines.push("");
    lines.push(`## Latency micro-benchmarks (${bench.iterations} iterations)`);
    lines.push("");
    lines.push("| Benchmark | Median (ms) | Round trips |");
    lines.push("| --- | ---: | --- |");
    const rows = [
      ["readRawApplyPage dense35", bench.bench1.dense35.total.medianMs, `${bench.bench1.dense35.rpc.totalCalls} calls`],
      ["20-field fill + submit", bench.bench2.totalBrowserBetweenTurns.medianMs, ""],
      ["Plain text beside 3 unrelated listboxes (per field)", b5.plainTextWithUnrelatedListbox.perField.medianMs, `max ${b5.plainTextWithUnrelatedListbox.perField.maxCalls} call`],
      ["Mutation response read (per read)", b5.mutationResponseFastPath.perRead.medianMs, `${b5.mutationResponseFastPath.backgroundFrameEvaluateCalls} background evaluates`],
      ["inspectPicker native", b5.inspectPickersBatch.native.medianMs, `${b5.inspectPickersBatch.native.medianCalls} calls`],
      ["inspectPicker custom ARIA", b5.inspectPickersBatch.custom.medianMs, `${b5.inspectPickersBatch.custom.medianCalls} calls`],
      ["inspect_pickers batch (2 native + 2 custom)", b5.inspectPickersBatch.batch4.medianMs, ""],
      ["Agent loop 25 turns (100k history)", bench.bench3.loop25Turns.medianMs, ""],
      ["Sequential 20 SSE turns", bench.bench4.sequential20.total.medianMs, `${bench.bench4.sequential20.newTcpConnectionsInLastIter} new TCP`],
    ];
    for (const [name, ms, calls] of rows) lines.push(`| ${name} | ${ms} | ${calls} |`);
  } else if (!bench) {
    lines.push("");
    lines.push(`## Benchmarks: no report\n\n\`\`\`\n${steps.bench.stderrTail}\n\`\`\``);
  }

  lines.push("");
  lines.push("## Replica self-check");
  lines.push("");
  lines.push(
    steps.fixtureCheck.report
      ? `\`${JSON.stringify(steps.fixtureCheck.report)}\``
      : `No result line.\n\n\`\`\`\n${steps.fixtureCheck.stderrTail}\n\`\`\``,
  );

  const comparison = report.comparison;
  if (comparison) {
    lines.push("");
    lines.push(`## Compared with ${comparison.previousTimestamp ?? "previous run"}`);
    const failedGates = comparison.gates.filter((g) => !g.passed);
    lines.push("");
    lines.push(
      `- **Deterministic gates:** ${comparison.gates.length - failedGates.length}/${comparison.gates.length} pass${failedGates.length ? ` · failing: ${failedGates.map((g) => `${g.id} (${g.actual})`).join(", ")}` : ""}`,
    );
    if (comparison.warnings.length) {
      lines.push(`- **Timing warnings (> ${SLOWDOWN_WARN_PCT}% slower; not failures):**`);
      for (const warning of comparison.warnings) lines.push(`  - ${warning}`);
    }
    if (comparison.multiAts) {
      const s = comparison.multiAts.summary;
      lines.push(
        `- **Multi-ATS matched scenarios:** wall ${signed(s.totalWallMs.delta, "ms")} (${signed(s.totalWallMs.pct, "%")}) · browser ${signed(s.totalBrowserToolMs.delta, "ms")} · turns ${signed(s.totalTurns.delta)} · tool calls ${signed(s.totalToolCalls.delta)} · observe chars ${signed(s.totalObservePromptChars.delta)}`,
      );
      const bp = comparison.multiAts.batchPrefixCache;
      if (bp) {
        lines.push(
          `- **Batch shared prefix:** ${bp.sharedPrefixPct.before ?? "n/a"}% -> ${bp.sharedPrefixPct.after ?? "n/a"}% (${signed(bp.sharedPrefixChars.delta)} chars)`,
        );
      }
    }
    if (comparison.bench) {
      lines.push("");
      lines.push("| Metric | Before (ms) | After (ms) | Delta (ms) | Delta % |");
      lines.push("| --- | ---: | ---: | ---: | ---: |");
      for (const row of comparison.bench) {
        lines.push(
          `| ${row.metric} | ${row.beforeMs} | ${row.afterMs} | ${signed(row.deltaMs)} | ${signed(row.pctChange, "%")} |`,
        );
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

async function gitState() {
  const git = (args) =>
    new Promise((resolve) => {
      const child = spawn("git", args, { cwd: repositoryRoot });
      let out = "";
      child.stdout.on("data", (chunk) => {
        out += chunk;
      });
      child.on("error", () => resolve(null));
      child.on("close", (code) => resolve(code === 0 ? out.trim() : null));
    });
  const head = await git(["rev-parse", "--short", "HEAD"]);
  const status = await git(["status", "--porcelain"]);
  return {
    head,
    dirtyFiles: status === null ? null : status ? status.split("\n").length : 0,
  };
}

export async function runRegressionSuite(opts) {
  const scripts = { ...SCRIPTS, ...(opts.scripts ?? {}) };
  const artifactsDir =
    opts.artifactsDir ??
    (opts.output
      ? path.join(path.dirname(opts.output), "regression-artifacts")
      : mkdtempSync(path.join(tmpdir(), "nestor-regression-")));
  mkdirSync(artifactsDir, { recursive: true });
  const files = {
    bench: path.join(artifactsDir, "bench-action-latency.json"),
    multiAts: path.join(artifactsDir, "multi-ats-scripted-full.json"),
    multiAtsMarkdown: path.join(artifactsDir, "multi-ats-scripted-full.md"),
    fixtureCheck: path.join(artifactsDir, "check-multi-ats.json"),
  };

  // Sequential on purpose: parallel steps would distort the latency numbers.
  // Clear any pre-existing per-step artifact files before spawning each child
  // so a crashed step can never read a stale passing scorecard from an earlier run.
  rmSync(files.bench, { force: true });
  const benchRun = await runNode(scripts.bench, [
    "--iterations",
    String(opts.iterations),
    "--output",
    files.bench,
  ]);
  rmSync(files.multiAts, { force: true });
  rmSync(files.multiAtsMarkdown, { force: true });
  const multiAtsRun = await runNode(scripts.multiAts, [
    "--mode",
    "scripted",
    "--suite",
    "full",
    "--output",
    files.multiAts,
    "--markdown",
    files.multiAtsMarkdown,
  ]);
  rmSync(files.fixtureCheck, { force: true });
  const fixtureRun = await runNode(scripts.fixtureCheck, []);
  const fixtureReport = fixtureRun.exitCode === 0 ? lastJsonLine(fixtureRun.stdout) : null;
  if (fixtureReport) {
    writeFileSync(files.fixtureCheck, `${JSON.stringify(fixtureReport, null, 2)}\n`);
  }

  const step = (run, report, file, tailLines = 15) => ({
    exitCode: run.exitCode,
    durationMs: run.durationMs,
    artifact: report ? file : null,
    report,
    ...(run.exitCode === 0 ? {} : { stderrTail: tail(run.stderr, tailLines) }),
  });
  // Stale files were removed before spawning, so any file present now was
  // written by this run (preserving failed scorecards for diagnostics).
  const benchReport = readJson(files.bench);
  const multiAtsReport = readJson(files.multiAts);
  const steps = {
    bench: step(benchRun, benchReport, files.bench),
    multiAts: step(multiAtsRun, multiAtsReport, files.multiAts, 40),
    fixtureCheck: step(fixtureRun, fixtureReport, files.fixtureCheck),
  };
  const thresholds = evaluateThresholds({
    bench: benchReport,
    multiAts: multiAtsReport,
    fixtureCheck: fixtureReport,
    steps,
  });
  const report = {
    schemaVersion: 1,
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    git: await gitState(),
    artifactsDir,
    passed: false,
    thresholds,
    steps,
  };
  if (opts.compare) {
    report.comparison = compareRegressionReports(
      JSON.parse(readFileSync(opts.compare, "utf8")),
      report,
    );
  }
  report.passed =
    Object.values(steps).every((entry) => entry.exitCode === 0) &&
    thresholds.every((gate) => gate.passed) &&
    (report.comparison?.gates ?? []).every((gate) => gate.passed);
  return report;
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  try {
    const opts = parseRegressionSuiteArgs(process.argv.slice(2));
    if (opts.help) {
      process.stdout.write(formatRegressionSuiteHelp());
      process.exit(0);
    }
    const report = await runRegressionSuite(opts);
    const markdown = formatRegressionMarkdown(report);
    if (opts.output) {
      mkdirSync(path.dirname(opts.output), { recursive: true });
      writeFileSync(opts.output, `${JSON.stringify(report, null, 2)}\n`);
    }
    if (opts.markdown) {
      mkdirSync(path.dirname(opts.markdown), { recursive: true });
      writeFileSync(opts.markdown, markdown);
    }
    process.stdout.write(markdown);
    process.exitCode = report.passed ? 0 : 1;
  } catch (error) {
    process.stderr.write(
      `regression-suite failed: ${error instanceof Error ? error.stack : String(error)}\n`,
    );
    process.exitCode = 2;
  }
}
