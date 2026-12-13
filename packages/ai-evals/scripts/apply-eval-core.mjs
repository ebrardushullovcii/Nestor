import { existsSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";

/**
 * Offline synthetic Apply evaluation groups aligned with ADR 0079.
 * Every suite runs offline with synthetic data and local replicas only.
 * Each file belongs to one primary group so group counts do not double-count
 * shared suites; summarizeApplyEvalRun also deduplicates totals defensively.
 */
export const APPLY_EVAL_GROUPS = Object.freeze({
  facts: [
    "packages/browser-agent/src/apply/answer-harness.apply-replay.test.ts",
    "packages/browser-agent/src/apply/profile-facts-and-agreements.apply-replay.test.ts",
    "packages/browser-agent/src/apply/model-facts.test.ts",
    "packages/browser-agent/src/apply/address-answer.test.ts",
    "packages/browser-agent/src/apply/phone-calling-code.test.ts",
    "packages/browser-agent/src/apply/application-answer-continuity.test.ts",
    "packages/browser-agent/src/apply/answer-evidence-repair.test.ts",
    "packages/browser-agent/src/apply/cover-letter.test.ts",
    "packages/browser-agent/src/apply/apply-prompts.test.ts",
    "packages/job-finder/src/applications/answer-dependencies.test.ts",
    "packages/job-finder/src/applications/facts-recheck.replica.test.ts",
  ],
  formats: [
    "packages/browser-agent/src/apply/application-facts.test.ts",
    "packages/browser-agent/src/apply/github-username.followups.apply-replay.test.ts",
    "packages/browser-runtime/src/choose-page-option.apply-replay.test.ts",
    "packages/contracts/src/technology-text.test.ts",
    "packages/contracts/src/form-question-meaning.test.ts",
    "packages/browser-runtime/src/covered-click.replica.test.ts",
    "packages/browser-agent/src/apply/apply-tools.test.ts",
    "packages/browser-agent/src/apply/control-classification.test.ts",
    "packages/browser-agent/src/apply/control-value-readback.test.ts",
    "packages/browser-agent/src/apply/field-write-changes.test.ts",
    "packages/browser-agent/src/apply/text-retention.test.ts",
    "packages/browser-agent/src/apply/real-site-controls.test.ts",
    "packages/browser-agent/src/apply/page-hands.test.ts",
    "packages/browser-agent/src/apply/task-local-credentials.test.ts",
    "packages/browser-runtime/src/apply-page-mechanics.test.ts",
    "packages/browser-runtime/src/shadow-application.replica.test.ts",
  ],
  uploads: [
    "packages/browser-runtime/src/mutation-response.test.ts",
    "packages/browser-runtime/src/mutation-response-body.test.ts",
    "packages/browser-runtime/src/attachment-upload-ledger.test.ts",
    "packages/browser-runtime/src/file-attachment.test.ts",
    "packages/browser-runtime/src/real-upload-shapes.replica.test.ts",
    "packages/browser-runtime/src/custom-dropzone.replica.test.ts",
    "packages/browser-runtime/src/file-input-state.replica.test.ts",
    "packages/browser-runtime/src/file-scan-upload.replica.test.ts",
    "packages/job-finder/src/applications/verified-upload-receipts.test.ts",
    "packages/job-finder/src/applications/resume-artifacts.test.ts",
    "packages/job-finder/src/internal/workspace-application-attachments.test.ts",
  ],
  "needs-you": [
    "packages/browser-agent/src/apply/approved-answer-reuse.apply-replay.test.ts",
    "packages/browser-agent/src/apply/question-occurrences.apply-replay.test.ts",
    "packages/job-finder/src/applications/questions.test.ts",
    "packages/browser-agent/src/apply/apply-agent.test.ts",
    "packages/db/src/job-store/needs-you-answer-reuse.test.ts",
    "packages/db/src/job-store/needs-you-bulk.test.ts",
    "packages/job-finder/src/applications/declined-blank-application.test.ts",
  ],
  restart: [
    "packages/browser-runtime/src/application-submission-browser-hands.test.ts",
    "packages/db/src/job-store/applications.test.ts",
    "packages/db/src/job-store/stored-json.test.ts",
    "packages/contracts/src/question-stored-json.test.ts",
    "packages/contracts/src/stored-json.test.ts",
    "packages/job-finder/src/applications/application-service.test.ts",
    "packages/browser-agent/src/apply/send-step-receipts.test.ts",
    "packages/browser-agent/src/apply/apply-agent.numbered-steps.test.ts",
    "packages/job-finder/src/applications/uncertain-send-settlement.test.ts",
    "packages/job-finder/src/applications/prepared-application-snapshot.test.ts",
    "packages/job-finder/src/applications/auxiliary-tab-submit.replica.test.ts",
    "packages/job-finder/src/internal/application-submission-orchestrator.test.ts",
    "packages/job-finder/src/internal/application-submission-runtime.test.ts",
    "packages/job-finder/src/internal/apply-review-card-multistep.test.ts",
    "packages/job-finder/src/internal/model-send.replica.test.ts",
    "packages/job-finder/src/internal/email-verification.replica.test.ts",
    "packages/job-finder/src/internal/email-application.replica.test.ts",
    "packages/db/src/application-authority-repository.test.ts",
    "packages/db/src/job-store/send-history.test.ts",
    "packages/db/src/job-store/sent-postings.test.ts",
    "packages/db/src/job-store/same-postings.test.ts",
    "packages/db/src/job-store/prepared-forms.test.ts",
    "packages/browser-runtime/src/form-restore.replica.test.ts",
  ],
  cost: [
    "packages/browser-agent/src/apply/turn-input-cost.apply-replay.test.ts",
    "packages/ai-providers/src/model-usage-scope.test.ts",
    "packages/job-finder/src/applications/apply-usage.test.ts",
    "packages/contracts/src/apply-usage-stored-json.test.ts",
    "packages/browser-agent/src/apply/apply-timing.test.ts",
    "packages/browser-runtime/src/application-preparation-scheduler.test.ts",
    "packages/browser-agent/src/apply/apply-view-compaction.test.ts",
    "packages/browser-agent/src/apply/apply-prompts.observation-updates.test.ts",
    "packages/browser-agent/src/apply/picker-options.test.ts",
  ],
  blocked: [
    "apps/desktop/src/renderer/src/features/needs-you/needs-you-screen.test.tsx",
    "apps/desktop/src/renderer/src/features/needs-you/own-browser-finish.test.tsx",
    "apps/desktop/src/main/routes/application-store.test.ts",
    "packages/browser-agent/src/apply/challenge-attempts.test.ts",
    "packages/browser-agent/src/apply/stall-attempts.test.ts",
    "packages/browser-runtime/src/page-dialogs-captcha.test.ts",
    "packages/browser-runtime/src/browser-permissions.replica.test.ts",
  ],
});

/**
 * Legacy *.apply-replay.test.ts files whose target modules have zero production
 * callers (superseded by live implementations) and must not be re-added by
 * auto-discovery.
 * - page-history.apply-replay.test.ts: compactApplyPageHistory was superseded
 *   by apply-view-compaction.ts (#692), covered by apply-view-compaction.test.ts.
 */
export const SUPERSEDED_REPLAY_FILES = new Set([
  "packages/browser-agent/src/apply/page-history.apply-replay.test.ts",
]);

export const DEFAULT_REPLAY_DIRECTORY = "packages/browser-agent/src/apply";

export function formatApplyEvalHelp(groups = APPLY_EVAL_GROUPS) {
  return `Usage: pnpm apply:eval [--group <name[,name...]>] [--output <directory>] [--list]

Run synthetic Apply replays offline. No provider credentials or live employer sites.
Groups: ${Object.keys(groups).join(", ")} (all by default).
--list    Show selected replay files without running them.
--output  Write reports outside the checkout (a temporary directory by default).
--help    Show this help.

Missing files, missing results, empty suites/groups, skipped tests and failures fail the eval.
Shared files across groups are tracked in sharedFiles and counted once in totals.
The cost group checks lossless compaction, observation diffs, picker bounds, timing and token
accounting with scripted usage. Live token/call benchmarks stay outside the repository;
this offline run does not measure live provider cost or read those baselines.
`;
}

export function parseApplyEvalArgs(argv, validGroupNames = Object.keys(APPLY_EVAL_GROUPS)) {
  if (argv.includes("--help")) {
    return { help: true, list: false, selectedGroups: [...validGroupNames], output: undefined };
  }
  let selectedGroups = [...validGroupNames];
  let output;
  let list = false;
  for (let i = 0; i < argv.length; i += 1) {
    const option = argv[i];
    if (option === "--list") {
      list = true;
      continue;
    }
    if (option !== "--group" && option !== "--output") {
      throw new Error(`Unknown option: ${option}`);
    }
    const value = argv[++i];
    if (!value || value.startsWith("--")) {
      throw new Error(`${option} requires a value.`);
    }
    if (option === "--group") {
      selectedGroups = [
        ...new Set(
          value
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean),
        ),
      ];
    } else {
      output = path.resolve(value);
    }
  }
  if (!selectedGroups.length || selectedGroups.some((name) => !validGroupNames.includes(name))) {
    throw new Error(`Choose groups from: ${validGroupNames.join(", ")}.`);
  }
  return { help: false, list, selectedGroups, output };
}

