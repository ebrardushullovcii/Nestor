import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import {
  APPLY_EVAL_GROUPS,
  formatApplyEvalHelp,
  parseApplyEvalArgs,
  resolveApplyEvalPlan,
  resolveSafeOutputDirectory,
  sanitizeOfflineEnv,
  summarizeApplyEvalRun,
} from "./apply-eval-core.mjs";

function main() {
  const parsed = parseApplyEvalArgs(process.argv.slice(2), Object.keys(APPLY_EVAL_GROUPS));
  if (parsed.help) {
    process.stdout.write(formatApplyEvalHelp(APPLY_EVAL_GROUPS));
    return;
  }
  const root = realpathSync(process.cwd());
  const plan = resolveApplyEvalPlan({
    root,
    selectedGroups: parsed.selectedGroups,
    groups: APPLY_EVAL_GROUPS,
  });
  if (plan.emptyGroups.length) {
    throw new Error(`Selected groups have no test files: ${plan.emptyGroups.join(", ")}`);
  }
  if (plan.missingFiles.length) {
    throw new Error(`Required replay files are missing:\n${plan.missingFiles.join("\n")}`);
  }
  if (parsed.list) {
    process.stdout.write(plan.files.join("\n") + "\n");
    return;
  }

  let output;
  if (parsed.output) {
    const safeOutput = resolveSafeOutputDirectory(root, parsed.output);
    mkdirSync(safeOutput, { recursive: true });
    output = mkdtempSync(path.join(safeOutput, "run-"));
  } else {
    output = mkdtempSync(path.join(tmpdir(), "nestor-apply-eval-"));
  }

  const rawReport = path.join(output, "vitest.json");
  const summaryPath = path.join(output, "apply-eval.json");
  const env = sanitizeOfflineEnv(process.env);
  const started = Date.now();
  const run = spawnSync(
    process.execPath,
    [
      path.join(root, "node_modules/vitest/vitest.mjs"),
      "run",
      ...plan.files,
      "--maxWorkers=2",
      "--minWorkers=2",
      "--reporter=json",
      `--outputFile=${rawReport}`,
    ],
    { cwd: root, env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  if (run.error) throw run.error;
  if (!existsSync(rawReport)) {
    throw new Error(`Vitest produced no report. ${run.stderr || run.stdout}`);
  }
  const result = JSON.parse(readFileSync(rawReport, "utf8"));
  const summary = summarizeApplyEvalRun({
    root,
    selectedGroups: plan.selectedGroups,
    resolvedGroups: plan.resolvedGroups,
    files: plan.files,
    sharedFiles: plan.sharedFiles,
    vitestStatus: run.status,
    vitestResult: result,
    durationMs: Date.now() - started,
    rawReport,
  });
  writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + "\n");
  process.stdout.write(JSON.stringify({ ...summary, report: summaryPath }, null, 2) + "\n");
  if (!summary.success) {
    if (run.stderr) process.stderr.write(run.stderr);
    process.exitCode = 1;
  }
}

try {
  main();
} catch (error) {
  process.stderr.write(`Apply eval: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
}