export function resolveSafeOutputDirectory(root, outputArg) {
  const realRoot = realpathSync(root);
  const resolvedInput = path.resolve(outputArg);
  // Resolve an existing ancestor first so an in-checkout symlink cannot
  // redirect reports into the repository.
  let ancestor = resolvedInput;
  while (!existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  const resolved = path.join(realpathSync(ancestor), path.relative(ancestor, resolvedInput));
  const relative = path.relative(realRoot, resolved);
  if (
    !relative ||
    (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative))
  ) {
    throw new Error("--output must be outside the checkout.");
  }
  return resolved;
}

export function sanitizeOfflineEnv(baseEnv) {
  const env = { ...baseEnv, NESTOR_APPLY_EVAL_OFFLINE: "1" };
  for (const key of Object.keys(env)) {
    if (/(?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN|PROVIDER_TOKEN)$/u.test(key)) {
      delete env[key];
    }
  }
  return env;
}

export function normalizePosixPath(filePath) {
  return filePath.replaceAll("\\", "/");
}

export function resolveApplyEvalPlan({
  root,
  selectedGroups,
  groups = APPLY_EVAL_GROUPS,
  replayDirectory = DEFAULT_REPLAY_DIRECTORY,
  supersededReplayFiles = SUPERSEDED_REPLAY_FILES,
}) {
  const validGroupNames = Object.keys(groups);
  if (
    !Array.isArray(selectedGroups) ||
    !selectedGroups.length ||
    selectedGroups.some((name) => !Object.hasOwn(groups, name))
  ) {
    throw new Error(`Choose groups from: ${validGroupNames.join(", ")}.`);
  }
  const workingGroups = Object.fromEntries(
    validGroupNames.map((name) => [name, [...new Set(groups[name].map(normalizePosixPath))]]),
  );
  const knownFiles = new Set(Object.values(workingGroups).flat());
  const replayDirAbs = replayDirectory ? path.join(root, replayDirectory) : null;
  if (replayDirAbs && existsSync(replayDirAbs)) {
    for (const name of readdirSync(replayDirAbs).sort()) {
      if (!name.endsWith(".apply-replay.test.ts")) continue;
      const file = normalizePosixPath(`${replayDirectory}/${name}`);
      if (knownFiles.has(file) || supersededReplayFiles.has(file)) continue;
      const targetGroup =
        /github|format|picker/iu.test(name) && Object.hasOwn(workingGroups, "formats")
          ? "formats"
          : Object.hasOwn(workingGroups, "facts")
            ? "facts"
            : validGroupNames[0];
      workingGroups[targetGroup].push(file);
      knownFiles.add(file);
    }
  }
  const resolvedGroups = Object.fromEntries(
    selectedGroups.map((name) => [name, [...new Set(workingGroups[name])]]),
  );
  const files = [...new Set(selectedGroups.flatMap((name) => resolvedGroups[name]))];
  const membership = new Map();
  for (const groupName of selectedGroups) {
    for (const file of resolvedGroups[groupName]) {
      const list = membership.get(file) ?? [];
      list.push(groupName);
      membership.set(file, list);
    }
  }
  const sharedFiles = [...membership.entries()]
    .filter(([, groupList]) => groupList.length > 1)
    .map(([file, groupList]) => ({ file, groups: groupList }));
  const emptyGroups = selectedGroups.filter((name) => resolvedGroups[name].length === 0);
  const missingFiles = files.filter((file) => !existsSync(path.join(root, file)));
  return {
    selectedGroups: [...selectedGroups],
    resolvedGroups,
    files,
    sharedFiles,
    emptyGroups,
    missingFiles,
  };
}

function summarizeFileList(fileList, findSuite) {
  let passedFiles = 0;
  let failedFiles = 0;
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  const failedFilePaths = [];

  for (const file of fileList) {
    const suite = findSuite(file);
    const assertions = Array.isArray(suite?.assertionResults) ? suite.assertionResults : [];
    const filePassed = assertions.filter((test) => test.status === "passed").length;
    const fileFailed = assertions.filter((test) => test.status === "failed").length;
    const fileSkipped = assertions.filter(
      (test) => test.status !== "passed" && test.status !== "failed",
    ).length;
    passed += filePassed;
    failed += fileFailed;
    skipped += fileSkipped;
    const suiteOk =
      Boolean(suite) &&
      suite.status === "passed" &&
      assertions.length > 0 &&
      fileFailed === 0 &&
      fileSkipped === 0;
    if (suiteOk) {
      passedFiles += 1;
    } else {
      failedFiles += 1;
      failedFilePaths.push(file);
    }
  }

  return {
    files: fileList.length,
    passedFiles,
    failedFiles,
    passed,
    failed,
    skipped,
    total: passed + failed + skipped,
    failedFilePaths,
  };
}

export function summarizeApplyEvalRun({
  root,
  selectedGroups,
  resolvedGroups,
  files,
  sharedFiles = [],
  vitestStatus,
  vitestResult,
  durationMs,
  rawReport,
}) {
  const realRoot = existsSync(root) ? realpathSync(root) : path.resolve(root);
  const suites = Array.isArray(vitestResult?.testResults) ? vitestResult.testResults : [];
  const byNormalizedPath = new Map();
  for (const suite of suites) {
    if (typeof suite?.name !== "string") continue;
    byNormalizedPath.set(normalizePosixPath(suite.name), suite);
  }
  const findSuite = (file) => {
    const normalized = normalizePosixPath(file);
    const expectedAbs = normalizePosixPath(path.resolve(realRoot, normalized));
    if (byNormalizedPath.has(expectedAbs)) return byNormalizedPath.get(expectedAbs);
    const expectedFromRoot = normalizePosixPath(path.resolve(root, normalized));
    if (byNormalizedPath.has(expectedFromRoot)) return byNormalizedPath.get(expectedFromRoot);
    return [...byNormalizedPath.entries()].find(([name]) => name.endsWith("/" + normalized))?.[1];
  };

  const missingResults = files.filter((file) => !findSuite(file));
  const emptySuites = files.filter((file) => {
    const suite = findSuite(file);
    if (!suite) return false;
    const assertions = Array.isArray(suite.assertionResults) ? suite.assertionResults : [];
    return assertions.length === 0;
  });

  const failedSuites = suites
    .filter((suite) => suite.status === "failed")
    .map((suite) => ({
      file: normalizePosixPath(path.relative(realRoot, suite.name)),
      message: suite.message ?? "",
    }));

  const failedTests = [];
  for (const file of files) {
    const suite = findSuite(file);
    const assertions = Array.isArray(suite?.assertionResults) ? suite.assertionResults : [];
    for (const assertion of assertions) {
      if (assertion.status !== "failed") continue;
      failedTests.push({
        file,
        fullName: assertion.fullName ?? assertion.title ?? "(unnamed test)",
        failureMessages: Array.isArray(assertion.failureMessages)
          ? assertion.failureMessages.map((msg) => String(msg).split("\n").slice(0, 6).join("\n"))
          : [],
      });
    }
  }

  const groupSummaries = Object.fromEntries(
    selectedGroups.map((name) => [name, summarizeFileList(resolvedGroups[name] ?? [], findSuite)]),
  );

  // Deduplicated totals across all unique files in the selected groups.
  const deduplicatedTotals = summarizeFileList(files, findSuite);
  const totals = {
    files: deduplicatedTotals.files,
    passedFiles: deduplicatedTotals.passedFiles,
    failedFiles: deduplicatedTotals.failedFiles,
    passed: deduplicatedTotals.passed,
    failed: deduplicatedTotals.failed,
    skipped: deduplicatedTotals.skipped,
    total: deduplicatedTotals.total,
  };

  const success =
    vitestStatus === 0 &&
    vitestResult?.success === true &&
    missingResults.length === 0 &&
    emptySuites.length === 0 &&
    failedSuites.length === 0 &&
    totals.files > 0 &&
    totals.total > 0 &&
    totals.failed === 0 &&
    totals.skipped === 0 &&
    Object.values(groupSummaries).every(
      (group) =>
        group.files > 0 && group.total > 0 && group.failed === 0 && group.skipped === 0,
    );

  return {
    offline: true,
    success,
    durationMs,
    selectedGroups: [...selectedGroups],
    totals,
    sharedFiles,
    groups: groupSummaries,
    missingResults,
    emptySuites,
    failedSuites,
    failedTests,
    cost: {
      inputTokenTarget: 100_000,
      callTarget: 8,
      measurement:
        "Offline compaction, observation delta, picker bound, timing and scripted token accounting only; live baselines are external.",
    },
    rawReport,
  };
}
